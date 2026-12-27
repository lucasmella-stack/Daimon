"""Hook de cierre para capturar resumen de sesión en misMEM."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from .hooks import HookBus, HookEvent, HookPayload
from .llm_client import Message
from .session import ChatSession

log = logging.getLogger("daimon.session_summary")


class CapturesMemory(Protocol):
    async def capture(self, scope: str, body: str) -> bool: ...


@dataclass(frozen=True)
class SessionSummaryConfig:
    scope: str = "daimon/session-summary"
    min_turns: int = 1
    max_messages: int = 16
    max_message_chars: int = 800


DEFAULT_SUMMARY_CONFIG = SessionSummaryConfig()


def attach_session_summary_hook(
    hooks: HookBus,
    memory: CapturesMemory,
    session: ChatSession,
    history_session_id: str | None,
    config: SessionSummaryConfig = DEFAULT_SUMMARY_CONFIG,
) -> None:
    async def on_session_end(_event: HookEvent, _payload: HookPayload) -> None:
        summary = build_session_summary(session, history_session_id, config)
        if summary is None:
            return
        ok = await memory.capture(config.scope, summary)
        if not ok:
            log.warning("no se pudo capturar resumen de sesion en misMEM")

    hooks.on("session_end", on_session_end)


def build_session_summary(
    session: ChatSession,
    history_session_id: str | None,
    config: SessionSummaryConfig = DEFAULT_SUMMARY_CONFIG,
) -> str | None:
    messages = _conversation_messages(session.history)
    turns = sum(1 for message in messages if message.role == "user")
    if turns < config.min_turns:
        return None

    selected = messages[-config.max_messages :]
    lines = [
        "## Chat Session Summary",
        f"- captured_at: {datetime.now().isoformat(timespec='seconds')}",
        f"- turns: {turns}",
        f"- total_messages: {len(messages)}",
    ]
    if history_session_id:
        lines.append(f"- local_history_id: {history_session_id}")
    lines.append("")
    lines.append("## Recent Conversation")
    for message in selected:
        role = "vos" if message.role == "user" else "daimon"
        lines.append(f"### {role}")
        lines.append(_truncate(message.content, config.max_message_chars))
        lines.append("")
    return "\n".join(lines).strip()


def _conversation_messages(history: list[Message]) -> list[Message]:
    return [
        message
        for message in history
        if message.role in {"user", "assistant"} and message.content.strip()
    ]


def _truncate(text: str, limit: int) -> str:
    clean = text.strip()
    if len(clean) <= limit:
        return clean
    return clean[: max(0, limit - 16)].rstrip() + "\n[truncado]"
