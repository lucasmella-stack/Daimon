"""Resolución de `model_ref`.

Regla dura: una referencia que no se entiende es un ERROR. Caer a local en
silencio haría que una conexión mal escrita "funcione" con otro modelo, y el
usuario vería una respuesta plausible del modelo equivocado.
"""

from __future__ import annotations

import pytest

from daimon_host.agents.endpoints import resolve_agent_endpoint
from daimon_host.provider_connections import ProviderConnectionStore


@pytest.fixture
def store(tmp_path) -> ProviderConnectionStore:
    return ProviderConnectionStore(
        metadata_path=tmp_path / "connections.json",
        secrets_path=tmp_path / "secrets.json",
    )


def test_local_uses_the_llama_server_defaults():
    endpoint = resolve_agent_endpoint("local", environ={})

    assert endpoint.base_url == "http://127.0.0.1:8000/v1"
    assert endpoint.model == "gemma4-e4b"
    assert endpoint.api_key is None


def test_local_honours_the_environment():
    endpoint = resolve_agent_endpoint(
        "",
        environ={"DAIMON_LLM_BASE_URL": "http://mipc:9000/v1", "DAIMON_LLM_MODEL": "otro"},
    )

    assert endpoint.base_url == "http://mipc:9000/v1"
    assert endpoint.model == "otro"


def test_a_connection_ref_carries_its_key_and_token_param(store: ProviderConnectionStore):
    created = store.create(provider="zhipu", label="z", base_url=None, default_model=None, api_key="secreta")

    endpoint = resolve_agent_endpoint(f"connection:{created['id']}", connections=store, environ={})

    assert endpoint.base_url == "https://api.z.ai/api/paas/v4"
    assert endpoint.model == "glm-5.2"
    assert endpoint.api_key == "secreta"
    assert endpoint.extra_body == {"thinking": {"type": "disabled"}}


def test_a_connection_ref_can_override_the_model(store: ProviderConnectionStore):
    created = store.create(provider="openai", label="o", base_url=None, default_model=None, api_key="k")

    endpoint = resolve_agent_endpoint(f"connection:{created['id']}/gpt-4o", connections=store, environ={})

    assert endpoint.model == "gpt-4o"
    assert endpoint.max_tokens_param == "max_completion_tokens"


def test_cloud_uses_the_active_connection(store: ProviderConnectionStore):
    created = store.create(provider="deepseek", label="d", base_url=None, default_model=None, api_key="k")
    store.activate(created["id"])

    endpoint = resolve_agent_endpoint("cloud", connections=store, environ={})

    assert endpoint.model == "deepseek-v4-pro"
    assert endpoint.api_key == "k"


def test_cloud_without_an_active_connection_is_an_error(store: ProviderConnectionStore):
    with pytest.raises(ValueError, match="no hay una conexión"):
        resolve_agent_endpoint("cloud", connections=store, environ={})


def test_an_unknown_connection_is_an_error(store: ProviderConnectionStore):
    with pytest.raises(ValueError, match="pc_noexiste"):
        resolve_agent_endpoint("connection:pc_noexiste", connections=store, environ={})


def test_a_connection_without_a_key_is_an_error(store: ProviderConnectionStore):
    created = store.create(provider="openai", label="o", base_url=None, default_model=None, api_key=None)

    with pytest.raises(ValueError, match="sin API key"):
        resolve_agent_endpoint(f"connection:{created['id']}", connections=store, environ={})


def test_a_connection_ref_keeps_a_model_id_that_has_slashes(store: ProviderConnectionStore):
    """Partir por la PRIMERA barra no es un descuido: los ids de OpenRouter son
    `<vendor>/<modelo>` — su propio modelo por defecto lo es —, así que todo lo
    que sigue a la primera barra es el modelo."""
    created = store.create(provider="openrouter", label="or", base_url=None, default_model=None, api_key="k")

    endpoint = resolve_agent_endpoint(
        f"connection:{created['id']}/meta-llama/llama-3.3-70b-instruct",
        connections=store,
        environ={},
    )

    assert endpoint.model == "meta-llama/llama-3.3-70b-instruct"


def test_a_trailing_slash_is_an_error_not_the_default_model(store: ProviderConnectionStore):
    """`connection:<id>/` caía al modelo por defecto de la conexión en silencio:
    el usuario pedía un modelo y le contestaba otro, plausiblemente."""
    created = store.create(provider="openai", label="o", base_url=None, default_model=None, api_key="k")

    with pytest.raises(ValueError, match="sin modelo"):
        resolve_agent_endpoint(f"connection:{created['id']}/", connections=store, environ={})


@pytest.mark.parametrize(
    "ref",
    ["openai/gpt-4o", "glm-5.2", "connection:", "conexion:abc", "connection:abc/", "connection:/"],
)
def test_a_reference_that_is_not_understood_never_falls_back_to_local(ref: str):
    with pytest.raises(ValueError):
        resolve_agent_endpoint(ref, connections=None, environ={})


def test_the_endpoint_repr_never_prints_the_api_key(store: ProviderConnectionStore):
    """Un `logger.exception` que arrastre el endpoint no puede dejar la key
    escrita en el archivo de log."""
    created = store.create(provider="openai", label="o", base_url=None, default_model=None, api_key="sk-SUPERSECRETA")

    endpoint = resolve_agent_endpoint(f"connection:{created['id']}", connections=store, environ={})

    assert "sk-SUPERSECRETA" not in repr(endpoint)
    assert endpoint.auth_headers() == {"Authorization": "Bearer sk-SUPERSECRETA"}


def test_extra_body_never_carries_a_reserved_payload_key(store: ProviderConnectionStore):
    """Blindaje del hallazgo de la Task 2: `_post` hace
    `payload.update(endpoint.extra_body)` sobre el payload entero. Si un
    `extra_body` trajera una clave reservada (p. ej. "messages" o "tools")
    pisaría en silencio la conversación real o la lista de tools. El
    resolutor debe rechazar esa conexión en vez de producir un endpoint
    peligroso.
    """
    created = store.create(
        provider="openai",
        label="o",
        base_url=None,
        default_model=None,
        api_key="k",
        extra_body={"messages": "algo"},
    )

    with pytest.raises(ValueError, match="extra_body"):
        resolve_agent_endpoint(f"connection:{created['id']}", connections=store, environ={})


def test_local_knows_its_window_when_the_environment_says_it():
    assert resolve_agent_endpoint("local", environ={"DAIMON_CTX": "16384"}).context_tokens == 16384
    assert resolve_agent_endpoint("local", environ={}).context_tokens is None
    assert resolve_agent_endpoint("local", environ={"DAIMON_CTX": "mucho"}).context_tokens is None


# --- El agente local piensa sólo si el servidor se lanzó para eso (DAIMON_LLM_THINKING=agente) ---
#
# 9/11: Gemma pensando resuelve más (0,600 → 0,748 en las 39 apartadas). El servidor arranca callado
# y el agente lo pide por pedido. Pedirlo a un servidor lanzado con `--reasoning-budget 0` filtra el
# pensamiento al texto, sin marca: por eso sólo se pide con el modo exacto y a llama-server.

PENSAR = {"chat_template_kwargs": {"enable_thinking": True}}


def test_local_asks_to_think_when_the_server_was_launched_for_it():
    endpoint = resolve_agent_endpoint("local", environ={"DAIMON_LLM_THINKING": "agente"}, think=True)

    assert endpoint.extra_body == PENSAR


def test_local_does_not_ask_to_think_unless_the_caller_wants_it():
    assert resolve_agent_endpoint("local", environ={"DAIMON_LLM_THINKING": "agente"}).extra_body is None


@pytest.mark.parametrize("modo", [None, "", "0", "1", "si", "AGENTE", " agente", "agente "])
def test_local_does_not_ask_to_think_in_any_other_mode(modo):
    env = {} if modo is None else {"DAIMON_LLM_THINKING": modo}

    assert resolve_agent_endpoint("local", environ=env, think=True).extra_body is None


def test_ollama_is_never_asked_with_the_llama_server_switch():
    env = {"DAIMON_LLM_THINKING": "agente", "DAIMON_LLM_PROVIDER": "ollama"}

    assert resolve_agent_endpoint("local", environ=env, think=True).extra_body is None


def test_the_cloud_is_never_asked_to_think_with_the_local_switch(store):
    created = store.create(provider="zhipu", label="z", base_url=None, default_model=None, api_key="k")
    env = {"DAIMON_LLM_THINKING": "agente"}

    endpoint = resolve_agent_endpoint(f"connection:{created['id']}", connections=store, environ=env, think=True)

    assert endpoint.extra_body == {"thinking": {"type": "disabled"}}


def _local_falso(monkeypatch, provider: str, extra_body: dict | None):
    from daimon_host.agents import endpoints
    from daimon_host.local_model import LocalEndpoint

    local = LocalEndpoint(
        base_url="http://127.0.0.1:8000/v1",
        model="gemma4-e4b",
        model_id="gemma4-e4b",
        provider=provider,
        context_tokens=16384,
        extra_body=extra_body,
    )
    monkeypatch.setattr(endpoints, "local_endpoint", lambda: local)
    return local


def test_the_running_local_model_is_asked_to_think(monkeypatch):
    _local_falso(monkeypatch, "llama-server", None)
    monkeypatch.setenv("DAIMON_LLM_THINKING", "agente")

    assert resolve_agent_endpoint("local", think=True).extra_body == PENSAR
    assert resolve_agent_endpoint("local").extra_body is None


def test_the_running_local_model_stays_quiet_without_the_mode(monkeypatch):
    _local_falso(monkeypatch, "llama-server", None)
    monkeypatch.delenv("DAIMON_LLM_THINKING", raising=False)

    assert resolve_agent_endpoint("local", think=True).extra_body is None


def test_a_running_ollama_keeps_its_own_body(monkeypatch):
    _local_falso(monkeypatch, "ollama", {"reasoning_effort": "none"})
    monkeypatch.setenv("DAIMON_LLM_THINKING", "agente")

    assert resolve_agent_endpoint("local", think=True).extra_body == {"reasoning_effort": "none"}


@pytest.mark.parametrize("provider", ["spore", "stub", "cloud"])
def test_only_llama_server_is_asked_to_think(monkeypatch, provider):
    _local_falso(monkeypatch, provider, None)
    monkeypatch.setenv("DAIMON_LLM_THINKING", "agente")

    assert resolve_agent_endpoint("local", think=True).extra_body is None


def test_asking_to_think_keeps_what_the_local_model_already_sends(monkeypatch):
    local = _local_falso(monkeypatch, "llama-server", {"cache_prompt": True})
    monkeypatch.setenv("DAIMON_LLM_THINKING", "agente")

    endpoint = resolve_agent_endpoint("local", think=True)

    assert endpoint.extra_body == {"cache_prompt": True, **PENSAR}
    assert local.extra_body == {"cache_prompt": True}  # no se toca el del modelo: lo comparte el chat


def test_asking_to_think_keeps_the_other_template_switches(monkeypatch):
    # El modelo local ya puede mandar otros interruptores de plantilla: sólo cambia el de pensar.
    ya = {"chat_template_kwargs": {"enable_thinking": False, "add_generation_prompt": True}}
    local = _local_falso(monkeypatch, "llama-server", ya)
    monkeypatch.setenv("DAIMON_LLM_THINKING", "agente")

    endpoint = resolve_agent_endpoint("local", think=True)

    assert endpoint.extra_body == {"chat_template_kwargs": {"enable_thinking": True, "add_generation_prompt": True}}
    assert local.extra_body == {"chat_template_kwargs": {"enable_thinking": False, "add_generation_prompt": True}}


# --- el que piensa conserva lo que pensó entre llamadas (A/B del 10/11: 0,764 contra 0,687) ---


def test_the_thinking_agent_keeps_its_reasoning_between_calls():
    endpoint = resolve_agent_endpoint("local", environ={"DAIMON_LLM_THINKING": "agente"}, think=True)

    assert endpoint.keep_reasoning is True


def test_the_running_thinking_agent_keeps_its_reasoning(monkeypatch):
    _local_falso(monkeypatch, "llama-server", None)
    monkeypatch.setenv("DAIMON_LLM_THINKING", "agente")

    assert resolve_agent_endpoint("local", think=True).keep_reasoning is True
    assert resolve_agent_endpoint("local").keep_reasoning is False


@pytest.mark.parametrize("modo", [None, "", "0", "1", "AGENTE", "agente "])
def test_reasoning_is_not_kept_when_the_model_is_not_asked_to_think(monkeypatch, modo):
    env = {} if modo is None else {"DAIMON_LLM_THINKING": modo}
    assert resolve_agent_endpoint("local", environ=env, think=True).keep_reasoning is False

    _local_falso(monkeypatch, "llama-server", None)
    monkeypatch.delenv("DAIMON_LLM_THINKING", raising=False)
    if modo is not None:
        monkeypatch.setenv("DAIMON_LLM_THINKING", modo)
    assert resolve_agent_endpoint("local", think=True).keep_reasoning is False


def test_reasoning_is_not_kept_unless_the_caller_wants_to_think():
    assert resolve_agent_endpoint("local", environ={"DAIMON_LLM_THINKING": "agente"}).keep_reasoning is False


@pytest.mark.parametrize("provider", ["ollama", "spore", "stub"])
def test_only_llama_server_keeps_its_reasoning(monkeypatch, provider):
    env = {"DAIMON_LLM_THINKING": "agente", "DAIMON_LLM_PROVIDER": provider}
    assert resolve_agent_endpoint("local", environ=env, think=True).keep_reasoning is False

    _local_falso(monkeypatch, provider, None)
    monkeypatch.setenv("DAIMON_LLM_THINKING", "agente")
    assert resolve_agent_endpoint("local", think=True).keep_reasoning is False


def test_the_cloud_never_gets_its_reasoning_back_because_of_the_local_switch(store):
    created = store.create(provider="zhipu", label="z", base_url=None, default_model=None, api_key="k")
    env = {"DAIMON_LLM_THINKING": "agente"}

    endpoint = resolve_agent_endpoint(f"connection:{created['id']}", connections=store, environ=env, think=True)

    assert endpoint.keep_reasoning is False


# Varias llamadas por respuesta (8/12): en ~30.000 turnos del banco Mellum pidió siempre de a una
# herramienta, y dos de cada tres turnos eran «una lectura sola después de otra lectura sola».
# llama-server sólo arma bien varias llamadas si el pedido trae `parallel_tool_calls`: sin él, la
# tercera de tres lecturas salió con los argumentos cortados (`{`).


def test_the_running_llama_server_may_answer_with_several_calls(monkeypatch):
    _local_falso(monkeypatch, "llama-server", None)

    assert resolve_agent_endpoint("local").parallel_tool_calls is True


def test_llama_server_from_the_environment_may_answer_with_several_calls():
    assert resolve_agent_endpoint("local", environ={}).parallel_tool_calls is True
    assert resolve_agent_endpoint("local", environ={"DAIMON_LLM_PROVIDER": "ollama"}).parallel_tool_calls is False


@pytest.mark.parametrize("provider", ["ollama", "spore", "stub"])
def test_only_llama_server_is_asked_for_several_calls(monkeypatch, provider):
    _local_falso(monkeypatch, provider, None)

    assert resolve_agent_endpoint("local").parallel_tool_calls is False


def test_the_cloud_is_not_asked_for_several_calls(store: ProviderConnectionStore):
    """Cada proveedor de nube trata ese campo a su manera, y DeepSeek ya agrupa solo (1,4 por respuesta)."""
    created = store.create(provider="zhipu", label="z", base_url=None, default_model=None, api_key="secreta")

    assert (
        resolve_agent_endpoint(f"connection:{created['id']}", connections=store, environ={}).parallel_tool_calls
        is False
    )


def test_a_free_model_of_openrouter_travels_with_its_free_relay(store):
    created = store.create(provider="openrouter", label="or", base_url=None, default_model=None, api_key="k")
    store.update_catalog(
        created["id"], ["b/gratis:free", "c/otro:free", "a/pago"], free=["b/gratis:free", "c/otro:free"]
    )

    free = resolve_agent_endpoint(f"connection:{created['id']}/b/gratis:free", connections=store, environ={})
    paid = resolve_agent_endpoint(f"connection:{created['id']}/a/pago", connections=store, environ={})

    assert free.extra_body == {"models": ["b/gratis:free", "c/otro:free"]}
    assert not (paid.extra_body or {}).get("models")
