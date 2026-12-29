"""Where the active local model lives, for code that talks to it directly.

The chat goes through `state.local`, but the intent router, the browser, code
and computer agents, bots and the native agent post their own OpenAI
payloads. They used to read `DAIMON_LLM_BASE_URL` and send `"daimon-r"` or
`"daimon-x"`: harmless against llama-server, which ignores `model`, and a 404
against Ollama, which honours it. They now ask here, and always get the model
that is actually active (llama-server or Ollama, see `backends/local_switch.py`).

Without a registered backend (tests that inject their own, profiles without a
local model) it falls back to the env, as before.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any

from .backends.llama_server import DEFAULT_LLAMA_MODEL, DEFAULT_LLAMA_URL

#: Lo que se le dice a quien pide algo y no tiene con qué contestarle.
NO_MODEL = "No hay ningún modelo encendido en esta computadora"
GET_A_MODEL = "En Cerebro → Modelos podés conectar uno de la nube con tu clave, o instalar el local."

_ACTIVE: Any = None


def register(backend: Any) -> None:
    """Called once by `backends.factory` with the local backend it built."""
    global _ACTIVE
    _ACTIVE = backend


def _positive_int(raw: str | None) -> int | None:
    try:
        value = int(raw or "")
    except ValueError:
        return None
    return value if value > 0 else None


@dataclass(frozen=True)
class LocalEndpoint:
    """The active local model as an OpenAI endpoint.

    Attributes:
        base_url: OpenAI base, without `/chat/completions`.
        model: The id to send on the wire (the bare Ollama tag, or the llama alias).
        model_id: Daimon's id for it (`ollama/<tag>` or the llama alias), for labels.
        provider: `llama-server` or `ollama`.
        context_tokens: The window, when known.
        extra_body: Provider fields every request needs (Ollama: thinking off).
    """

    base_url: str
    model: str
    model_id: str
    provider: str
    context_tokens: int | None = None
    extra_body: dict[str, Any] | None = None

    def payload(self, **fields: Any) -> dict[str, Any]:
        """A `/chat/completions` body for this model: `fields` plus the provider's own."""
        body = {"model": self.model, **fields}
        for key, value in (self.extra_body or {}).items():
            body.setdefault(key, value)
        return body

    @property
    def chat_url(self) -> str:
        return f"{self.base_url.rstrip('/')}/chat/completions"


def local_endpoint() -> LocalEndpoint:
    backend = _ACTIVE
    target = getattr(backend, "active", backend) if backend is not None else None
    if target is not None and getattr(target, "base_url", None):
        provider = str(getattr(backend, "provider", None) or getattr(target, "name", "llama-server"))
        thinking_off = getattr(target, "thinking_off", None)
        context = getattr(backend, "context_tokens", None)
        return LocalEndpoint(
            base_url=target.base_url,
            model=str(getattr(target, "model", None) or target.model_id),
            model_id=str(target.model_id),
            provider=provider,
            context_tokens=context() if callable(context) else _positive_int(os.environ.get("DAIMON_CTX")),
            extra_body={"reasoning_effort": "none"} if callable(thinking_off) and thinking_off() else None,
        )
    model = os.environ.get("DAIMON_LLM_MODEL") or DEFAULT_LLAMA_MODEL
    return LocalEndpoint(
        base_url=os.environ.get("DAIMON_LLM_BASE_URL") or DEFAULT_LLAMA_URL,
        model=model,
        model_id=model,
        provider="llama-server",
        context_tokens=_positive_int(os.environ.get("DAIMON_CTX")),
    )


def registered() -> Any:
    return _ACTIVE


def active_provider() -> str:
    return str(getattr(_ACTIVE, "provider", None) or "llama-server")


def active_model_id() -> str:
    return local_endpoint().model_id
