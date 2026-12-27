"""La carpeta y la computadora de un bot desde el teléfono.

El teléfono emparejado entra por la puerta: puede ver la computadora, encenderla y apagarla, ver y
bajar su carpeta, tomar o devolver el control, usar su bóveda y crearla (23/12). Borrarla y el visor (lleva
la clave del escritorio) siguen sólo en la PC. Un pedido que no vino por la puerta no se hace pasar por el teléfono con una cabecera.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.bot_computers import BovedaPC, ComputadoraError, Computadoras
from daimon_host.bot_vault import BovedaBot
from daimon_host.bots.routes import build_bots_router
from daimon_host.bots.store import BotStore
from daimon_host.phone.door import PhoneDoor
from daimon_host.phone.store import PhoneStore
from daimon_host.routes.bot_computer_routes import borrador_de_computadoras, build_bot_computer_router
from daimon_host.routes.bot_vault_routes import build_bot_vault_router
from tests.test_bot_computer_files import DockerConArchivos
from tests.test_bot_computers import BOT
from tests.test_bots_routes import NoMemory

TELEFONO = "http://100.64.0.10:8195"


def _app(tmp_path: Path) -> tuple[FastAPI, Computadoras]:
    pcs = Computadoras(BovedaPC(tmp_path / "host.json"), docker=DockerConArchivos())
    pcs.crear(BOT)
    app = FastAPI()
    app.include_router(build_bot_computer_router(pcs, bot_existe=lambda b: b == BOT))
    app.include_router(build_bot_vault_router(BovedaBot(tmp_path / "host.json"), bot_existe=lambda b: b == BOT))
    return app, pcs


@pytest.fixture
def telefono(tmp_path: Path) -> tuple[TestClient, dict[str, str], Computadoras]:
    app, pcs = _app(tmp_path)
    store = PhoneStore(tmp_path / "phone.db")
    code, _ = store.new_code(now=datetime.now(UTC))
    _, token = store.redeem(code, "Pixel", now=datetime.now(UTC))
    cliente = TestClient(PhoneDoor(app, store), base_url=TELEFONO, client=("100.64.0.7", 50000))
    return cliente, {"Authorization": f"Bearer {token}"}, pcs


def test_el_telefono_ve_la_carpeta_y_baja_un_archivo(telefono) -> None:
    cliente, auth, _ = telefono
    base = f"/v1/bots/{BOT}/computer"
    assert cliente.get(base, headers=auth).json()["state"] == "encendida"
    lista = cliente.get(f"{base}/files", params={"path": "Descargas"}, headers=auth)
    assert lista.status_code == 200, lista.text
    assert [a["name"] for a in lista.json()["files"]] == ["fotos", "informe.pdf"]
    bajada = cliente.get(f"{base}/files/download", params={"path": "Descargas/informe.pdf"}, headers=auth)
    assert bajada.status_code == 200
    assert bajada.content == b"%PDF-1.7 hola"


def test_el_telefono_apaga_y_enciende(telefono) -> None:
    cliente, auth, pcs = telefono
    base = f"/v1/bots/{BOT}/computer"
    assert cliente.post(f"{base}/stop", json={}, headers=auth).json()["state"] == "apagada"
    assert pcs.estado(BOT).estado == "apagada"
    assert cliente.post(f"{base}/start", json={}, headers=auth).json()["state"] in ("arrancando", "encendida")


def test_el_telefono_no_abre_el_visor_ni_borra(telefono) -> None:
    cliente, auth, pcs = telefono
    base = f"/v1/bots/{BOT}/computer"
    assert cliente.get(f"{base}/viewer", headers=auth).status_code == 403
    assert cliente.delete(base, headers=auth).status_code == 403
    assert pcs.estado(BOT).estado == "encendida"


def test_el_telefono_crea_la_computadora_donde_se_eligio(telefono, monkeypatch) -> None:
    cliente, auth, pcs = telefono
    pedidas: list[tuple[str, str | None]] = []
    monkeypatch.setattr(pcs, "crear_en_segundo_plano", lambda bot, servidor=None: pedidas.append((bot, servidor)))
    base = f"/v1/bots/{BOT}/computer"
    assert cliente.post(base, json={"server": "srv_1"}).status_code == 401
    assert cliente.post(base, json={"server": 7}, headers=auth).status_code == 400
    assert pedidas == []
    assert cliente.post(base, json={"server": "srv_1"}, headers=auth).status_code == 200
    assert cliente.post(base, json={"server": None}, headers=auth).status_code == 200
    assert pedidas == [(BOT, "srv_1"), (BOT, None)]


def test_el_telefono_toma_y_devuelve_el_control(telefono) -> None:
    cliente, auth, pcs = telefono
    base = f"/v1/bots/{BOT}/computer"
    pcs.pedir_control(BOT, "Necesito que entres a LinkedIn.")
    assert cliente.get(base, headers=auth).json()["request"] == "Necesito que entres a LinkedIn."
    assert cliente.post(f"{base}/control", json={"person": True}).status_code == 401
    assert pcs.control(BOT) == "bot"
    assert cliente.post(f"{base}/control", json={"person": True}, headers=auth).json() == {"control": "persona"}
    assert cliente.get(base, headers=auth).json()["request"] is None
    assert cliente.post(f"{base}/control", json={"person": False}, headers=auth).json() == {"control": "bot"}


def test_el_telefono_guarda_y_borra_una_clave_que_no_vuelve_a_salir(telefono, tmp_path: Path) -> None:
    cliente, auth, _ = telefono
    base = f"/v1/bots/{BOT}/vault"
    entrada = {"name": "LinkedIn", "site": "https://www.linkedin.com/login", "user": "yo", "secret": "secreta-1"}
    assert cliente.post(base, json=entrada).status_code == 401
    guardada = cliente.post(base, json=entrada, headers=auth)
    assert guardada.status_code == 201 and guardada.json()["site"] == "linkedin.com"
    lista = cliente.get(base, headers=auth)
    assert [e["name"] for e in lista.json()["entries"]] == ["LinkedIn"]
    assert "secreta-1" not in guardada.text + lista.text
    assert BovedaBot(tmp_path / "host.json").para_escribir(BOT, "LinkedIn") == ("linkedin.com", "yo", "secreta-1")
    ruta = f"{base}/{guardada.json()['id']}"
    cambio = {"name": "LinkedIn", "site": "linkedin.com", "user": "otro", "secret": ""}
    assert cliente.patch(ruta, json=cambio).status_code == 401
    editada = cliente.patch(ruta, json=cambio, headers=auth)
    assert editada.status_code == 200 and "secreta-1" not in editada.text
    assert BovedaBot(tmp_path / "host.json").para_escribir(BOT, "LinkedIn") == ("linkedin.com", "otro", "secreta-1")
    assert cliente.patch(ruta, json={**cambio, "site": "malo.io"}, headers=auth).status_code == 400
    assert cliente.delete(f"{base}/{guardada.json()['id']}", headers=auth).status_code == 200
    assert cliente.get(base, headers=auth).json() == {"entries": []}


def test_sin_la_puerta_una_cabecera_no_hace_pasar_por_telefono(tmp_path: Path) -> None:
    app, _ = _app(tmp_path)
    ajeno = TestClient(app, base_url=TELEFONO)
    falso = {"x-daimon-device": "tel_falso"}
    assert ajeno.get(f"/v1/bots/{BOT}/vault", headers=falso).status_code == 403
    assert ajeno.post(f"/v1/bots/{BOT}/computer/control", json={"person": True}, headers=falso).status_code == 403
    res = ajeno.get(f"/v1/bots/{BOT}/computer/files", headers={"x-daimon-device": "tel_falso"})
    assert res.status_code == 403


def _app_con_bots(tmp_path: Path) -> tuple[TestClient, dict[str, str], BotStore, Computadoras, BovedaBot, str]:
    config = tmp_path / "host.json"
    bots = BotStore(tmp_path / "bots.db")
    bot = bots.create_bot(name="Ecobot", mission="Cuidar las plantas.")["id"]
    docker = DockerConArchivos()
    pcs, boveda = Computadoras(BovedaPC(config), docker=docker), BovedaBot(config)
    boveda.agregar(bot, nombre="LinkedIn", sitio="linkedin.com", usuario="yo", clave="inventada")
    app = FastAPI()
    app.include_router(
        build_bots_router(
            bots,
            connections=None,
            memory=NoMemory(),
            computer_for=lambda b: object() if pcs.estado(b).existe else None,
            delete_computer=borrador_de_computadoras(pcs, boveda=boveda),
        )
    )
    phones = PhoneStore(tmp_path / "phone.db")
    code, _ = phones.new_code(now=datetime.now(UTC))
    _, token = phones.redeem(code, "Pixel", now=datetime.now(UTC))
    cliente = TestClient(PhoneDoor(app, phones), base_url=TELEFONO, client=("100.64.0.7", 50000))
    return cliente, {"Authorization": f"Bearer {token}"}, bots, pcs, boveda, bot


def test_eliminar_un_bot_con_computadora_desde_el_telefono_se_lleva_todo(tmp_path: Path) -> None:
    """Lucas, 23/12: eliminó el Ecobot desde el celu y le dio error, porque tenía computadora."""
    cliente, auth, bots, pcs, boveda, bot = _app_con_bots(tmp_path)
    pcs.crear(bot)
    # Sin pedirlo, la computadora no se borra: tiene archivos adentro.
    assert cliente.delete(f"/v1/bots/{bot}/forever", headers=auth).status_code == 409
    assert pcs.estado(bot).existe

    hecho = cliente.delete(f"/v1/bots/{bot}/forever", params={"computer": "true"}, headers=auth)
    assert hecho.status_code == 200, hecho.text
    assert bots.get_bot(bot) is None
    assert not pcs.estado(bot).existe
    assert boveda.lista(bot) == []


def test_un_bot_sin_computadora_se_lleva_su_boveda(tmp_path: Path) -> None:
    cliente, auth, bots, _, boveda, bot = _app_con_bots(tmp_path)
    assert cliente.delete(f"/v1/bots/{bot}/forever", headers=auth).status_code == 200
    assert bots.get_bot(bot) is None
    assert boveda.lista(bot) == []


def test_si_la_computadora_no_se_puede_borrar_el_bot_queda(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cliente, auth, bots, pcs, boveda, bot = _app_con_bots(tmp_path)
    pcs.crear(bot)

    def sin_docker(_bot: str) -> None:
        raise ComputadoraError("No pude conectarme al servidor.")

    monkeypatch.setattr(pcs, "borrar", sin_docker)
    r = cliente.delete(f"/v1/bots/{bot}/forever", params={"computer": "true"}, headers=auth)
    assert (r.status_code, r.json()["detail"]) == (409, "No pude conectarme al servidor.")
    assert bots.get_bot(bot) is not None
    assert len(boveda.lista(bot)) == 1
