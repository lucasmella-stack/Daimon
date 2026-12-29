"""El camino de quien instala Daimon, conecta una nube y empieza a hablar.

28/12/2026, ensayo del instalador en una máquina vacía: con «Nube» elegida en la bienvenida y la clave
puesta, la Charla seguía con un modelo local que no estaba, y contestaba que conectara uno de la nube.
"""

from __future__ import annotations

import json

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import usar_modelo
from daimon_host.backends import OpenAICompatBackend, StubBackend
from daimon_host.backends.base import BackendResult
from daimon_host.openrouter_connect import OpenRouterConnect
from daimon_host.provider_connections import ProviderConnectionStore
from daimon_host.routes import provider_connections_routes as routes
from daimon_host.server import create_app


@pytest.fixture
def host(tmp_path, monkeypatch):
    """Un host como el instalado; `host()` otra vez es volver a abrir la app."""
    monkeypatch.setattr(usar_modelo, "has_local_model", lambda: False)

    def start() -> TestClient:
        nobody = OpenAICompatBackend(base_url="http://127.0.0.1:59231/v1", model="prueba")
        return TestClient(create_app(local_backend=nobody, config_path=tmp_path / "host.json"))

    return start


def connect(client: TestClient) -> None:
    created = client.post(
        "/v1/provider-connections",
        json={"provider": "custom", "base_url": "http://127.0.0.1:9/v1", "default_model": "m", "api_key": "k"},
    ).json()
    assert client.post(f"/v1/provider-connections/{created['id']}/activate").status_code == 200


def mode(client: TestClient) -> str:
    return client.get("/v1/policy").json()["mode"]


def test_sin_modelo_en_la_pc_la_nube_que_conecta_es_la_que_contesta(host):
    client = host()
    assert mode(client) == "local_only"

    connect(client)

    assert mode(client) == "cloud_always"
    assert client.get("/v1/bots/settings").json()["model"] == "cloud"
    assert mode(host()) == "cloud_always"


def test_quien_ya_la_habia_conectado_y_no_eligio_nada_se_destraba_al_actualizar(host, tmp_path):
    # Como la dejaba la beta.4: la conexión activa y ninguna política guardada.
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    store.activate(store.create(provider="deepseek", label=None, base_url=None, default_model=None, api_key="k")["id"])

    assert mode(host()) == "cloud_always"


def test_con_un_modelo_en_la_pc_conectar_una_nube_no_cambia_nada(host, monkeypatch):
    monkeypatch.setattr(usar_modelo, "has_local_model", lambda: True)
    client = host()
    connect(client)
    assert mode(client) == "local_only"


def test_quien_eligio_su_pc_no_manda_nada_afuera_aunque_todavia_la_este_bajando(host):
    client = host()
    client.put("/v1/policy", json={"mode": "local_only"})
    connect(client)
    assert mode(client) == "local_only"
    assert mode(host()) == "local_only"


@pytest.mark.parametrize("other_active", [False, True], ids=["la única", "con otra en uso"])
def test_openrouter_con_la_cuenta_queda_en_uso_si_no_hay_otra(tmp_path, monkeypatch, other_active):
    """Sin nada en uso, «sus modelos ya salen en los selectores» no era cierto: no salía ninguno."""
    monkeypatch.setattr(OpenRouterConnect, "_exchange", lambda self, _code, _verifier: "clave-de-mentira")
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    if other_active:
        store.activate(
            store.create(provider="deepseek", label=None, base_url=None, default_model=None, api_key="k")["id"]
        )
    used: list[str] = []
    app = FastAPI()
    app.include_router(
        routes.build_provider_connections_router(
            config_path=tmp_path / "host.json",
            legacy_config=routes.HostConfig(),
            transport=httpx.MockTransport(lambda _request: httpx.Response(200, json={"data": []})),
            on_activate=lambda cloud: used.append(cloud.provider),
            store=store,
            openrouter_redirect_uri="http://localhost/vuelta",
            open_browser=lambda _url: True,
        )
    )
    client = TestClient(app)
    used.clear()
    address = client.post("/v1/provider-connections/openrouter/connect").json()["authorize_url"]
    state = httpx.URL(address).params["state"]

    done = client.get("/v1/provider-connections/openrouter/callback", params={"code": "x", "state": state})

    assert done.status_code == 200
    assert store.active_cloud_config().provider == ("deepseek" if other_active else "openrouter")
    assert used == ([] if other_active else ["openrouter"])


@pytest.mark.parametrize(
    ("chosen", "connected", "expected"),
    [
        ("local_only", True, "elegila en el desplegable de modelos"),
        ("local_only", False, "En Cerebro → Modelos podés conectar uno de la nube"),
        ("cloud_always", False, "En Cerebro → Modelos podés conectar uno de la nube"),
    ],
    ids=["eligió la PC y tiene una nube", "sin nada", "eligió la nube y no la conectó"],
)
@pytest.mark.parametrize("asked", [{}, {"routing_mode": "cloud"}], ids=["lo de siempre", "pide la nube"])
def test_sin_nadie_que_conteste_dice_como_seguir(host, chosen, connected, expected, asked):
    if connected and asked:
        pytest.skip("pide la nube y la tiene: contesta ella")
    client = host()
    client.put("/v1/policy", json={"mode": chosen})
    if connected:
        connect(client)
    reply = client.post("/v1/chat/completions", json={"messages": [{"role": "user", "content": "hola"}], **asked})
    said = reply.json()["choices"][0]["message"]["content"]
    assert said.startswith("No hay ningún modelo encendido en esta computadora"), said
    assert expected in said, json.dumps(said, ensure_ascii=False)


@pytest.mark.parametrize("asked", [{}, {"routing_mode": "cloud"}], ids=["lo de siempre", "con la nube elegida"])
def test_una_foto_sin_quien_la_vea_manda_a_elegirlo(host, asked):
    """La imagen no sale a la nube del chat si nadie eligió con qué ver: decía «conectá una nube», ya conectada."""
    client = host()
    connect(client)
    photo = [
        {"type": "text", "text": "¿qué ves?"},
        {"type": "image_url", "image_url": {"url": "data:image/png;base64,iVBORw0KGgo="}},
    ]
    reply = client.post("/v1/chat/completions", json={"messages": [{"role": "user", "content": photo}], **asked})
    said = reply.json()["choices"][0]["message"]["content"]
    assert said.startswith("No hay ningún modelo encendido en esta computadora"), said
    assert "Cerebro → Modelos → Visión" in said
    assert "conectar" not in said


class _LocalEnVivo(StubBackend):
    """El modelo de la PC: escribe de a pedazos."""

    def generate_stream(self, _messages, _model=None, **_options):
        yield from ("Hola, ", "acá ", "estoy.")
        return BackendResult(content="Hola, acá estoy.", confidence=0.9, unsure=False, model_id="el-de-la-pc")


def test_con_nube_elegida_y_ninguna_conectada_contesta_el_de_la_pc_en_vivo_y_sin_avisos(tmp_path):
    """La bienvenida viene en «Nube»: quien después baja el modelo local en vez de conectar una leía «la
    escalada a la nube falló» en cada respuesta, y no la veía escribirse."""
    client = TestClient(create_app(local_backend=_LocalEnVivo(), config_path=tmp_path / "host.json"))
    client.put("/v1/policy", json={"mode": "cloud_always"})
    ask = {"messages": [{"role": "user", "content": "buenas"}]}

    whole = client.post("/v1/chat/completions", json=ask).json()
    assert whole["choices"][0]["finish_reason"] == "stop"
    assert whole["daimon"]["cloud_error"] is None

    pieces = [
        json.loads(line[6:])["choices"][0]["delta"].get("content")
        for line in client.post("/v1/chat/completions", json={**ask, "stream": True}).text.splitlines()
        if line.startswith("data: {") and json.loads(line[6:]).get("choices")
    ]
    assert [piece for piece in pieces if piece] == ["Hola, ", "acá ", "estoy."]

    # Pedir la nube a propósito sin tener una sí se dice.
    asked = client.post("/v1/chat/completions", json={**ask, "routing_mode": "cloud"}).json()
    assert asked["daimon"]["cloud_error"]
