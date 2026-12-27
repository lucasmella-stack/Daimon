"""Las variantes de razonamiento: de dónde salen y qué viaja en el pedido."""

from __future__ import annotations

import json

from fastapi.testclient import TestClient

from daimon_host import reasoning_variants as rv
from daimon_host.backends import StubBackend
from daimon_host.backends.cloud import OpenAICompatBackend
from daimon_host.server import create_app


def _with_catalog(monkeypatch, catalog: dict) -> None:
    monkeypatch.setattr(rv, "_catalog", catalog)


def test_models_dev_effort_values_become_ordered_variants(monkeypatch) -> None:
    _with_catalog(
        monkeypatch,
        {
            "deepseek": {
                "models": {
                    "deepseek-v4-pro": {
                        "reasoning": True,
                        "reasoning_options": [{"type": "toggle"}, {"type": "effort", "values": ["max", "low", "high"]}],
                    }
                }
            }
        },
    )
    spec = rv.reasoning_spec("deepseek", "deepseek-v4-pro")
    assert spec.source == "models.dev"
    assert spec.variants == ["low", "high", "max"]


def test_a_model_that_does_not_reason_has_no_variants(monkeypatch) -> None:
    _with_catalog(monkeypatch, {"openai": {"models": {"gpt-4o": {"reasoning": False}}}})
    assert rv.reasoning_spec("openai", "gpt-4o").variants == []
    assert rv.reasoning_spec(None, "qwen3-vl-30b").variants == []


def test_without_catalog_the_table_answers(monkeypatch) -> None:
    _with_catalog(monkeypatch, {})
    assert rv.reasoning_spec("deepseek", "deepseek-v4-pro").variants == ["low", "high", "max"]
    assert rv.reasoning_spec("zhipu", "glm-4.7").variants == ["none", "high"]


def test_params_per_provider_and_an_unknown_variant_sends_nothing(monkeypatch) -> None:
    _with_catalog(monkeypatch, {})
    assert rv.variant_params("deepseek", "deepseek-v4-pro", "max") == {"reasoning_effort": "max"}
    assert rv.variant_params("zhipu", "glm-4.7", "high") == {"thinking": {"type": "enabled"}}
    assert rv.variant_params("dashscope", "qwen-plus", "none") == {"enable_thinking": False}
    assert rv.variant_params("deepseek", "deepseek-v4-pro", "xhigh") == {}
    assert rv.variant_params("deepseek", "deepseek-v4-pro", None) == {}


def test_refresh_saves_the_catalog_and_survives_no_network(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(rv, "_catalog", None)
    assert rv.refresh_models_dev(lambda url: {"x": {"models": {}}}, force=True) is True
    assert json.loads(rv._cache_path().read_text()) == {"x": {"models": {}}}

    def offline(url: str):
        raise OSError("sin red")

    assert rv.refresh_models_dev(offline, force=True) is False


def test_a_cache_that_is_json_but_not_an_object_does_not_break_the_chat(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("DAIMON_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(rv, "_catalog", None)
    rv._cache_path().write_text("[1, 2]")
    assert rv.reasoning_spec("deepseek", "deepseek-v4-pro").values == ("low", "high", "max")


def _cloud(capture: list[dict]) -> OpenAICompatBackend:
    def post(url, headers, payload):
        capture.append(payload)
        return {"model": payload["model"], "choices": [{"message": {"content": "listo"}}], "usage": {}}

    return OpenAICompatBackend("https://api.deepseek.test/v1", "deepseek-v4-pro", provider_id="deepseek", post_fn=post)


def test_endpoint_lists_the_variants_of_the_cloud_model(monkeypatch, tmp_path) -> None:
    _with_catalog(monkeypatch, {})
    client = TestClient(
        create_app(local_backend=StubBackend(), cloud_backend=_cloud([]), config_path=tmp_path / "h.json")
    )
    body = client.get("/v1/reasoning/variants", params={"model": "deepseek-v4-pro"}).json()
    assert body["provider"] == "deepseek"
    assert body["variants"] == ["low", "high", "max"]
    local = client.get("/v1/reasoning/variants", params={"model": "qwen3-vl-30b"}).json()
    assert local["variants"] == []


def test_the_chosen_variant_reaches_the_cloud_request(monkeypatch, tmp_path) -> None:
    _with_catalog(monkeypatch, {})
    sent: list[dict] = []
    client = TestClient(
        create_app(local_backend=StubBackend(), cloud_backend=_cloud(sent), config_path=tmp_path / "h.json")
    )
    ok = client.post(
        "/v1/chat/completions",
        json={
            "routing_mode": "cloud",
            "reasoning_variant": "max",
            "messages": [{"role": "user", "content": "pensalo bien"}],
        },
    )
    assert ok.status_code == 200
    assert sent[-1]["reasoning_effort"] == "max"

    client.post(
        "/v1/chat/completions",
        json={
            "routing_mode": "cloud",
            "reasoning_variant": "turbo",
            "messages": [{"role": "user", "content": "hola"}],
        },
    )
    assert "reasoning_effort" not in sent[-1]


def test_a_toggle_whose_parameter_is_unknown_offers_no_variants(monkeypatch) -> None:
    """MiMo dice "razona sí/no" pero no se sabe con qué parámetro: no se inventa."""
    _with_catalog(
        monkeypatch,
        {
            "xiaomi": {
                "models": {
                    "mimo-v2.5-pro": {
                        "reasoning": True,
                        "reasoning_options": [{"type": "toggle"}],
                    }
                }
            }
        },
    )
    assert rv.reasoning_spec("xiaomi", "mimo-v2.5-pro").variants == []
    assert rv.variant_params("xiaomi", "mimo-v2.5-pro", "high") == {}


def test_the_effort_picked_in_the_editor_reaches_the_agent_endpoint(monkeypatch) -> None:
    """30/11: el selector de esfuerzo del Editor guardaba la elección y la corrida no la llevaba."""
    from types import SimpleNamespace

    from daimon_host.agent_runtime.model_agents import _with_reasoning_variant
    from daimon_host.agents.endpoints import AgentEndpoint

    _with_catalog(monkeypatch, {})
    connections = SimpleNamespace(
        active_cloud_config=lambda: SimpleNamespace(provider="deepseek"),
        get=lambda connection_id: SimpleNamespace(provider="zhipu") if connection_id == "pc_1" else None,
    )
    deepseek = AgentEndpoint(base_url="https://x", model="deepseek-v4-pro", extra_body={"top_p": 1})

    chosen = _with_reasoning_variant(deepseek, "cloud", "max", connections)
    assert chosen.extra_body == {"top_p": 1, "reasoning_effort": "max"} and deepseek.extra_body == {"top_p": 1}
    glm = AgentEndpoint(base_url="https://x", model="glm-4.7")
    assert _with_reasoning_variant(glm, "connection:pc_1/glm-4.7", "high", connections).extra_body == {
        "thinking": {"type": "enabled"}
    }
    # Sin elegir, con una variante que el modelo no tiene, o en local: el pedido sale como siempre.
    assert _with_reasoning_variant(deepseek, "cloud", "", connections) is deepseek
    assert _with_reasoning_variant(deepseek, "cloud", "xhigh", connections) is deepseek
    assert _with_reasoning_variant(deepseek, "local", "max", connections) is deepseek
    assert _with_reasoning_variant(deepseek, "connection:otra", "max", connections) is deepseek


def test_a_run_resolves_its_cloud_model_with_the_effort_of_its_policy(monkeypatch) -> None:
    from types import SimpleNamespace

    from daimon_host.agent_runtime.model_agents import _resolve_native_endpoint

    _with_catalog(monkeypatch, {})
    cloud = SimpleNamespace(
        provider="deepseek",
        base_url="https://x",
        model="deepseek-v4-pro",
        api_key="k",
        max_tokens_param="max_tokens",
        extra_body=None,
    )
    connections = SimpleNamespace(active_cloud_config=lambda: cloud)

    with_effort = _resolve_native_endpoint({"model_ref": "cloud", "reasoning_variant": "high"}, connections)
    assert with_effort.extra_body == {"reasoning_effort": "high"}
    assert _resolve_native_endpoint({"model_ref": "cloud"}, connections).extra_body is None
