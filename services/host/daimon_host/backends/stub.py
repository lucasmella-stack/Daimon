"""In-memory stub backend.

Lets the serving layer and the escalation policy be exercised end-to-end without
a real model loaded. It echoes the last user message, and deterministically
reports `unsure` when the prompt contains a known "I don't know" trigger so the
honesty path can be tested.
"""

from __future__ import annotations

from .base import BackendResult, ChatMessage, message_text

_UNSURE_TRIGGERS = ("no se", "no sé", "i don't know", "idk", "??")


class StubBackend:
    """A trivial echo backend used for tests and local smoke runs."""

    name = "stub"

    def __init__(self, model_id: str = "stub-echo", *, always_unsure: bool = False) -> None:
        self.model_id = model_id
        self._always_unsure = always_unsure

    def generate(self, messages: list[ChatMessage]) -> BackendResult:
        last_user = next((m for m in reversed(messages) if m.role == "user"), None)
        text = message_text(last_user.content) if last_user else ""

        unsure = self._always_unsure or any(t in text.lower() for t in _UNSURE_TRIGGERS)
        if unsure:
            return BackendResult(content="", confidence=0.1, unsure=True, model_id=self.model_id)

        reply = f"[{self.model_id}] eco: {text}"
        return BackendResult(
            content=reply,
            confidence=0.9,
            unsure=False,
            model_id=self.model_id,
            prompt_tokens=len(text.split()),
            completion_tokens=len(reply.split()),
        )
