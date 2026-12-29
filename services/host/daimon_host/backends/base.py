"""Pluggable model backend contract for the Daimon host.

A backend turns chat messages into a reply plus honesty signals (confidence,
unsure) that feed the escalation policy. The local spore-backed model and any
cloud fallback both implement this same protocol, so the serving layer stays
backend-agnostic.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol, runtime_checkable

# OpenAI's wire shape: plain text, or a multimodal list of `{"type": "text"/
# "image_url", ...}` parts (what the shell sends when you attach a screenshot).
MessageContent = str | list[dict[str, Any]]


@dataclass(frozen=True)
class ChatMessage:
    """A single chat message."""

    role: str
    content: MessageContent


def message_text(content: MessageContent) -> str:
    """The plain-text portion of a message's content.

    Text-only consumers (routing, tool matching, memory recall) never need to know a message can carry an image —
    this is the one place that normalizes both wire shapes. Mirrors the
    frontend's `getMessageText` (apps/shell/src/hooks/useChat.ts).
    """
    if isinstance(content, str):
        return content
    return "".join(
        str(part.get("text", "")) for part in content if isinstance(part, dict) and part.get("type") == "text"
    )


def has_image(content: MessageContent) -> bool:
    """True if this message carries an image part."""
    if isinstance(content, str):
        return False
    return any(isinstance(part, dict) and part.get("type") == "image_url" for part in content)


def first_image_url(content: MessageContent) -> str | None:
    """The first image URL (or data: URI) in this message's content, if any."""
    if isinstance(content, str):
        return None
    for part in content:
        if not (isinstance(part, dict) and part.get("type") == "image_url"):
            continue
        image_url = part.get("image_url")
        if isinstance(image_url, dict):
            url = image_url.get("url")
            if isinstance(url, str):
                return url
    return None


@dataclass(frozen=True)
class BackendResult:
    """A backend's reply plus the signals the escalation policy consumes.

    Attributes:
        content: The generated assistant text.
        confidence: Self-reported confidence in [0, 1], or None if unknown.
        unsure: True when the model explicitly signals it does not know.
        model_id: Identifier of the model that produced this result.
        prompt_tokens: Approximate prompt token count (for usage reporting).
        completion_tokens: Approximate completion token count.
    """

    content: str
    confidence: float | None = None
    unsure: bool = False
    model_id: str = "unknown"
    prompt_tokens: int = 0
    completion_tokens: int = 0
    # No había nadie escuchando en el puerto del motor: no es una duda, es que no hay modelo encendido.
    offline: bool = False
    # El último mensaje no entra en la ventana del modelo: tampoco es una duda (`chat_window.py`).
    too_long: bool = False
    # El modelo que se PIDIÓ, cuando difiere de `model_id` (lo que de verdad
    # respondió). None si nunca hubo pedido explícito, o si coincidieron.
    # Ver OpenAICompatBackend.generate_for_model: un solo llama-server sirve UN
    # modelo cargado a la vez (X y R comparten :8000, swap manual del GGUF) y NO
    # valida el campo "model" del pedido — genera igual con lo que tenga en
    # memoria. Sin esto, pedir daimon-r contestaba con daimon-x etiquetado como
    # daimon-r: el usuario no tenía forma de saber que le mintieron.
    requested_model_id: str | None = None
    # Lo que mide el motor: tok/s de prefill y decode, conteos y ms. Lo trae
    # llama-server en el último chunk del stream (`timings`); None si el
    # backend no lo reporta.
    timings: dict | None = None


@runtime_checkable
class Backend(Protocol):
    """Anything that can answer a list of chat messages."""

    name: str
    model_id: str

    def generate(self, messages: list[ChatMessage]) -> BackendResult:
        """Generate a reply for the given conversation."""
        ...
