"""The auth gates, exhaustively: every door into the host, HTTP and WebSocket.

Estos tests existen porque el bug recurrente del repo NO es "el helper de auth
está mal" — es "el helper existe pero alguien abrió una puerta sin usarlo". Así
se colaron 46 llamadas sin auth y una PowerShell remota sin autenticar.

Por eso el test central acá (`test_every_http_route_requires_the_key`) no prueba
una ruta: enumera TODAS las rutas registradas y exige que cada una esté detrás de
la clave, salvo las de una lista blanca chiquita y explícita. Una ruta nueva sin
auth rompe el test sola, sin que nadie se acuerde de agregarlo.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from starlette.routing import WebSocketRoute
from starlette.websockets import WebSocketDisconnect
from stubs import _CloudStub

from daimon_host.api_key import API_KEY_HEADER
from daimon_host.backends import StubBackend
from daimon_host.server import create_app

KEY = "test-secret-key"

# Las ÚNICAS rutas HTTP que pueden responder sin la clave compartida, cada una
# con la razón por la que no puede mandarla. Si agregás algo acá, justificalo.
#
#   /health              sonda de vida; no expone nada sensible.
#   /api/auth/*          bootstrap de sesión: el cliente todavía no tiene con qué
#                        autenticarse. Mismo exento que host-rs (auth.rs).
EXPECTED_OPEN_PATHS = {"/health"}
EXPECTED_OPEN_PREFIXES = ("/api/auth/",)


@pytest.fixture
def app(tmp_path, monkeypatch):
    return create_app(
        local_backend=StubBackend(),
        cloud_backend=_CloudStub(),
        config_path=tmp_path / "host.json",
        profile="full",
    )


def _is_expected_open(path: str) -> bool:
    return path in EXPECTED_OPEN_PATHS or path.startswith(EXPECTED_OPEN_PREFIXES)


def _http_routes(app) -> list[tuple[str, str]]:
    """Every registered (method, path), minus FastAPI's own docs routes."""
    routes = []
    for route in _walk_routes(app.routes):
        path = getattr(route, "path", "")
        methods = getattr(route, "methods", None)
        if not methods or path.startswith(("/openapi", "/docs", "/redoc")):
            continue
        for method in methods - {"HEAD", "OPTIONS"}:
            routes.append((method, path))
    return sorted(routes)


def _walk_routes(routes):
    """Yield routes recursively across FastAPI's included-router wrappers.

    FastAPI 0.141 keeps included routers as nested ``_IncludedRouter`` objects
    instead of flattening them into ``app.routes``. Security enumeration must
    understand both shapes or a dependency upgrade silently stops auditing most
    of the host's doors.
    """
    for route in routes:
        yield route
        nested = getattr(route, "routes", None)
        if nested is None:
            original_router = getattr(route, "original_router", None)
            nested = getattr(original_router, "routes", None)
        if nested:
            yield from _walk_routes(nested)


def test_every_http_route_requires_the_key(app, monkeypatch):
    """Ni una sola ruta HTTP responde sin la clave, salvo la lista blanca."""
    monkeypatch.setenv("DAIMON_API_KEY", KEY)
    client = TestClient(app)

    unprotected: list[str] = []
    for method, path in _http_routes(app):
        if _is_expected_open(path):
            continue
        # Path params rellenados con un valor cualquiera: nos importa el 401 del
        # middleware, que corre ANTES de que la ruta parsee nada.
        url = path.replace("{task_id}", "x").replace("{name}", "x")
        url = url.replace("{transcript_id}", "1").replace("{approval_id}", "1")
        url = url.replace("{convo_id}", "1").replace("{key}", "x")
        url = url.replace("{connection_id}", "1")

        response = client.request(method, url)
        if response.status_code != 401:
            unprotected.append(f"{method} {path} -> {response.status_code}")

    assert not unprotected, "Estas rutas respondieron SIN la clave compartida:\n  " + "\n  ".join(unprotected)


def test_the_open_list_is_exactly_what_we_expect(app):
    """Congela la lista blanca: agregar una ruta exenta tiene que ser deliberado."""
    open_paths = {path for _method, path in _http_routes(app) if _is_expected_open(path)}
    assert open_paths == {
        "/health",
        "/api/auth/config",
        "/api/auth/login",
        "/api/auth/register",
        "/api/auth/me",
        # Sin la clave compartida pero con sesión obligatoria, igual que /me
        # (test_auth_account.py::test_editing_needs_a_session).
        "/api/auth/password",
        "/api/auth/github/device",
        "/api/auth/github/device/poll",
    }


def test_websocket_routes_are_the_ones_we_think(app):
    """Si aparece un WebSocket nuevo, alguien tiene que decidir si va autenticado."""
    sockets = {route.path for route in _walk_routes(app.routes) if isinstance(route, WebSocketRoute)}
    assert sockets == {"/ws/terminal"}


# ── /ws/terminal: el que abría una shell sin autenticar ───────────────────────


def test_terminal_socket_rejects_a_missing_key(app, monkeypatch):
    monkeypatch.setenv("DAIMON_API_KEY", KEY)
    client = TestClient(app)
    with (
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect("/ws/terminal") as ws,
    ):
        ws.receive_json()


def test_terminal_socket_rejects_a_wrong_key(app, monkeypatch):
    monkeypatch.setenv("DAIMON_API_KEY", KEY)
    client = TestClient(app)
    with (
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect("/ws/terminal", headers={API_KEY_HEADER: "not-the-key"}) as ws,
    ):
        ws.receive_json()


def test_terminal_socket_accepts_the_key_in_the_header(app, monkeypatch):
    monkeypatch.setenv("DAIMON_API_KEY", KEY)
    client = TestClient(app)
    with client.websocket_connect("/ws/terminal", headers={API_KEY_HEADER: KEY}) as ws:
        ws.send_json({"type": "input", "text": "exit\n"})


def test_terminal_socket_accepts_the_key_in_the_query_param(app, monkeypatch):
    """El browser no puede mandar headers en `new WebSocket()`."""
    monkeypatch.setenv("DAIMON_API_KEY", KEY)
    client = TestClient(app)
    with client.websocket_connect(f"/ws/terminal?key={KEY}") as ws:
        ws.send_json({"type": "input", "text": "exit\n"})


def test_terminal_socket_accepts_the_key_as_a_subprotocol(app, monkeypatch):
    """Canal preferido del browser: no deja la clave escrita en los access logs."""
    monkeypatch.setenv("DAIMON_API_KEY", KEY)
    client = TestClient(app)
    with client.websocket_connect("/ws/terminal", subprotocols=[f"daimon-key.{KEY}"]) as ws:
        ws.send_json({"type": "input", "text": "exit\n"})


def test_terminal_socket_is_open_when_no_key_is_configured(app, monkeypatch):
    """Fail-open: sin DAIMON_API_KEY el dev local sigue andando igual que siempre."""
    monkeypatch.delenv("DAIMON_API_KEY", raising=False)
    client = TestClient(app)
    with client.websocket_connect("/ws/terminal") as ws:
        ws.send_json({"type": "input", "text": "exit\n"})


@pytest.mark.parametrize("peer", ["127.0.0.1", "::ffff:127.0.0.1"])
def test_without_a_key_a_foreign_page_does_not_get_a_terminal(app, monkeypatch, peer):
    """CORS no alcanza a los WebSocket: una página cualquiera abría un shell en la máquina."""
    monkeypatch.delenv("DAIMON_API_KEY", raising=False)
    local = TestClient(app, base_url="http://127.0.0.1:8082", client=(peer, 40000))
    page = {"Host": "127.0.0.1:8082", "Origin": "https://evil.example"}
    assert local.get("/v1/phone", headers=page).status_code == 401
    with (
        pytest.raises(WebSocketDisconnect),
        local.websocket_connect("/ws/terminal", headers={"Host": "127.0.0.1:8082", "Origin": "https://evil.example"}),
    ):
        pass
    with local.websocket_connect("/ws/terminal", headers={"Host": "127.0.0.1:8082", "Origin": "tauri://localhost"}):
        pass
