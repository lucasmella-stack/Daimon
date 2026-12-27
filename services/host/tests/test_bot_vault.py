"""La bóveda de cada bot: guarda cifrado, nunca muestra la clave y sólo la escribe en su sitio."""

from __future__ import annotations

import asyncio
import importlib.util
import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.bot_vault import BovedaBot, BovedaError, normalizar_sitio
from daimon_host.bots.computer_tools import NOMBRES_PC, ComputerTools

CLAVE = "clave-secreta-de-prueba-9f3a"
TOKEN = "token-de-la-computadora"

_RUTA_SECRETO = Path(__file__).resolve().parents[2] / "bot-computer" / "secreto.py"
_spec = importlib.util.spec_from_file_location("secreto_pc", _RUTA_SECRETO)
secreto = importlib.util.module_from_spec(_spec)  # type: ignore[arg-type]
_spec.loader.exec_module(secreto)  # type: ignore[union-attr]


# --- la bóveda en el host ---------------------------------------------------------------------------


def test_guarda_cifrado_y_la_lista_no_trae_la_clave(tmp_path: Path) -> None:
    boveda = BovedaBot(tmp_path / "host.json")
    entrada = boveda.agregar("bot_a", "GitHub", "https://www.GitHub.com/login", "lucas", CLAVE)
    assert entrada.sitio == "github.com"
    assert CLAVE not in json.dumps([e.publico() for e in boveda.lista("bot_a")])
    for archivo in tmp_path.iterdir():
        assert CLAVE.encode() not in archivo.read_bytes(), archivo.name
    assert boveda.para_escribir("bot_a", "github") == ("github.com", "lucas", CLAVE)


def test_cada_bot_tiene_la_suya(tmp_path: Path) -> None:
    boveda = BovedaBot(tmp_path / "host.json")
    boveda.agregar("bot_a", "GitHub", "github.com", "lucas", CLAVE)
    assert boveda.lista("bot_b") == []
    assert boveda.para_escribir("bot_b", "GitHub") is None


@pytest.mark.parametrize("sitio", ["traderepublic.com", "https://app.traderepublic.com/login", "WWW.TradeRepublic.com"])
def test_trade_republic_no_entra(tmp_path: Path, sitio: str) -> None:
    with pytest.raises(BovedaError, match="Trade Republic"):
        BovedaBot(tmp_path / "host.json").agregar("bot_a", "TR", sitio, "yo", CLAVE)


@pytest.mark.parametrize("sitio", ["", "github", "http://", "git hub.com", "1.2.3.4"])
def test_un_sitio_que_no_es_dominio_no_se_guarda(sitio: str) -> None:
    with pytest.raises(BovedaError):
        normalizar_sitio(sitio)


def test_nombres_repetidos_y_borrar(tmp_path: Path) -> None:
    boveda = BovedaBot(tmp_path / "host.json")
    entrada = boveda.agregar("bot_a", "GitHub", "github.com", "lucas", CLAVE)
    with pytest.raises(BovedaError, match="Ya hay"):
        boveda.agregar("bot_a", "github", "github.com", "otro", "x")
    assert boveda.borrar("bot_a", entrada.id)
    assert not boveda.borrar("bot_a", entrada.id)
    assert boveda.lista("bot_a") == []


def test_editar_conserva_la_clave_salvo_que_cambie_el_sitio(tmp_path: Path) -> None:
    boveda = BovedaBot(tmp_path / "host.json")
    entrada = boveda.agregar("bot_a", "GitHub", "github.com", "lucas", CLAVE)
    boveda.agregar("bot_a", "Otra", "otra.com", "", "x")
    assert boveda.editar("bot_a", entrada.id, "Git", "https://github.com/login", "otro", "") is not None
    assert boveda.para_escribir("bot_a", "Git") == ("github.com", "otro", CLAVE)
    # Con otro sitio y sin escribirla, la clave se iría a una página ajena.
    with pytest.raises(BovedaError, match="de nuevo"):
        boveda.editar("bot_a", entrada.id, "Git", "malo.io", "otro", "")
    with pytest.raises(BovedaError, match="Ya hay"):
        boveda.editar("bot_a", entrada.id, "otra", "github.com", "otro", "")
    assert boveda.para_escribir("bot_a", "Git") == ("github.com", "otro", CLAVE)
    boveda.editar("bot_a", entrada.id, "Git", "gitlab.com", "otro", "nueva")
    assert boveda.para_escribir("bot_a", "Git") == ("gitlab.com", "otro", "nueva")
    assert [e.nombre for e in boveda.lista("bot_a")] == ["Git", "Otra"]
    assert boveda.editar("bot_a", "no-esta", "Git2", "github.com", "", "x") is None


# --- la computadora decide si escribe (secreto.py) -------------------------------------------------


@pytest.mark.parametrize(
    ("host", "sitio", "vale"),
    [
        ("github.com", "github.com", True),
        ("www.github.com", "github.com", True),
        ("github.com.malo.io", "github.com", False),
        ("notgithub.com", "github.com", False),
        ("hub.com", "github.com", False),
    ],
)
def test_el_sitio_tiene_que_ser_el_guardado(host: str, sitio: str, vale: bool) -> None:
    assert secreto.sitio_coincide(host, sitio) is vale


def _escribir(foco, campo: str = "clave", sitio: str = "github.com") -> list[str]:
    tipeado: list[str] = []
    secreto.escribir(CLAVE, sitio, campo, tipear=tipeado.append, foco=lambda: foco)
    tipeado[:] = ["".join(tipeado)] if tipeado else []
    return tipeado


def test_escribe_la_clave_sólo_en_un_campo_de_contraseña_del_sitio() -> None:
    assert _escribir([True, "https:", "github.com", "INPUT", "password"]) == [CLAVE]
    assert _escribir([True, "https:", "github.com", "INPUT", "email"], campo="usuario") == [CLAVE]


@pytest.mark.parametrize(
    ("foco", "campo", "motivo"),
    [
        (None, "clave", "Chromium con el foco"),
        ([True, "https:", "github.com.malo.io", "INPUT", "password"], "clave", "no de github.com"),
        ([True, "http:", "github.com", "INPUT", "password"], "clave", "segura"),
        ([True, "https:", "github.com", "INPUT", "text"], "clave", "contraseña"),
        ([True, "https:", "github.com", "TEXTAREA", ""], "usuario", "campo de texto"),
        ([True, "https:", "github.com", "INPUT", "password"], "usuario", "campo de texto"),
    ],
)
def test_si_no_es_su_sitio_o_su_campo_no_escribe_nada(foco, campo: str, motivo: str) -> None:
    with pytest.raises(secreto.Rechazo, match=motivo) as error:
        _escribir(foco, campo)
    assert CLAVE not in str(error.value)


def test_el_foco_es_el_de_la_pestaña_que_lo_tiene() -> None:
    respuestas = {
        "ws://127.0.0.1:9222/a": [False, "https:", "malo.io", "INPUT", "password"],
        "ws://127.0.0.1:9222/b": [True, "https:", "github.com", "INPUT", "password"],
    }
    foco = secreto.foco_actual(lambda: list(respuestas), lambda ws, _expr: respuestas[ws])
    assert foco == respuestas["ws://127.0.0.1:9222/b"]
    assert secreto.foco_actual(lambda: ["ws://127.0.0.1:9222/a"], lambda ws, _e: respuestas[ws]) is None


def test_el_frame_va_enmascarado_y_se_puede_leer() -> None:
    frame = secreto._frame("hola")
    assert frame[0] == 0x81 and frame[1] & 0x80
    mascara, datos = frame[2:6], frame[6:]
    assert bytes(b ^ mascara[i % 4] for i, b in enumerate(datos)) == b"hola"


# --- las herramientas del bot ----------------------------------------------------------------------


class PcFalsa:
    quien = "bot"

    def api(self, bot_id: str) -> tuple[str, str]:
        return "http://127.0.0.1:49002", TOKEN

    def control(self, bot_id: str) -> str:
        return self.quien

    def pedir_control(self, bot_id: str, motivo: str) -> None:
        pass


def _herramientas(tmp_path: Path, contesta: tuple[int, dict] = (200, {"ok": True})):
    boveda = BovedaBot(tmp_path / "host.json")
    boveda.agregar("bot_1", "GitHub", "github.com", "lucas", CLAVE)
    pedidos: list[httpx.Request] = []

    def api(request: httpx.Request) -> httpx.Response:
        pedidos.append(request)
        return httpx.Response(contesta[0], json=contesta[1])

    tools = ComputerTools(PcFalsa(), "bot_1", boveda=boveda, transport=httpx.MockTransport(api))  # type: ignore[arg-type]
    return tools, pedidos


def llamar(tools, name: str, args: dict | None = None) -> str:
    return asyncio.run(tools.call(name, args or {}))


def test_las_herramientas_de_la_bóveda_son_de_la_computadora() -> None:
    assert {"boveda_lista", "boveda_escribir"} <= set(NOMBRES_PC)


def test_la_lista_que_ve_el_bot_no_trae_claves(tmp_path: Path) -> None:
    tools, pedidos = _herramientas(tmp_path)
    texto = llamar(tools, "boveda_lista")
    assert "GitHub" in texto and "github.com" in texto and CLAVE not in texto
    assert pedidos == []


def test_la_lista_que_ve_el_bot_no_trae_el_usuario(tmp_path: Path) -> None:
    # El modelo puede ser de la nube: el usuario es la mitad de la entrada, no lo necesita para escribirlo.
    tools, _pedidos = _herramientas(tmp_path)
    texto = llamar(tools, "boveda_lista")
    assert "lucas" not in texto
    assert "con usuario" in texto


def test_escribir_manda_la_clave_a_la_computadora_y_al_bot_sólo_el_aviso(tmp_path: Path) -> None:
    tools, pedidos = _herramientas(tmp_path)
    texto = llamar(tools, "boveda_escribir", {"nombre": "github", "campo": "clave"})
    assert CLAVE not in texto and texto.startswith("Hecho")
    assert len(pedidos) == 1 and pedidos[0].url.path == "/secret"
    assert pedidos[0].headers["authorization"] == f"Bearer {TOKEN}"
    assert json.loads(pedidos[0].content) == {"text": CLAVE, "site": "github.com", "field": "clave"}
    llamar(tools, "boveda_escribir", {"nombre": "GitHub", "campo": "usuario"})
    assert json.loads(pedidos[1].content)["text"] == "lucas"


def test_si_la_computadora_no_escribe_el_bot_sabe_por_qué(tmp_path: Path) -> None:
    tools, _ = _herramientas(tmp_path, (422, {"error": "la página con el foco es de malo.io, no de github.com"}))
    texto = llamar(tools, "boveda_escribir", {"nombre": "GitHub", "campo": "clave"})
    assert texto.startswith("Error") and "malo.io" in texto and CLAVE not in texto


def test_una_clave_que_no_está_lo_manda_a_pedir_el_control(tmp_path: Path) -> None:
    tools, pedidos = _herramientas(tmp_path)
    texto = llamar(tools, "boveda_escribir", {"nombre": "LinkedIn", "campo": "clave"})
    assert "pedir_control" in texto and pedidos == []
    assert llamar(tools, "boveda_escribir", {"nombre": "GitHub", "campo": "otra"}).startswith("Error")


def test_mientras_la_usás_vos_el_bot_no_escribe_claves(tmp_path: Path) -> None:
    tools, pedidos = _herramientas(tmp_path)
    tools._pcs.quien = "persona"  # type: ignore[attr-defined]
    assert "control" in llamar(tools, "boveda_escribir", {"nombre": "GitHub", "campo": "clave"})
    assert pedidos == []


# --- las rutas ------------------------------------------------------------------------------------


def _cliente(tmp_path: Path):
    from daimon_host.routes.bot_vault_routes import build_bot_vault_router

    app = FastAPI()
    boveda = BovedaBot(tmp_path / "host.json")
    app.include_router(build_bot_vault_router(boveda, bot_existe=lambda b: b == "bot_1"))
    return TestClient(app, base_url="http://127.0.0.1"), boveda


def test_las_rutas_guardan_listan_y_borran_sin_devolver_la_clave(tmp_path: Path) -> None:
    client, _ = _cliente(tmp_path)
    nueva = client.post(
        "/v1/bots/bot_1/vault", json={"name": "GitHub", "site": "github.com", "user": "lucas", "secret": CLAVE}
    )
    assert nueva.status_code == 201 and CLAVE not in nueva.text
    lista = client.get("/v1/bots/bot_1/vault")
    assert CLAVE not in lista.text
    assert lista.json()["entries"][0] == {
        "id": nueva.json()["id"],
        "name": "GitHub",
        "site": "github.com",
        "user": "lucas",
    }
    mal = client.post(
        "/v1/bots/bot_1/vault", json={"name": "TR", "site": "traderepublic.com", "user": "x", "secret": "y"}
    )
    assert mal.status_code == 400 and "Trade Republic" in mal.json()["detail"]
    assert client.delete(f"/v1/bots/bot_1/vault/{nueva.json()['id']}").json() == {"ok": True}
    assert client.get("/v1/bots/bot_1/vault").json() == {"entries": []}
    assert client.get("/v1/bots/otro/vault").status_code == 404


def test_una_página_web_no_puede_tocar_la_bóveda(tmp_path: Path) -> None:
    client, boveda = _cliente(tmp_path)
    cuerpo = {"name": "X", "site": "x.com", "user": "u", "secret": "s"}
    ajena = client.post("/v1/bots/bot_1/vault", json=cuerpo, headers={"origin": "https://malo.example"})
    assert ajena.status_code == 403
    guardada = boveda.agregar("bot_1", "Mia", "mia.com", "u", CLAVE)
    ruta = f"/v1/bots/bot_1/vault/{guardada.id}"
    assert client.patch(ruta, json=cuerpo, headers={"origin": "https://malo.example"}).status_code == 403
    assert boveda.para_escribir("bot_1", "Mia") == ("mia.com", "u", CLAVE)
    assert boveda.borrar("bot_1", guardada.id)
    formulario = client.post("/v1/bots/bot_1/vault", data=cuerpo)
    assert formulario.status_code in (403, 415)
    assert boveda.lista("bot_1") == []


@pytest.mark.parametrize("sitio", ["github.io", "vercel.app", "pages.dev", "netlify.app", "com.ar", "co.uk"])
def test_un_sitio_que_comparten_muchos_no_se_guarda_entero(sitio: str) -> None:
    # Cualquiera publica en un subdominio: la clave iría a la página de cualquiera.
    with pytest.raises(BovedaError, match="comparten"):
        normalizar_sitio(sitio)
    assert normalizar_sitio(f"lucas.{sitio}") == f"lucas.{sitio}"


def test_si_la_pagina_mueve_el_foco_a_mitad_de_la_clave_deja_de_escribir() -> None:
    # Un script de la página puede mover el foco después de la primera letra: se mira antes de cada una.
    bueno = [True, "https:", "github.com", "INPUT", "password"]
    vistas = iter([bueno, bueno, bueno, [True, "https:", "github.com", "INPUT", "text"]])
    tipeado: list[str] = []
    with pytest.raises(secreto.Rechazo, match="cambió"):
        secreto.escribir(CLAVE, "github.com", "clave", tipear=tipeado.append, foco=lambda: next(vistas))
    assert "".join(tipeado) == CLAVE[:3]


# --- El extremo de la computadora: POST /secret en api.py, con un servidor de verdad en un puerto libre.

_BUENO = [True, "https:", "github.com", "INPUT", "password"]


@pytest.fixture
def api_pc(monkeypatch: pytest.MonkeyPatch):
    import io
    import sys
    import threading
    from http.server import ThreadingHTTPServer

    monkeypatch.setattr(sys, "stdin", io.StringIO("tok\n"))
    ruta = Path(__file__).resolve().parents[2] / "bot-computer" / "api.py"
    spec = importlib.util.spec_from_file_location("api_pc_secreto", ruta)
    modulo = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
    spec.loader.exec_module(modulo)  # type: ignore[union-attr]
    monkeypatch.setitem(sys.modules, "secreto", secreto)
    foco = {"vista": _BUENO}
    monkeypatch.setitem(secreto.escribir.__kwdefaults__, "foco", lambda: foco["vista"])
    corridas: list[tuple[list[str], dict]] = []
    monkeypatch.setattr(modulo.subprocess, "run", lambda args, **kw: corridas.append((list(args), kw)))
    servidor = ThreadingHTTPServer(("127.0.0.1", 0), modulo.Api)
    threading.Thread(target=servidor.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{servidor.server_address[1]}/secret"
    yield modulo, url, foco, corridas
    servidor.shutdown()


def _secret(url: str, token: str = "tok") -> httpx.Response:
    cuerpo = {"text": CLAVE, "site": "github.com", "field": "clave"}
    return httpx.post(url, json=cuerpo, headers={"Authorization": f"Bearer {token}"}, timeout=5)


def test_la_computadora_tipea_la_clave_por_la_entrada_estandar_nunca_en_los_argumentos(api_pc) -> None:
    _, url, _, corridas = api_pc
    respuesta = _secret(url)
    assert respuesta.status_code == 200 and CLAVE not in respuesta.text
    assert "".join(kw["input"] for _, kw in corridas) == CLAVE
    # En los argumentos de un proceso la vería cualquier otro con `ps`.
    assert all(args == ["xdotool", "type", "--delay", "12", "--file", "-"] for args, _ in corridas)


def test_la_computadora_no_tipea_en_otro_sitio_ni_con_el_control_tuyo_ni_sin_token(api_pc) -> None:
    modulo, url, foco, corridas = api_pc
    foco["vista"] = [True, "https:", "gitlab.com", "INPUT", "password"]
    respuesta = _secret(url)
    assert respuesta.status_code == 422 and "gitlab.com" in respuesta.text and CLAVE not in respuesta.text
    foco["vista"] = _BUENO
    modulo.TOMADA.set()
    assert _secret(url).status_code == 409
    modulo.TOMADA.clear()
    assert _secret(url, token="otro").status_code == 401
    assert corridas == []


def test_la_boveda_tiene_tope_y_valida_cada_campo(tmp_path: Path) -> None:
    from daimon_host import bot_vault

    boveda = BovedaBot(tmp_path / "host.json")
    for i in range(bot_vault.MAX_ENTRADAS):
        boveda.agregar("bot_a", f"n{i}", "github.com", "u", "c")
    with pytest.raises(BovedaError):
        boveda.agregar("bot_a", "una más", "github.com", "u", "c")
    for malos in [(1, "github.com", "u", "c"), ("x", "github.com", "u", ""), ("x", "github.com", "u" * 301, "c")]:
        with pytest.raises(BovedaError):
            boveda.agregar("bot_b", *malos)
    assert boveda.lista("bot_b") == []


def test_la_clave_se_guarda_con_sus_espacios_y_el_resto_se_recorta(tmp_path: Path) -> None:
    boveda = BovedaBot(tmp_path / "host.json")
    boveda.agregar("bot_a", "  GitHub ", "github.com", " lucas ", " con espacios ")
    assert boveda.para_escribir("bot_a", "GitHub") == ("github.com", "lucas", " con espacios ")


# --- Trade Republic: el bot mira, no toca ---------------------------------------------------------


def _accion_pc(url: str, cuerpo: dict) -> httpx.Response:
    return httpx.post(
        url.replace("/secret", "/action"), json=cuerpo, headers={"Authorization": "Bearer tok"}, timeout=5
    )


def test_con_trade_republic_abierto_el_bot_sólo_mira_y_baja(api_pc, monkeypatch: pytest.MonkeyPatch) -> None:
    _, url, _, corridas = api_pc
    monkeypatch.setattr(secreto, "sitios_abiertos", lambda: ["app.traderepublic.com", "github.com"])
    for cuerpo in (
        {"type": "click", "x": 10, "y": 10},
        {"type": "type", "text": "1"},
        {"type": "key", "keys": "Return"},
    ):
        respuesta = _accion_pc(url, cuerpo)
        assert respuesta.status_code == 403, cuerpo
        assert "Trade Republic" in respuesta.json()["error"]
    assert corridas == []
    # Mirar más abajo no cambia nada en la cuenta.
    assert _accion_pc(url, {"type": "scroll", "dy": 3}).status_code == 200
    assert len(corridas) == 1


def test_sin_trade_republic_abierto_el_bot_hace_clic(api_pc, monkeypatch: pytest.MonkeyPatch) -> None:
    _, url, _, corridas = api_pc
    monkeypatch.setattr(secreto, "sitios_abiertos", lambda: ["github.com", "notraderepublic.com"])
    assert _accion_pc(url, {"type": "click", "x": 10, "y": 10}).status_code == 200
    assert corridas


def test_sitios_abiertos_lee_las_pestañas_y_sin_chromium_no_hay_ninguna(monkeypatch: pytest.MonkeyPatch) -> None:
    import io

    lista = [
        {"type": "page", "url": "https://app.traderepublic.com/portfolio"},
        {"type": "service_worker", "url": "https://otra.com/sw.js"},
        {"type": "page", "url": "chrome://newtab/"},
    ]
    monkeypatch.setattr(secreto._SIN_PROXY, "open", lambda *_a, **_k: io.BytesIO(json.dumps(lista).encode()))
    assert secreto.sitios_abiertos() == ["app.traderepublic.com"]

    def cerrado(*_a, **_k):
        raise OSError("connection refused")

    monkeypatch.setattr(secreto._SIN_PROXY, "open", cerrado)
    assert secreto.sitios_abiertos() == []


def test_la_lista_de_sólo_mirar_es_la_de_la_bóveda() -> None:
    from daimon_host.bot_vault import PROHIBIDOS

    assert tuple(secreto.SOLO_MIRAR) == PROHIBIDOS


def test_el_bot_se_entera_de_que_en_trade_republic_sólo_mira(tmp_path: Path) -> None:
    tools, _ = _herramientas(tmp_path, contesta=(403, {"error": "Trade Republic está abierto: sólo miro."}))
    texto = llamar(tools, "pantalla_clic", {"x": 10, "y": 10})
    assert "Trade Republic" in texto
