"""Estado conversacional del REPL."""

from __future__ import annotations

import os
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

from .llm_client import Message
from .memory_client import RecallHit
from .skills import SkillDef, format_for_prompt, select_skills

DEFAULT_CONTEXT_MAX_CHARS = 32_000
DEFAULT_CONTEXT_KEEP_TURNS = 8
DEFAULT_CONTEXT_SUMMARY_CHARS = 4_000
CONTEXT_SUMMARY_HEADER = "Resumen del contexto anterior:"
MEMORY_CONTEXT_HEADER = "Memoria relevante:"


@dataclass(frozen=True)
class ContextWindowPolicy:
    max_chars: int = DEFAULT_CONTEXT_MAX_CHARS
    keep_last_turns: int = DEFAULT_CONTEXT_KEEP_TURNS
    summary_chars: int = DEFAULT_CONTEXT_SUMMARY_CHARS

    @classmethod
    def from_env(cls) -> ContextWindowPolicy:
        return cls(
            max_chars=_env_int(
                "DAIMON_CONTEXT_MAX_CHARS", DEFAULT_CONTEXT_MAX_CHARS, 0
            ),
            keep_last_turns=_env_int(
                "DAIMON_CONTEXT_KEEP_TURNS", DEFAULT_CONTEXT_KEEP_TURNS, 1
            ),
            summary_chars=_env_int(
                "DAIMON_CONTEXT_SUMMARY_CHARS",
                DEFAULT_CONTEXT_SUMMARY_CHARS,
                500,
            ),
        )

    @property
    def enabled(self) -> bool:
        return self.max_chars > 0


@dataclass(frozen=True)
class ContextCompaction:
    removed_messages: int
    total_chars_before: int
    total_chars_after: int
    summary_chars: int


@dataclass
class ChatSession:
    system_prompt: str
    history: list[Message] = field(default_factory=list)
    context_policy: ContextWindowPolicy = field(
        default_factory=ContextWindowPolicy.from_env
    )
    skills_injected: bool = False
    context_compactions: int = 0

    def __post_init__(self) -> None:
        if not self.history:
            self.reset()

    def reset(self, system_prompt: str | None = None) -> None:
        if system_prompt is not None:
            self.system_prompt = system_prompt
        self.history = [Message(role="system", content=self.system_prompt)]
        self.skills_injected = False
        self.context_compactions = 0

    def add_system(self, content: str) -> None:
        self.history.append(Message(role="system", content=content))

    def add_user(self, content: str) -> None:
        self.history.append(Message(role="user", content=content))
        self.compact_context()

    def add_assistant(
        self,
        content: str,
        tool_calls: list[dict[str, Any]] | None = None,
    ) -> None:
        self.history.append(
            Message(role="assistant", content=content, tool_calls=tool_calls or [])
        )
        self.compact_context()

    def add_tool_result(self, name: str, tool_call_id: str, content: str) -> None:
        self.history.append(
            Message(role="tool", content=content, tool_call_id=tool_call_id, name=name)
        )
        self.compact_context()

    def pop_last_user(self) -> None:
        if self.history and self.history[-1].role == "user":
            self.history.pop()

    def inject_skills_once(
        self, skills: list[SkillDef], user_input: str
    ) -> list[SkillDef]:
        if self.skills_injected:
            return []
        matched = select_skills(skills, user_input)
        if matched:
            self.add_system(format_for_prompt(matched))
        self.skills_injected = True
        return matched

    def add_memory_context(
        self, hits: Sequence[RecallHit], max_chars: int = 200
    ) -> None:
        if not hits:
            return
        ctx = "\n".join(f"- ({hit.scope}) {hit.body[:max_chars]}" for hit in hits)
        self.add_system(f"Memoria relevante:\n{ctx}")

    def compact_context(self) -> ContextCompaction | None:
        policy = self.context_policy
        total_before = _messages_size(self.history)
        if not policy.enabled or total_before <= policy.max_chars:
            return None

        protected, compactable = _split_history(self.history)
        segments = _message_segments(compactable)
        if len(segments) <= policy.keep_last_turns:
            return None

        recent_segments = segments[-policy.keep_last_turns :]
        older_messages = _flatten(segments[: -policy.keep_last_turns])
        if not _has_new_context_to_summarize(older_messages):
            return None

        summary = Message(
            role="system",
            content=_build_context_summary(older_messages, policy.summary_chars),
        )
        self.history = [*protected, summary, *_flatten(recent_segments)]
        self.context_compactions += 1
        total_after = _messages_size(self.history)
        return ContextCompaction(
            removed_messages=len(older_messages),
            total_chars_before=total_before,
            total_chars_after=total_after,
            summary_chars=len(summary.content),
        )


def _split_history(history: list[Message]) -> tuple[list[Message], list[Message]]:
    protected: list[Message] = []
    compactable: list[Message] = []
    for index, message in enumerate(history):
        if _is_protected_system(index, message):
            protected.append(message)
        else:
            compactable.append(message)
    return protected, compactable


def _is_protected_system(index: int, message: Message) -> bool:
    if message.role != "system":
        return False
    if index == 0:
        return True
    if message.content.startswith(CONTEXT_SUMMARY_HEADER):
        return False
    return not message.content.startswith(MEMORY_CONTEXT_HEADER)


def _message_segments(messages: list[Message]) -> list[list[Message]]:
    segments: list[list[Message]] = []
    pending_system: list[Message] = []
    current: list[Message] = []
    for message in messages:
        if message.role == "system":
            if current:
                segments.append(current)
                current = []
            pending_system.append(message)
            continue
        if message.role == "user":
            if current:
                segments.append(current)
            current = [*pending_system, message]
            pending_system = []
            continue
        if not current:
            current = [*pending_system, message]
            pending_system = []
        else:
            current.append(message)
    if current:
        segments.append(current)
    elif pending_system:
        segments.append(pending_system)
    return segments


def _build_context_summary(messages: list[Message], max_chars: int) -> str:
    lines = [CONTEXT_SUMMARY_HEADER]
    excerpt_chars = max(120, min(500, max_chars // max(1, len(messages))))
    for message in messages:
        label = _message_label(message)
        excerpt = _shorten(" ".join(message.content.split()), excerpt_chars)
        if excerpt:
            lines.append(f"- {label}: {excerpt}")
    return _shorten("\n".join(lines), max_chars)


def _message_label(message: Message) -> str:
    if message.role == "tool" and message.name:
        return f"tool:{message.name}"
    if message.role == "assistant" and message.tool_calls:
        names = [
            str(call.get("function", {}).get("name", ""))
            for call in message.tool_calls
            if isinstance(call.get("function"), dict)
        ]
        joined = ",".join(name for name in names if name)
        return f"assistant tools={joined}" if joined else "assistant tools"
    if message.content.startswith(CONTEXT_SUMMARY_HEADER):
        return "resumen previo"
    if message.content.startswith(MEMORY_CONTEXT_HEADER):
        return "memoria"
    return message.role


def _has_new_context_to_summarize(messages: list[Message]) -> bool:
    return any(
        not message.content.startswith(CONTEXT_SUMMARY_HEADER) for message in messages
    )


def _flatten(segments: list[list[Message]]) -> list[Message]:
    return [message for segment in segments for message in segment]


def _messages_size(messages: list[Message]) -> int:
    return sum(_message_size(message) for message in messages)


def _message_size(message: Message) -> int:
    tool_size = sum(len(str(call)) for call in message.tool_calls)
    name_size = len(message.name or "") + len(message.tool_call_id or "")
    return len(message.role) + len(message.content) + tool_size + name_size + 8


def _shorten(text: str, max_chars: int) -> str:
    if len(text) <= max_chars:
        return text
    if max_chars <= 3:
        return "." * max_chars
    return text[: max_chars - 3].rstrip() + "..."


def _env_int(name: str, default: int, minimum: int) -> int:
    raw = os.environ.get(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return max(minimum, value)
