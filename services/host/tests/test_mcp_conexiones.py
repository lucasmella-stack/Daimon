"""Conexiones MCP con su propio inicio de sesión, contra un servidor MCP y uno de autorización de mentira."""

from __future__ import annotations

import re
import stat
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

# Sin el SDK de MCP (un venv sin `uv sync`), el host arranca sin estas rutas: no hay qué probar.
pytest.importorskip("mcp")

from fake_mcp_oauth import servidor_mcp  # noqa: E402
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.mcp_conexiones import (
    CATALOGO,
    BovedaMcp,
    ConexionesMcp,
    ConexionInvalida,
    autorizacion_permitida,
    validar_url,
)
from daimon_host.routes.mcp_routes import build_mcp_router

VUELTA = "http://127.0.0.1:8180/v1/mcp/oauth/callback"


def _cliente(tmp_path: Path) -> tuple[TestClient, ConexionesMcp, list[str]]:
    abiertas: list[str] = []
    conexiones = ConexionesMcp(
        BovedaMcp(tmp_path / "host.json"), redirect_uri=VUELTA, abrir_navegador=lambda u: abiertas.append(u) or True
    )
    app = FastAPI()
    app.include_router(build_mcp_router(conexiones))
    return TestClient(app), conexiones, abiertas


def _autorizar(auth_url: str) -> dict[str, str]:
    """Lo que hace la persona en el navegador: el servicio redirige a la vuelta de Daimon."""
    respuesta = httpx.get(auth_url, follow_redirects=False)
    destino = respuesta.headers["location"]
    assert destino.startswith(VUELTA)
    return {k: v[0] for k, v in parse_qs(urlsplit(destino).query).items()}


def _esperar_conectado(client: TestClient, server_id: str) -> dict:
    for _ in range(200):
        fila = next(s for s in client.get("/v1/mcp/servers").json()["servers"] if s["id"] == server_id)
        if fila["connected"] and not fila["waiting"]:
            return fila
        time.sleep(0.05)
    raise AssertionError(f"no terminó de conectar: {fila}")


def test_connecting_registers_itself_logs_in_and_lists_the_tools(tmp_path: Path) -> None:
    client, _, abiertas = _cliente(tmp_path)
    with servidor_mcp() as (url, autorizacion), client:
        server_id = client.post("/v1/mcp/servers", json={"url": url, "label": "Prueba"}).json()["id"]
        respuesta = client.post(f"/v1/mcp/servers/{server_id}/connect").json()
        assert respuesta["status"] == "waiting" and respuesta["opened"] is True
        assert abiertas == [respuesta["auth_url"]]
        # Daimon se registró solo, con PKCE y su propia vuelta.
        assert len(autorizacion.clientes) == 1
        cliente = next(iter(autorizacion.clientes.values()))
        assert cliente["redirect_uris"] == [VUELTA] and cliente["client_name"] == "Daimon"
        assert "code_challenge" in respuesta["auth_url"]

        params = _autorizar(respuesta["auth_url"])
        pagina = client.get("/v1/mcp/oauth/callback", params=params)
        assert pagina.status_code == 200 and "Listo" in pagina.text
        fila = _esperar_conectado(client, server_id)
    assert [h["name"] for h in fila["tools"]] == ["saludar", "borrar_pagina", "crear_algo", "limpiar", "lenta"]
    assert fila["tools"][0]["description"] == "Devuelve el saludo para un nombre."
    texto = client.get("/v1/mcp/servers").text
    for token in autorizacion.tokens:
        assert token not in texto
    archivo = tmp_path / "mcp-servers.json"
    assert stat.S_IMODE(archivo.stat().st_mode) == 0o600
    for token in autorizacion.tokens:
        assert token not in archivo.read_text(encoding="utf-8")


def test_once_connected_it_reconnects_without_asking_again(tmp_path: Path) -> None:
    client, conexiones, abiertas = _cliente(tmp_path)
    with servidor_mcp() as (url, autorizacion), client:
        server_id = client.post("/v1/mcp/servers", json={"url": url}).json()["id"]
        auth_url = client.post(f"/v1/mcp/servers/{server_id}/connect").json()["auth_url"]
        client.get("/v1/mcp/oauth/callback", params=_autorizar(auth_url))
        _esperar_conectado(client, server_id)
        otra = client.post(f"/v1/mcp/servers/{server_id}/connect").json()
        assert otra["status"] == "connected" and len(otra["tools"]) == 5
        # Ni otro registro ni otra autorización: usó lo guardado.
        assert len(autorizacion.clientes) == 1 and autorizacion.pedidos_authorize == 1 and len(abiertas) == 1


def test_an_expired_token_is_refreshed_silently(tmp_path: Path) -> None:
    client, _, abiertas = _cliente(tmp_path)
    with servidor_mcp() as (url, autorizacion), client:
        autorizacion.vida = 2
        server_id = client.post("/v1/mcp/servers", json={"url": url}).json()["id"]
        auth_url = client.post(f"/v1/mcp/servers/{server_id}/connect").json()["auth_url"]
        client.get("/v1/mcp/oauth/callback", params=_autorizar(auth_url))
        _esperar_conectado(client, server_id)
        primeros = set(autorizacion.tokens)
        time.sleep(3)
        otra = client.post(f"/v1/mcp/servers/{server_id}/connect")
        assert otra.json()["status"] == "connected", otra.text
        assert autorizacion.pedidos_authorize == 1 and len(abiertas) == 1
        # Pidió un token nuevo con el de refresco.
        assert set(autorizacion.tokens) - primeros


def test_denying_in_the_service_says_so(tmp_path: Path) -> None:
    client, _, _ = _cliente(tmp_path)
    with servidor_mcp() as (url, autorizacion), client:
        autorizacion.permitir = False
        server_id = client.post("/v1/mcp/servers", json={"url": url}).json()["id"]
        auth_url = client.post(f"/v1/mcp/servers/{server_id}/connect").json()["auth_url"]
        params = _autorizar(auth_url)
        assert params["error"] == "access_denied"
        pagina = client.get("/v1/mcp/oauth/callback", params=params)
        assert pagina.status_code == 400 and "No se dio permiso" in pagina.text
        for _ in range(100):
            fila = next(s for s in client.get("/v1/mcp/servers").json()["servers"] if s["id"] == server_id)
            if not fila["waiting"]:
                break
            time.sleep(0.05)
    assert fila["connected"] is False and "permiso" in fila["error"]


def test_a_callback_with_an_unknown_state_is_ignored(tmp_path: Path) -> None:
    client, _, _ = _cliente(tmp_path)
    with client:
        pagina = client.get("/v1/mcp/oauth/callback", params={"code": "x", "state": "inventado"})
    assert pagina.status_code == 400 and "ya no está en curso" in pagina.text
    assert "x" not in pagina.headers.get("location", "")


def test_an_open_server_connects_without_login(tmp_path: Path) -> None:
    client, _, abiertas = _cliente(tmp_path)
    with servidor_mcp(con_oauth=False) as (url, _), client:
        server_id = client.post("/v1/mcp/servers", json={"url": url}).json()["id"]
        respuesta = client.post(f"/v1/mcp/servers/{server_id}/connect").json()
    assert respuesta["status"] == "connected" and abiertas == []
    fila = next(s for s in client.get("/v1/mcp/servers").json()["servers"] if s["id"] == server_id)
    assert fila["connected"] is True


def test_an_unreachable_server_gives_a_fixed_message(tmp_path: Path) -> None:
    from fake_mcp_oauth import puerto_libre

    client, _, _ = _cliente(tmp_path)
    with client:
        server_id = client.post("/v1/mcp/servers", json={"url": f"http://127.0.0.1:{puerto_libre()}/mcp"}).json()["id"]
        respuesta = client.post(f"/v1/mcp/servers/{server_id}/connect")
    assert respuesta.status_code == 400
    assert respuesta.json()["detail"] == "No se pudo hablar con el servidor MCP. Revisá la dirección y probá de nuevo."


def test_disconnecting_forgets_the_tokens(tmp_path: Path) -> None:
    client, _, _ = _cliente(tmp_path)
    with servidor_mcp() as (url, _), client:
        server_id = client.post("/v1/mcp/servers", json={"url": url}).json()["id"]
        auth_url = client.post(f"/v1/mcp/servers/{server_id}/connect").json()["auth_url"]
        client.get("/v1/mcp/oauth/callback", params=_autorizar(auth_url))
        _esperar_conectado(client, server_id)
        assert client.delete(f"/v1/mcp/servers/{server_id}").json() == {"ok": True}
    ids = [s["id"] for s in client.get("/v1/mcp/servers").json()["servers"]]
    assert server_id not in ids
    assert client.delete("/v1/mcp/servers/no-existe").status_code == 404


def test_a_login_page_that_is_not_https_is_never_opened(tmp_path: Path) -> None:
    """La dirección para autorizar la decide el servidor: una sin https no se abre ni se muestra."""
    client, _, abiertas = _cliente(tmp_path)
    with servidor_mcp() as (url, autorizacion), client:
        autorizacion.autorizar_en = "http://sitio.ejemplo/authorize"
        server_id = client.post("/v1/mcp/servers", json={"url": url, "label": "Prueba"}).json()["id"]
        respuesta = client.post(f"/v1/mcp/servers/{server_id}/connect")
        assert respuesta.status_code == 400
        assert respuesta.json()["detail"] == "Ese servicio pide iniciar sesión en una dirección que no es https."
        assert abiertas == []
        fila = next(s for s in client.get("/v1/mcp/servers").json()["servers"] if s["id"] == server_id)
        assert fila["connected"] is False and fila["waiting"] is False


@pytest.mark.parametrize(
    ("direccion", "servidor", "se_abre"),
    [
        ("https://cuenta.ejemplo.com/authorize?x=1", "https://mcp.ejemplo.com/mcp", True),
        ("http://cuenta.ejemplo.com/authorize", "https://mcp.ejemplo.com/mcp", False),
        # http hacia esta compu sólo si el servidor MCP también es de esta compu.
        ("http://127.0.0.1:9000/authorize", "http://127.0.0.1:8000/mcp", True),
        ("http://localhost:9000/authorize", "http://localhost:8000/mcp", True),
        ("http://127.0.0.1:631/admin", "https://mcp.ejemplo.com/mcp", False),
        ("http://localhost:8080/", "https://mcp.ejemplo.com/mcp", False),
        ("http://127.0.0.1.ejemplo.com/authorize", "http://127.0.0.1:8000/mcp", False),
        ("file:///etc/passwd", "http://127.0.0.1:8000/mcp", False),
        ("javascript:alert(1)", "https://mcp.ejemplo.com/mcp", False),
        ("https:///sin-host", "https://mcp.ejemplo.com/mcp", False),
        ("http://[::1", "http://127.0.0.1:8000/mcp", False),
    ],
)
def test_which_login_pages_may_be_opened(direccion: str, servidor: str, se_abre: bool) -> None:
    assert autorizacion_permitida(direccion, servidor) is se_abre


def test_the_catalog_is_listed_and_unconnected(tmp_path: Path) -> None:
    client, _, _ = _cliente(tmp_path)
    servidores = client.get("/v1/mcp/servers").json()["servers"]
    assert [s["id"] for s in servidores] == [s.id for s in CATALOGO]
    assert all(s["connected"] is False and s["url"].startswith("https://") for s in servidores)
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize(
    ("url", "detalle"),
    [
        ("http://servidor.ejemplo.com/mcp", "El servidor MCP tiene que usar https."),
        ("https://usuario:clave@ejemplo.com/mcp", "La dirección va sin usuario"),
        ("https://ejemplo.com/mcp?token=x", "La dirección va sin usuario"),
        ("", "Falta la dirección del servidor MCP."),
        ("https://mcp.notion.com/mcp", "Ese servidor ya está en la lista"),
    ],
)
def test_bad_addresses_are_refused(tmp_path: Path, url: str, detalle: str) -> None:
    client, _, _ = _cliente(tmp_path)
    respuesta = client.post("/v1/mcp/servers", json={"url": url})
    assert respuesta.status_code == 400 and respuesta.json()["detail"].startswith(detalle)


def test_validar_url_keeps_loopback_http() -> None:
    assert validar_url("http://127.0.0.1:9000/mcp") == "http://127.0.0.1:9000/mcp"
    with pytest.raises(ConexionInvalida):
        validar_url("ftp://x.com")


def test_tokens_never_reach_the_logs(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level("DEBUG")
    client, _, _ = _cliente(tmp_path)
    with servidor_mcp() as (url, autorizacion), client:
        server_id = client.post("/v1/mcp/servers", json={"url": url}).json()["id"]
        auth_url = client.post(f"/v1/mcp/servers/{server_id}/connect").json()["auth_url"]
        params = _autorizar(auth_url)
        client.get("/v1/mcp/oauth/callback", params=params)
        _esperar_conectado(client, server_id)
    # Lo del host (no lo que escribe el cliente de prueba al hacer de navegador).
    del_host = "\n".join(
        r.getMessage() for r in caplog.records if r.name != "httpx" and not r.name.startswith("httpcore.")
    )
    for token in autorizacion.tokens:
        assert token not in del_host
    assert params["code"] not in del_host


def test_the_access_log_hides_the_callback_query() -> None:
    import logging

    from daimon_host.routes.mcp_routes import _SinCodigoEnElAcceso

    registro = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        "",
        0,
        '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1", "GET", "/v1/mcp/oauth/callback?code=SECRETO&state=x", "1.1", 200),
        None,
    )
    _SinCodigoEnElAcceso().filter(registro)
    assert "SECRETO" not in registro.getMessage() and "/v1/mcp/oauth/callback" in registro.getMessage()


def test_the_host_mounts_the_routes(tmp_path: Path) -> None:
    from daimon_host.backends import StubBackend
    from daimon_host.server import create_app

    app = create_app(local_backend=StubBackend(), cloud_backend=None, config_path=tmp_path / "host.json")
    assert [s["id"] for s in TestClient(app).get("/v1/mcp/servers").json()["servers"]][:2] == ["notion", "linear"]


def test_a_callback_with_a_wrong_state_does_not_finish_a_pending_login(tmp_path: Path) -> None:
    client, _, _ = _cliente(tmp_path)
    with servidor_mcp() as (url, _), client:
        server_id = client.post("/v1/mcp/servers", json={"url": url}).json()["id"]
        auth_url = client.post(f"/v1/mcp/servers/{server_id}/connect").json()["auth_url"]
        params = _autorizar(auth_url)
        falsa = client.get("/v1/mcp/oauth/callback", params={"code": params["code"], "state": "otro"})
        assert falsa.status_code == 400
        fila = next(s for s in client.get("/v1/mcp/servers").json()["servers"] if s["id"] == server_id)
        assert fila["waiting"] is True and fila["connected"] is False
        client.get("/v1/mcp/oauth/callback", params=params)
        _esperar_conectado(client, server_id)


def test_adding_the_same_address_again_keeps_the_connection(tmp_path: Path) -> None:
    client, _, _ = _cliente(tmp_path)
    with servidor_mcp() as (url, _), client:
        server_id = client.post("/v1/mcp/servers", json={"url": url}).json()["id"]
        auth_url = client.post(f"/v1/mcp/servers/{server_id}/connect").json()["auth_url"]
        client.get("/v1/mcp/oauth/callback", params=_autorizar(auth_url))
        _esperar_conectado(client, server_id)
        assert client.post("/v1/mcp/servers", json={"url": url}).json()["id"] == server_id
        fila = next(s for s in client.get("/v1/mcp/servers").json()["servers"] if s["id"] == server_id)
        assert fila["connected"] is True and len(fila["tools"]) == 5


def _conexiones_de_la_app() -> dict[str, tuple[str, bool]]:
    """id -> (nombre, si va por servidor MCP), leído de la lista que dibuja la app."""
    fuente = (Path(__file__).resolve().parents[3] / "packages/core/src/connectors.ts").read_text(encoding="utf-8")
    lista = fuente[fuente.index("export const CONNECTORS") :]
    vistas: dict[str, tuple[str, bool]] = {}
    for trozo in re.split(r'(?=\bid: ")', lista)[1:]:
        conexion = re.match(r'id: "([^"]+)"', trozo)
        nombre = re.search(r'label: "([^"]+)"', trozo)
        assert conexion and nombre, trozo[:80]
        vistas[conexion.group(1)] = (nombre.group(1), "mcp: true" in trozo)
    return vistas


def test_the_app_and_the_host_list_the_same_mcp_services() -> None:
    # Son dos listas de la misma verdad: una cajita sin servicio detrás no conecta nunca, y un
    # servicio sin cajita no se ve.
    de_la_app = {i: nombre for i, (nombre, por_mcp) in _conexiones_de_la_app().items() if por_mcp}
    assert de_la_app == {s.id: s.label for s in CATALOGO}


def test_every_catalog_service_has_its_own_valid_address() -> None:
    assert len({s.id for s in CATALOGO}) == len(CATALOGO)
    assert len({s.url for s in CATALOGO}) == len(CATALOGO)
    for servicio in CATALOGO:
        assert validar_url(servicio.url) == servicio.url, servicio.id
        assert servicio.url.startswith("https://"), servicio.id
    # Stripe entró el 29/11/2026 por decisión de Lucas: como toda conexión, nace en sólo lectura
    # (test_mcp_permiso.py). Los demás que mueven plata siguen sin estar.
    assert not {"paypal", "square", "plaid"} & {s.id for s in CATALOGO}
