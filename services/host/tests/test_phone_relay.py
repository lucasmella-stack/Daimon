"""El QR con el relevo (etapa 1).

Con `DAIMON_RELAY_URL` y la identidad que crea host-rs, el QR suma adónde ir desde afuera y con qué llave
cifrarle a esta PC. Sin eso es el de siempre. La llave secreta nunca sale."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.phone.door import PhoneDoor
from daimon_host.phone.routes import build_phone_router
from daimon_host.phone.store import PhoneStore

_IDENTITY = {
    "pc_id": "1a92f23852dc908d97316a3b13578281",
    "public_key": "pOCSkrZRwni5dyxWn1+puxPZBrRqtoyd+dwrRAn4ogk=",
    "secret_key": "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
    "relay_secret": "secreto-del-relevo-que-no-sale",
}


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("DAIMON_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("DAIMON_PHONE_DOOR", "1")
    monkeypatch.setenv("DAIMON_PHONE_URL", "http://192.168.1.135:8190")
    monkeypatch.delenv("DAIMON_RELAY_URL", raising=False)
    app = FastAPI()
    app.include_router(build_phone_router(PhoneStore(tmp_path / "phone.db")))
    return TestClient(app)


def _with_identity(tmp_path: Path) -> None:
    (tmp_path / "relay").mkdir()
    (tmp_path / "relay" / "identity.json").write_text(json.dumps(_IDENTITY))


def _qr(client: TestClient) -> dict:
    res = client.post("/v1/phone/pairing-code")
    assert res.status_code == 200, res.text
    return json.loads(res.json()["qr"])


def test_el_qr_lleva_el_relevo_si_esta_prendido(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _with_identity(tmp_path)
    monkeypatch.setenv("DAIMON_RELAY_URL", "wss://relevo.daimon.soy/v1/relay/pc")
    qr = _qr(client)
    assert qr["daimon"] == 2
    assert qr["url"] == "http://192.168.1.135:8190"
    assert qr["relay"] == "https://relevo.daimon.soy"
    assert qr["pc"] == _IDENTITY["pc_id"]
    assert qr["pk"] == _IDENTITY["public_key"]
    assert qr["code"]


def test_sin_relevo_el_qr_es_el_de_siempre(client: TestClient, tmp_path: Path) -> None:
    _with_identity(tmp_path)
    qr = _qr(client)
    assert qr["daimon"] == 1
    assert set(qr) == {"daimon", "url", "code"}


def test_con_relevo_pero_sin_identidad_todavia_es_el_de_siempre(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # host-rs todavía no arrancó con el relevo: no hay llave con qué cifrarle.
    monkeypatch.setenv("DAIMON_RELAY_URL", "wss://relevo.daimon.soy/v1/relay/pc")
    assert _qr(client)["daimon"] == 1


def test_nunca_lleva_la_llave_secreta(client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _with_identity(tmp_path)
    monkeypatch.setenv("DAIMON_RELAY_URL", "wss://relevo.daimon.soy/v1/relay/pc")
    raw = client.post("/v1/phone/pairing-code").json()["qr"]
    assert _IDENTITY["secret_key"] not in raw
    assert _IDENTITY["relay_secret"] not in raw


def test_con_relevo_se_empareja_aunque_la_pc_no_este_en_un_wifi(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _with_identity(tmp_path)
    monkeypatch.setenv("DAIMON_RELAY_URL", "wss://relevo.daimon.soy/v1/relay/pc")
    monkeypatch.delenv("DAIMON_PHONE_URL")
    monkeypatch.setattr("daimon_host.phone.routes.lan_address", lambda: None)
    qr = _qr(client)
    assert qr["daimon"] == 2
    assert "url" not in qr


def test_sin_relevo_y_cerrada_a_la_red_dice_que_falta_y_no_culpa_al_wifi(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("DAIMON_PHONE_URL")
    monkeypatch.delenv("DAIMON_PHONE_BIND", raising=False)
    answer = client.post("/v1/phone/pairing-code")
    assert answer.status_code == 409
    assert "DAIMON_RELAY_URL" in answer.json()["detail"]


def test_los_canjes_por_el_relevo_tienen_su_limite(tmp_path: Path) -> None:
    """Lo del relevo entra por 127.0.0.1: un balde propio, que no frena al teléfono de casa."""
    store = PhoneStore(tmp_path / "phone.db")
    door = PhoneDoor(FastAPI(), store)
    by_relay = TestClient(door, client=("127.0.0.1", 50000))
    codes = [by_relay.post("/v1/phone/pair", json={"code": "x"}).status_code for _ in range(11)]
    assert codes[-1] == 429
    at_home = TestClient(door, client=("192.168.1.50", 50000))
    assert at_home.post("/v1/phone/pair", json={"code": "x"}).status_code == 410


def test_la_pc_no_sale_al_relevo_hasta_pedir_el_primer_qr(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _with_identity(tmp_path)
    monkeypatch.setenv("DAIMON_RELAY_URL", "wss://relevo.daimon.soy/v1/relay/pc")
    mark = tmp_path / "relay" / "enabled"
    client.get("/v1/phone")
    assert not mark.exists()
    _qr(client)
    assert mark.exists()


def test_con_un_telefono_ya_enlazado_la_pc_sale_al_arrancar(client: TestClient, tmp_path: Path) -> None:
    store = PhoneStore(tmp_path / "phone.db")
    code, _ = store.new_code(now=datetime.now(UTC))
    store.redeem(code, name="Teléfono", now=datetime.now(UTC))
    build_phone_router(store)
    assert (tmp_path / "relay" / "enabled").exists()


def test_una_puerta_solo_local_no_ofrece_la_red_de_casa(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _with_identity(tmp_path)
    monkeypatch.setenv("DAIMON_RELAY_URL", "wss://relevo.daimon.soy/v1/relay/pc")
    monkeypatch.delenv("DAIMON_PHONE_URL")
    monkeypatch.setenv("DAIMON_PHONE_BIND", "127.0.0.1")
    qr = _qr(client)
    assert "url" not in qr
    assert qr["relay"] == "https://relevo.daimon.soy"
