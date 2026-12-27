"""Tests para hook de resumen de sesión."""

from __future__ import annotations

from dataclasses import dataclass, field

import pytest

from daimon_core.hooks import HookBus
from daimon_core.session import ChatSession
from daimon_core.session_summary import (
    SessionSummaryConfig,
    attach_session_summary_hook,
    build_session_summary,
)


@dataclass
class MemoryRecorder:
    calls: list[tuple[str, str]] = field(default_factory=list)
    ok: bool = True

    async def capture(self, scope: str, body: str) -> bool:
        self.calls.append((scope, body))
        return self.ok


def test_build_session_summary_skips_empty_session() -> None:
    session = ChatSession(system_prompt="sys")

    assert build_session_summary(session, history_session_id=None) is None


def test_build_session_summary_includes_recent_conversation() -> None:
    session = ChatSession(system_prompt="sys")
    session.add_user("hola")
    session.add_assistant("respuesta larga")

    summary = build_session_summary(
        session, "abc123", SessionSummaryConfig(max_message_chars=20)
    )

    assert summary is not None
    assert "local_history_id: abc123" in summary
    assert "turns: 1" in summary
    assert "### vos" in summary
    assert "hola" in summary
    assert "### daimon" in summary
    assert "respuesta larga" in summary


@pytest.mark.asyncio
async def test_session_summary_hook_captures_on_session_end() -> None:
    hooks = HookBus()
    session = ChatSession(system_prompt="sys")
    session.add_user("hola")
    session.add_assistant("respuesta")
    memory = MemoryRecorder()

    attach_session_summary_hook(hooks, memory, session, "hist-id")
    await hooks.emit("session_end", history_len=len(session.history))

    assert len(memory.calls) == 1
    assert memory.calls[0][0] == "daimon/session-summary"
    assert "hist-id" in memory.calls[0][1]


@pytest.mark.asyncio
async def test_session_summary_hook_does_not_raise_when_capture_fails() -> None:
    hooks = HookBus()
    session = ChatSession(system_prompt="sys")
    session.add_user("hola")
    session.add_assistant("respuesta")
    memory = MemoryRecorder(ok=False)

    attach_session_summary_hook(hooks, memory, session, None)
    await hooks.emit("session_end")

    assert len(memory.calls) == 1
