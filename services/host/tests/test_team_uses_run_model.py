"""Todos los agentes de una corrida de código usan el modelo de la corrida.

Corrida real del 27/9: con Arquitecto → deepseek-v4-pro, el coordinador, el
investigador y el constructor seguían contestando con la nube (o el local) del
chat, porque `_run_model_agent` ignoraba `policy["model_ref"]`. Sólo los
agentes nativos lo respetaban.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from daimon_host.agent_runtime import AgentTaskExecutor
from daimon_host.app_state import AppState
from daimon_host.backends import BackendResult, ChatMessage, OpenAICompatBackend
from daimon_host.provider_connections import ProviderConnectionStore


class _ChatBackend:
    """La nube/local del chat: si contesta, la corrida ignoró su modelo."""

    name = "chat-cloud"
    model_id = "modelo-del-chat"

    def __init__(self) -> None:
        self.calls = 0

    def generate(self, messages: list[ChatMessage], max_tokens: int | None = None) -> BackendResult:
        self.calls += 1
        return BackendResult(content="contestó el chat", model_id=self.model_id)


def _connections(tmp_path: Path) -> tuple[ProviderConnectionStore, str]:
    connections = ProviderConnectionStore(metadata_path=tmp_path / "pc.json", secrets_path=tmp_path / "pc-secrets.json")
    created = connections.create(
        provider="deepseek",
        label="ds",
        base_url="https://api.deepseek.test/v1",
        default_model="deepseek-chat",
        api_key="clave-de-prueba",
    )
    return connections, str(created["id"])


def _context(agent_id: str, model_ref: str) -> dict[str, Any]:
    return {
        "task": {
            "id": "t1",
            "title": "Cerrar",
            "instructions": "Integrá los resultados",
            "agent_id": agent_id,
        },
        "run": {
            "id": "r1",
            "objective": "Arreglar add",
            "policy": {"team_preset": "coding", "model_ref": model_ref, "max_tokens": 2048},
        },
        "session": {"metadata": {}},
        "dependencies": [],
        "is_terminal_node": False,
    }


def _executor(chat: _ChatBackend, connections: ProviderConnectionStore) -> AgentTaskExecutor:
    state = SimpleNamespace(local=chat, cloud_backend=chat, provider_connections=connections, vision_captioner=None)
    return AgentTaskExecutor(cast(AppState, state), recall=lambda _query: [])


@pytest.mark.parametrize("agent_id", ["coordinator", "researcher", "builder"])
def test_every_model_agent_answers_with_the_runs_model(monkeypatch, tmp_path, agent_id):
    connections, connection_id = _connections(tmp_path)
    sent: list[dict[str, Any]] = []

    def fake_post(self: OpenAICompatBackend, payload: dict) -> dict:
        sent.append({"url": self._url(), "headers": self._headers(), "payload": payload})
        return {
            "model": "deepseek-v4-pro",
            "choices": [{"message": {"content": "cierre verificado"}}],
            "usage": {"prompt_tokens": 12, "completion_tokens": 3},
        }

    monkeypatch.setattr(OpenAICompatBackend, "_http_post", fake_post)
    chat = _ChatBackend()
    ref = f"connection:{connection_id}/deepseek-v4-pro"

    result = asyncio.run(_executor(chat, connections).execute(_context(agent_id, ref)))

    assert chat.calls == 0
    assert len(sent) == 1
    assert sent[0]["url"] == "https://api.deepseek.test/v1/chat/completions"
    assert sent[0]["headers"]["Authorization"] == "Bearer clave-de-prueba"
    assert sent[0]["payload"]["model"] == "deepseek-v4-pro"
    assert sent[0]["payload"]["max_tokens"] == 2048
    assert result.output == "cierre verificado"
    assert result.model_id == "deepseek-v4-pro"
    assert result.metadata["provider"] == "native"
    assert result.metadata["model_ref"] == ref
    assert result.metadata["endpoint"] == "https://api.deepseek.test/v1"


def test_an_invalid_run_model_fails_instead_of_answering_with_the_chat(monkeypatch, tmp_path):
    connections, _connection_id = _connections(tmp_path)

    def no_http(self: OpenAICompatBackend, payload: dict) -> dict:
        raise AssertionError("no debería salir ningún pedido")

    monkeypatch.setattr(OpenAICompatBackend, "_http_post", no_http)
    chat = _ChatBackend()

    with pytest.raises(RuntimeError, match="no se pudo resolver el modelo de la ejecución"):
        asyncio.run(
            _executor(chat, connections).execute(_context("coordinator", "connection:pc_inexistente/deepseek-v4-pro"))
        )
    assert chat.calls == 0


def test_a_run_without_model_keeps_answering_with_the_chat_backend(tmp_path):
    connections, _connection_id = _connections(tmp_path)
    chat = _ChatBackend()
    context = _context("coordinator", "local")
    context["run"]["policy"].pop("model_ref")

    result = asyncio.run(_executor(chat, connections).execute(context))

    assert chat.calls == 1
    assert result.output == "contestó el chat"
    assert result.metadata["provider"] == "chat-cloud"
    assert "model_ref" not in result.metadata


@pytest.mark.parametrize(
    ("agent_id", "expected_model", "writes"),
    [
        ("arquitecto", "deepseek-v4-pro", False),
        ("arquitecto-revision", "deepseek-v4-pro", False),
        ("peon", "deepseek-flash", True),
    ],
)
def test_the_team_agents_each_use_their_own_model(tmp_path, monkeypatch, agent_id, expected_model, writes):
    """El Arquitecto (spec y revisión) usa el modelo de la corrida; el Peón, el suyo."""
    from daimon_host.agent_runtime import cli_agents, model_agents
    from daimon_host.agents.openai_agent import AgentOutcome

    connections, connection_id = _connections(tmp_path)
    seen: dict[str, Any] = {}

    async def fake_loop(**kwargs: Any) -> AgentOutcome:
        seen.update(kwargs)
        return AgentOutcome(
            output="ok", model_id=kwargs["endpoint"].model, prompt_tokens=1, completion_tokens=1, tool_calls=0
        )

    monkeypatch.setattr(model_agents, "_run_native_tool_loop", fake_loop)
    monkeypatch.setattr(cli_agents, "_workspace_for_context", lambda _context: tmp_path)
    context = _context(agent_id, f"connection:{connection_id}/deepseek-v4-pro")
    context["run"]["policy"]["peon_ref"] = f"connection:{connection_id}/deepseek-flash"
    executor = AgentTaskExecutor(
        cast(AppState, SimpleNamespace(local=None, cloud_backend=_ChatBackend(), provider_connections=connections))
    )

    result = asyncio.run(executor.execute(context))

    assert seen["endpoint"].model == expected_model
    assert seen["allow_writes"] is writes
    assert result.metadata["model_ref"].endswith(expected_model)


@pytest.mark.parametrize(
    ("agent_id", "expected"),
    [("arquitecto", "max"), ("arquitecto-revision", "max"), ("peon", "low")],
)
def test_cada_rol_del_equipo_razona_con_su_esfuerzo(tmp_path, monkeypatch, agent_id, expected):
    """El Peón no hereda el esfuerzo del Arquitecto: cada uno pide el suyo a su modelo."""
    from daimon_host.agent_runtime import cli_agents, model_agents
    from daimon_host.agents.openai_agent import AgentOutcome

    connections, connection_id = _connections(tmp_path)
    seen: dict[str, Any] = {}

    async def fake_loop(**kwargs: Any) -> AgentOutcome:
        seen.update(kwargs)
        return AgentOutcome(
            output="ok", model_id=kwargs["endpoint"].model, prompt_tokens=1, completion_tokens=1, tool_calls=0
        )

    monkeypatch.setattr(model_agents, "_run_native_tool_loop", fake_loop)
    monkeypatch.setattr(cli_agents, "_workspace_for_context", lambda _context: tmp_path)
    context = _context(agent_id, f"connection:{connection_id}/deepseek-v4-pro")
    # El mismo modelo en los dos puestos (el catálogo de las pruebas sólo le conoce variantes a
    # éste): lo que se mira es que cada uno pida SU esfuerzo.
    context["run"]["policy"].update(
        peon_ref=f"connection:{connection_id}/deepseek-v4-pro", reasoning_variant="max", peon_reasoning_variant="low"
    )
    executor = AgentTaskExecutor(
        cast(AppState, SimpleNamespace(local=None, cloud_backend=_ChatBackend(), provider_connections=connections))
    )
    asyncio.run(executor.execute(context))
    assert seen["endpoint"].extra_body["reasoning_effort"] == expected

    # Un Peón sin esfuerzo elegido va en Default aunque el Arquitecto tenga el suyo.
    if agent_id == "peon":
        context["run"]["policy"]["peon_reasoning_variant"] = None
        asyncio.run(executor.execute(context))
        assert "reasoning_effort" not in (seen["endpoint"].extra_body or {})


def test_a_peon_without_its_model_fails_instead_of_using_the_arquitecto(tmp_path, monkeypatch):
    from daimon_host.agent_runtime import cli_agents

    connections, connection_id = _connections(tmp_path)
    monkeypatch.setattr(cli_agents, "_workspace_for_context", lambda _context: tmp_path)
    executor = AgentTaskExecutor(
        cast(AppState, SimpleNamespace(local=None, cloud_backend=_ChatBackend(), provider_connections=connections))
    )

    with pytest.raises(RuntimeError, match="peon_ref"):
        asyncio.run(executor.execute(_context("peon", f"connection:{connection_id}/deepseek-v4-pro")))


# --- El agente que cierra la corrida informa su contexto (Resumen del editor, 24/10) ---


class _TokensBackend(_ChatBackend):
    def __init__(self, name: str, prompt_tokens: int) -> None:
        super().__init__()
        self.name = name
        self.prompt_tokens = prompt_tokens

    def generate(self, messages: list[ChatMessage], max_tokens: int | None = None) -> BackendResult:
        self.calls += 1
        return BackendResult(content="cierre", model_id=self.model_id, prompt_tokens=self.prompt_tokens)


def _executor_with(local: Any, cloud: Any, connections: ProviderConnectionStore) -> AgentTaskExecutor:
    state = SimpleNamespace(local=local, cloud_backend=cloud, provider_connections=connections, vision_captioner=None)
    return AgentTaskExecutor(cast(AppState, state), recall=lambda _query: [])


def test_a_model_agent_reports_its_context_with_the_runs_model(monkeypatch, tmp_path):
    connections, _ = _connections(tmp_path)
    monkeypatch.setenv("DAIMON_CTX", "16384")
    monkeypatch.setattr(
        OpenAICompatBackend,
        "_http_post",
        lambda self, payload: {
            "model": "gemma4-e4b",
            "choices": [{"message": {"content": "cierre"}}],
            "usage": {"prompt_tokens": 2100, "completion_tokens": 3},
        },
    )

    result = asyncio.run(_executor(_ChatBackend(), connections).execute(_context("coordinator", "local")))

    assert result.metadata["context_used"] == 2100
    assert result.metadata["context_window"] == 16384


def test_a_model_agent_on_the_chat_cloud_has_no_window(monkeypatch, tmp_path):
    connections, _ = _connections(tmp_path)
    monkeypatch.setenv("DAIMON_CTX", "16384")
    context = _context("coordinator", "local")
    context["run"]["policy"].pop("model_ref")

    result = asyncio.run(
        _executor_with(_TokensBackend("local", 50), _TokensBackend("chat-cloud", 900), connections).execute(context)
    )

    assert result.metadata["provider"] == "chat-cloud"
    assert result.metadata["context_used"] == 900
    assert result.metadata["context_window"] is None


def test_without_prompt_tokens_there_is_no_context(tmp_path):
    connections, _ = _connections(tmp_path)
    context = _context("coordinator", "local")
    context["run"]["policy"].pop("model_ref")

    result = asyncio.run(_executor_with(_ChatBackend(), _ChatBackend(), connections).execute(context))

    assert "context_used" not in result.metadata


# --- Pensar (DAIMON_LLM_THINKING=agente): sólo los agentes con herramientas, nunca los de un turno ---

PENSAR = {"chat_template_kwargs": {"enable_thinking": True}}


def _gemma_que_puede_pensar(monkeypatch) -> None:
    from daimon_host.agents import endpoints
    from daimon_host.local_model import LocalEndpoint

    local = LocalEndpoint(
        base_url="http://127.0.0.1:8000/v1",
        model="gemma4-e4b",
        model_id="gemma4-e4b",
        provider="llama-server",
        context_tokens=16384,
        extra_body=None,
    )
    monkeypatch.setattr(endpoints, "local_endpoint", lambda: local)
    monkeypatch.setenv("DAIMON_LLM_THINKING", "agente")


@pytest.mark.parametrize("agent_id", ["coordinator", "researcher", "builder"])
def test_the_one_turn_agents_never_ask_gemma_to_think(monkeypatch, tmp_path, agent_id):
    """Un solo turno con techo de tokens: el pensamiento se lo comería, y no está medido ahí."""
    _gemma_que_puede_pensar(monkeypatch)
    connections, _connection_id = _connections(tmp_path)
    sent: list[dict[str, Any]] = []

    def fake_post(self: OpenAICompatBackend, payload: dict) -> dict:
        sent.append(payload)
        return {"model": "gemma4-e4b", "choices": [{"message": {"content": "listo"}}], "usage": {}}

    monkeypatch.setattr(OpenAICompatBackend, "_http_post", fake_post)

    asyncio.run(_executor(_ChatBackend(), connections).execute(_context(agent_id, "local")))

    assert len(sent) == 1
    assert sent[0]["model"] == "gemma4-e4b"
    assert "chat_template_kwargs" not in sent[0]


@pytest.mark.parametrize("agent_id", ["arquitecto", "arquitecto-revision", "peon"])
def test_the_tool_agents_ask_gemma_to_think(tmp_path, monkeypatch, agent_id):
    from daimon_host.agent_runtime import cli_agents, model_agents
    from daimon_host.agents.openai_agent import AgentOutcome

    _gemma_que_puede_pensar(monkeypatch)
    connections, _connection_id = _connections(tmp_path)
    seen: dict[str, Any] = {}

    async def fake_loop(**kwargs: Any) -> AgentOutcome:
        seen.update(kwargs)
        return AgentOutcome(output="ok", model_id="gemma4-e4b", prompt_tokens=1, completion_tokens=1, tool_calls=0)

    monkeypatch.setattr(model_agents, "_run_native_tool_loop", fake_loop)
    monkeypatch.setattr(cli_agents, "_workspace_for_context", lambda _context: tmp_path)
    context = _context(agent_id, "local")
    context["run"]["policy"]["peon_ref"] = "local"
    executor = AgentTaskExecutor(
        cast(AppState, SimpleNamespace(local=None, cloud_backend=_ChatBackend(), provider_connections=connections))
    )

    asyncio.run(executor.execute(context))

    assert seen["endpoint"].extra_body == PENSAR


def test_the_native_resolver_passes_the_wish_to_think(monkeypatch):
    from daimon_host.agent_runtime import model_agents

    _gemma_que_puede_pensar(monkeypatch)

    assert model_agents._resolve_native_endpoint({"model_ref": "local"}, None, think=True).extra_body == PENSAR
    assert model_agents._resolve_native_endpoint({"model_ref": "local"}, None).extra_body is None
