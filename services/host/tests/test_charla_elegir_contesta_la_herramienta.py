"""16/12: al elegir modelos desde la Charla contesta la herramienta, no el modelo.

Probado en la app con Daimon-O: a «sacá muse ember y grok 4.5 del selector de aimlapi» la
herramienta los sacó, pero el modelo contestó «Ya están agregados al selector» (y antes arrancó
con «Como Gemma 4»). Como la calculadora y el reloj, la frase la escribe el host.
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.provider_connections import ProviderConnectionStore
from daimon_host.routes.chat_turn import _solved_by_a_tool
from daimon_host.server import create_app
from daimon_host.tools import ToolRegistry
from daimon_host.tools.choose_models import build_choose_models_tool


class SeConfunde:
    name = "se-confunde"
    model_id = "daimon-o"

    def __init__(self) -> None:
        self.calls = 0

    def generate(self, _messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.calls += 1
        return BackendResult(content="Ya están agregados al selector.", model_id=self.model_id, confidence=0.9)


def test_contesta_la_frase_de_la_herramienta_y_el_modelo_no_se_llama(tmp_path) -> None:
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    created = store.create(
        provider="aimlapi",
        label="aimlapi",
        base_url="https://api.aimlapi.com/v1",
        default_model="openai/gpt-6.3-astra",
        api_key="k" * 20,
    )
    store.update_catalog(created["id"], ["meta/muse-ember", "openai/gpt-6.3-astra"])
    store.set_chosen(created["id"], ["meta/muse-ember"])
    registry = ToolRegistry()
    registry.register(build_choose_models_tool(store))
    local = SeConfunde()
    app = create_app(local_backend=local, cloud_backend=None, tool_registry=registry)

    response = TestClient(app).post(
        "/v1/chat/completions",
        json={
            "model": "local",
            "routing_mode": "local",
            "messages": [{"role": "user", "content": "sacá muse ember del selector de aimlapi"}],
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["choices"][0]["message"]["content"] == "Saqué del selector de «aimlapi»: meta/muse-ember."
    assert local.calls == 0


def test_tambien_cuando_no_pudo_dice_el_motivo_tal_cual() -> None:
    call = {"tool": "elegir_modelos", "ok": True, "result": {"ok": False, "said": "no tengo una conexión «groq»"}}
    assert _solved_by_a_tool([call]) == "no tengo una conexión «groq»"
