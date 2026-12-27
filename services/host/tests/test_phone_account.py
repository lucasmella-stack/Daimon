"""El pie de cuenta del teléfono: quién usa Daimon en la PC."""

from __future__ import annotations

from fastapi.testclient import TestClient

from daimon_host.auth_store import AuthStore
from daimon_host.backends import StubBackend
from daimon_host.server import create_app


def _client(store: AuthStore, tmp_path) -> TestClient:
    app = create_app(local_backend=StubBackend(), config_path=tmp_path / "host.json", auth_store=store)
    return TestClient(app, base_url="http://127.0.0.1:8082", client=("127.0.0.1", 40000))


def test_sin_sesion_en_la_pc_no_hay_cuenta(tmp_path) -> None:
    store = AuthStore(tmp_path / "auth.sqlite3")
    store.create_password_user(email="ana@ejemplo.com", username="ana", password="clave-larga-1", name="Ana Paz")
    assert _client(store, tmp_path).get("/v1/phone/account").json() == {"account": None}


def test_la_cuenta_es_quien_entro_ultimo_y_solo_nombre_y_correo(tmp_path, monkeypatch) -> None:
    store = AuthStore(tmp_path / "auth.sqlite3")
    client = _client(store, tmp_path)
    ana = store.create_password_user(email="ana@ejemplo.com", username="ana", password="clave-larga-1", name="Ana Paz")
    beto = store.create_password_user(email="beto@ejemplo.com", username="beto", password="clave-larga-2", name=None)

    clock = iter([1_000_000, 1_000_010])
    monkeypatch.setattr("daimon_host.auth_store.time.time", lambda: next(clock, 1_000_020))
    store.create_session(ana, duration_days=30)
    store.create_session(beto, duration_days=30)

    # La sesión más nueva manda; sin nombre se usa el usuario. Ni id ni nada más.
    assert client.get("/v1/phone/account").json() == {"account": {"name": "beto", "email": "beto@ejemplo.com"}}
