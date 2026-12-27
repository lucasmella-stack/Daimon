"""«Conectar OpenRouter» con un clic: la persona inicia sesión en el navegador y la key llega sola (PKCE)."""

from __future__ import annotations

import base64
import hashlib
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from daimon_host.openrouter_connect import OpenRouterConnect
from daimon_host.provider_connections import ProviderConnectionStore, ProviderGateway

CALLBACK = "http://localhost:8180/v1/provider-connections/openrouter/callback"
KEY = "sk-or-v1-clave-de-prueba-0000"
MODELS = {
    "data": [
        {"id": "a/pago", "pricing": {"prompt": "0.1", "completion": "0.2"}, "supported_parameters": ["tools"]},
        {"id": "b/gratis:free", "pricing": {"prompt": "0", "completion": "0"}, "supported_parameters": ["tools"]},
    ]
}


class Exchange:
    """El lado de OpenRouter: canjea el código por una key y lista modelos."""

    def __init__(self, status: int = 200) -> None:
        self.status = status
        self.bodies: list[dict] = []

    def post(self, url: str, json: dict, timeout: float) -> httpx.Response:  # noqa: A002 - firma de httpx
        assert url == "https://openrouter.ai/api/v1/auth/keys"
        self.bodies.append(json)
        body = {"key": KEY} if self.status == 200 else {"error": "invalid code"}
        return httpx.Response(self.status, json=body, request=httpx.Request("POST", url))


def _models_transport() -> httpx.MockTransport:
    return httpx.MockTransport(lambda request: httpx.Response(200, json=MODELS))


@pytest.fixture()
def flow(tmp_path: Path):
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    exchange = Exchange()
    opened: list[str] = []
    connect = OpenRouterConnect(
        store,
        ProviderGateway(store, transport=_models_transport()),
        redirect_uri=CALLBACK,
        post=exchange.post,
        open_browser=lambda url: opened.append(url) or True,
    )
    return connect, store, exchange, opened


def _query(url: str) -> dict[str, str]:
    return {key: values[0] for key, values in parse_qs(urlsplit(url).query).items()}


def test_starting_opens_openrouter_with_a_pkce_challenge_and_our_callback(flow):
    connect, _store, _exchange, opened = flow

    started = connect.start()

    assert opened == [started["authorize_url"]] and started["opened"] is True
    assert started["authorize_url"].startswith("https://openrouter.ai/auth?")
    query = _query(started["authorize_url"])
    assert query["callback_url"] == CALLBACK
    assert query["code_challenge_method"] == "S256"
    assert query["key_label"] == "Daimon"
    assert len(query["code_challenge"]) == 43 and len(query["state"]) >= 20


def test_the_callback_trades_the_code_and_creates_the_connection_with_its_free_models(flow):
    connect, store, exchange, opened = flow
    query = _query(connect.start()["authorize_url"])

    message = connect.finish("codigo-123", query["state"])

    assert message.startswith("Listo")
    sent = exchange.bodies[0]
    assert sent["code"] == "codigo-123" and sent["code_challenge_method"] == "S256"
    # El verificador que viaja es el del desafío que se mostró: eso es PKCE.
    digest = hashlib.sha256(sent["code_verifier"].encode()).digest()
    assert base64.urlsafe_b64encode(digest).rstrip(b"=").decode() == query["code_challenge"]
    [connection] = store.list()
    assert connection["provider"] == "openrouter" and connection["api_key_configured"] is True
    assert connection["free_models"] == ["b/gratis:free"]
    assert store.api_key(connection["id"]) == KEY
    assert KEY not in message and KEY not in str(connection)


def test_connecting_again_renews_the_key_of_the_same_connection(flow):
    connect, store, _exchange, _opened = flow
    old = store.create(provider="openrouter", label="or", base_url=None, default_model=None, api_key="clave-vieja-000")

    connect.finish("codigo", _query(connect.start()["authorize_url"])["state"])

    [connection] = store.list()
    assert connection["id"] == old["id"], "los bots apuntan a la conexión por id: no se crea otra"
    assert store.api_key(old["id"]) == KEY


def test_the_count_of_finished_connections_only_moves_when_one_really_ends(flow):
    """El escritorio lo usa para saber que ESTA conexión terminó: «ya hay una key» no prueba nada."""
    connect, store, _exchange, _opened = flow
    store.create(provider="openrouter", label="or", base_url=None, default_model=None, api_key="clave-vieja-000")
    started = connect.start()
    assert started["completed"] == 0 and connect.completed() == 0

    connect.finish(None, _query(started["authorize_url"])["state"])  # dijo que no en OpenRouter
    connect.finish("codigo", "estado-inventado")
    assert connect.completed() == 0

    connect.finish("codigo", _query(connect.start()["authorize_url"])["state"])
    assert connect.completed() == 1


def test_a_callback_without_a_started_flow_does_nothing(flow):
    connect, store, exchange, _opened = flow

    message = connect.finish("codigo", "estado-inventado")

    assert not message.startswith("Listo")
    assert exchange.bodies == [] and store.list() == []


def test_a_state_is_good_for_one_callback_only(flow):
    connect, store, exchange, _opened = flow
    state = _query(connect.start()["authorize_url"])["state"]
    connect.finish("codigo", state)

    again = connect.finish("codigo", state)

    assert not again.startswith("Listo")
    assert len(exchange.bodies) == 1 and len(store.list()) == 1


def test_a_flow_older_than_ten_minutes_is_refused(tmp_path):
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    exchange = Exchange()
    clock = [0.0]
    connect = OpenRouterConnect(
        store,
        ProviderGateway(store, transport=_models_transport()),
        redirect_uri=CALLBACK,
        post=exchange.post,
        open_browser=lambda _url: True,
        now=lambda: clock[0],
    )
    state = _query(connect.start()["authorize_url"])["state"]
    clock[0] = 601.0

    assert not connect.finish("codigo", state).startswith("Listo")
    assert exchange.bodies == []


def test_when_openrouter_refuses_the_code_no_connection_is_created(tmp_path):
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    exchange = Exchange(status=403)
    connect = OpenRouterConnect(
        store,
        ProviderGateway(store, transport=_models_transport()),
        redirect_uri=CALLBACK,
        post=exchange.post,
        open_browser=lambda _url: True,
    )

    message = connect.finish("codigo", _query(connect.start()["authorize_url"])["state"])

    assert not message.startswith("Listo") and store.list() == []


def test_denying_in_openrouter_comes_back_without_a_code(flow):
    connect, store, exchange, _opened = flow
    state = _query(connect.start()["authorize_url"])["state"]

    message = connect.finish(None, state)

    assert not message.startswith("Listo")
    assert exchange.bodies == [] and store.list() == []


def test_if_the_browser_does_not_open_the_address_is_still_returned(tmp_path):
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")

    def broken(_url: str) -> bool:
        raise OSError("sin navegador")

    connect = OpenRouterConnect(
        store, ProviderGateway(store, transport=_models_transport()), redirect_uri=CALLBACK, open_browser=broken
    )

    started = connect.start()

    assert started["opened"] is False and started["authorize_url"].startswith("https://openrouter.ai/auth?")


def test_the_host_serves_both_routes_and_never_opens_a_real_browser(tmp_path, monkeypatch):
    import webbrowser

    from fastapi.testclient import TestClient

    from daimon_host.backends import StubBackend
    from daimon_host.server import create_app

    opened: list[str] = []
    monkeypatch.setattr(webbrowser, "open", lambda url: opened.append(url) or True)
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    client = TestClient(
        create_app(local_backend=StubBackend(), cloud_backend=None, config_path=tmp_path / "host.json"),
        base_url="http://127.0.0.1:8082",
        client=("127.0.0.1", 50000),
    )

    started = client.post("/v1/provider-connections/openrouter/connect")

    assert started.status_code == 200, started.text
    assert opened == [started.json()["authorize_url"]]
    callback = urlsplit(_query(opened[0])["callback_url"])
    # OpenRouter documenta la vuelta a `localhost`, no a 127.0.0.1.
    assert (callback.scheme, callback.hostname) == ("http", "localhost")
    assert callback.path == "/v1/provider-connections/openrouter/callback"
    back = client.get("/v1/provider-connections/openrouter/callback", params={"code": "x", "state": "inventado"})
    assert back.status_code == 400 and "Empezala de nuevo" in back.text
    assert back.headers["content-type"].startswith("text/html")
    assert started.json()["completed"] == 0
    assert client.get("/v1/provider-connections/openrouter/connect").json() == {"completed": 0}
