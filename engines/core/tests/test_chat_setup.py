"""Tests del composition root del chat.

Cubre las dos cosas que antes no miraba nadie: que `--local` NO tenga una URL
clavada a localhost (el backend sale por Tailscale) y que las tools MCP salgan
con el header de auth de misMEM.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from daimon_core import chat_setup
from daimon_core.chat_setup import (
    attach_history_hooks,
    resolve_endpoint,
    setup_history,
    setup_tools,
)
from daimon_core.history_store import ChatHistoryStore
from daimon_core.hooks import HookBus


def test_resolve_endpoint_local_is_overridable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_LOCAL_LLM_URL", "http://daimon-box:8000/v1")
    monkeypatch.setenv("DAIMON_LLM_MODEL", "daimon-r")

    endpoint = resolve_endpoint(local=True)

    assert endpoint.base_url == "http://daimon-box:8000/v1"
    assert "localhost" not in endpoint.base_url
    assert endpoint.model == "daimon-r"


def test_resolve_endpoint_remote_uses_llm_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_LLM_URL", "http://tailnet-host:8080/v1")

    assert resolve_endpoint(local=False).base_url == "http://tailnet-host:8080/v1"


@pytest.mark.asyncio
async def test_setup_tools_disabled_returns_nothing() -> None:
    registry, tools, provider = await setup_tools(use_tools=False)

    assert registry is None
    assert tools == []
    assert provider is None


@pytest.mark.asyncio
async def test_setup_tools_passes_mismem_auth_to_mcp_hub(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setenv("DAIMON_TOOLS_CWD", str(tmp_path))
    monkeypatch.setenv("DAIMON_MEMORY_URL", "http://mem.example:3200")
    monkeypatch.setenv("DAIMON_MISMEM_AUTH", "Basic zzz")

    captured: dict[str, object] = {}

    class _SpyHub:
        def __init__(self, url: str, headers: dict[str, str] | None = None) -> None:
            captured["url"] = url
            captured["headers"] = headers

        async def discover(self) -> list[object]:
            return []

        async def call(self, name: str, args: dict[str, object]) -> str:
            return ""

    monkeypatch.setattr(chat_setup, "McpToolHub", _SpyHub)

    registry, tools, provider = await setup_tools(use_tools=True)

    assert captured["headers"] == {"Authorization": "Basic zzz"}
    assert registry is not None
    assert provider is not None
    # Las tools locales se siguen publicando aunque misMEM no devuelva nada.
    assert {t["function"]["name"] for t in tools} >= {"shell_exec", "file_read"}


def test_setup_history_disabled() -> None:
    assert setup_history(use_history=False) == (None, None)


def test_setup_history_degrades_when_store_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _boom() -> ChatHistoryStore:
        raise OSError("disco lleno")

    monkeypatch.setattr(chat_setup.ChatHistoryStore, "default", staticmethod(_boom))

    assert setup_history(use_history=True) == (None, None)


@pytest.mark.asyncio
async def test_attach_history_hooks_records_turn_and_closes_session(
    tmp_path: Path,
) -> None:
    store = ChatHistoryStore(tmp_path / "chats.db")
    session_id = store.start_session()
    hooks = HookBus()
    attach_history_hooks(hooks, store, session_id)

    await hooks.emit("turn_end", user_input="hola", reply="qué hacés")
    await hooks.emit("session_end", history_len=2)

    messages = store.get_messages(session_id)
    assert [m.content for m in messages] == ["hola", "qué hacés"]
    summary = store.get_session(session_id)
    assert summary is not None
    assert summary.ended_at is not None


@pytest.mark.asyncio
async def test_attach_history_hooks_ignores_incomplete_turns(tmp_path: Path) -> None:
    store = ChatHistoryStore(tmp_path / "chats.db")
    session_id = store.start_session()
    hooks = HookBus()
    attach_history_hooks(hooks, store, session_id)

    await hooks.emit("turn_end", user_input="hola", reply="")

    assert store.get_messages(session_id) == []


@pytest.mark.asyncio
async def test_attach_history_hooks_swallows_store_errors(tmp_path: Path) -> None:
    """Un fallo del historial nunca puede tumbar la conversación en curso."""
    store = ChatHistoryStore(tmp_path / "chats.db")
    session_id = store.start_session()
    hooks = HookBus()
    attach_history_hooks(hooks, store, session_id)

    def _boom(*_args: object, **_kwargs: object) -> None:
        raise sqlite_error()

    def sqlite_error() -> Exception:
        return RuntimeError("db locked")

    store.record_turn = _boom  # type: ignore[method-assign]

    await hooks.emit("turn_end", user_input="hola", reply="chau")
