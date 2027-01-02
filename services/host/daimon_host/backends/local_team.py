"""A bounded local helper behind the existing chat and Agent Kernel contracts.

The pipeline assembles knowledge, memory and tool results once. Both models
receive that context; KV caches and unvalidated hidden states are never shared.
"""

from __future__ import annotations

import logging
import os
import re
import time
from collections.abc import Iterator
from typing import Any

import httpx

from .base import BackendResult, ChatMessage
from .cloud import OpenAICompatBackend
from .local_parts import display_name
from .ollama import OllamaBackend, OllamaClient, is_ollama_id

log = logging.getLogger(__name__)
HELPER_MODEL = "daimon-helper"


def helper_model() -> str:
    return os.environ.get("DAIMON_HELPER_MODEL", "").strip() or HELPER_MODEL


def build_helper(helper_url: str) -> OpenAICompatBackend:
    """The helper: a second llama-server (`daimon-helper`), or an Ollama tag (`ollama/<tag>`)."""
    model = helper_model()
    if is_ollama_id(model):
        root = helper_url.rstrip("/").removesuffix("/v1")
        return OllamaBackend(model, client=OllamaClient(root), timeout=15)
    return OpenAICompatBackend(
        helper_url,
        model,
        timeout=15,
        max_tokens=256,
        extra_body={"chat_template_kwargs": {"enable_thinking": False}},
    )


_GREETINGS = {
    "hola",
    "buen día",
    "buen dia",
    "buenas",
    "buenas tardes",
    "buenas noches",
    "hola cómo estás",
    "hola como estas",
    "gracias",
    "muchas gracias",
    "hasta luego",
    "chau",
    "adiós",
}


def helper_can_answer(messages: list[ChatMessage]) -> bool:
    # A short prompt is not necessarily an easy one. Only measured intents
    # qualify, without conversation dependencies or multimodal/tool messages.
    if any(not isinstance(m.content, str) or m.role not in {"system", "user"} for m in messages):
        return False
    users = [m.content for m in messages if m.role == "user"]
    if len(users) != 1 or sum(len(m.content.encode()) for m in messages) > 6000:
        return False
    normalized = re.sub(r"[¡!¿?,.;:]", "", users[0].lower()).strip()
    return " ".join(normalized.split()) in _GREETINGS


class LocalTeamBackend:
    def __init__(self, primary: Any, helper: OpenAICompatBackend):
        self.primary = primary
        self.helper = helper
        self._health_until = 0.0
        self._ready = False
        self._down_logged = False

    # El principal puede cambiar de modelo (ver `local_switch`): se lee en cada uso.
    @property
    def name(self) -> str:
        return self.primary.name

    @property
    def model_id(self) -> str:
        return self.primary.model_id

    @property
    def timeout(self) -> float:
        return self.primary.timeout

    def status_line(self) -> str:
        helper = "Qwen helper" if self.helper.model_id == HELPER_MODEL else self.helper.model_id
        # El modelo local de Daimon se nombra como en la app; otro, por su alias.
        return f"{display_name(self.model_id) or 'Daimon'} ({self.model_id} + {helper})"

    def __getattr__(self, attr: str):
        # select, local_models, served_status, context_tokens… son del principal.
        if attr in {"primary", "helper"}:
            raise AttributeError(attr)
        return getattr(self.primary, attr)

    @property
    def supports_vision(self) -> bool:
        return self.primary.supports_vision

    def raw_endpoint(self) -> tuple[str, dict[str, str]]:
        """La puerta cruda va al principal: MonkeyGrab pide respuestas largas con evidencia."""
        return self.primary.raw_endpoint()

    def team_status(self) -> dict:
        if time.monotonic() >= self._health_until:
            self._ready = False
            try:
                served = getattr(self.primary, "served_status", None)
                checks = [self.helper] if callable(served) else [self.primary, self.helper]
                if callable(served) and not served().get("ready"):
                    raise ValueError("Configured local model is not loaded")
                for backend in checks:
                    r = httpx.get(f"{backend.base_url}/models", timeout=1.0)
                    r.raise_for_status()
                    if not any(
                        m.get("id") == getattr(backend, "model", backend.model_id) for m in r.json().get("data", [])
                    ):
                        raise ValueError("Configured local model is not loaded")
                self._ready = True
                self._down_logged = False
            except (httpx.HTTPError, ValueError, TypeError) as exc:
                # Se mira cada 5 s: se dice cuando deja de contestar, no cada vez.
                if not self._down_logged:
                    log.warning("el equipo local no está listo: %s", exc)
                    self._down_logged = True
            self._health_until = time.monotonic() + 5
        return {
            "ready": self._ready,
            "primary": self.primary.model_id,
            "helper": self.helper.model_id,
            "mode": "bounded-helper",
            "speculation": False,
        }

    def _pick(self, messages: list[ChatMessage], model: str | None):
        if model == self.helper.model_id:
            # Explicit Agent Kernel delegation can perform bounded text work.
            # It cannot execute tools here; the existing runtime owns execution.
            if any(not isinstance(m.content, str) for m in messages):
                raise ValueError("The helper accepts text only")
            if sum(len(m.content.encode()) for m in messages) > 6000:
                raise ValueError("Helper context exceeds its bounded input budget")
            return self.helper
        if model in {None, self.primary.model_id} and helper_can_answer(messages):
            return self.helper
        return self.primary

    def _failed(self, exc: Exception) -> None:
        self._ready = False
        self._health_until = time.monotonic() + 5
        log.warning("local helper unavailable; using primary: %s", type(exc).__name__)

    def generate(self, messages, max_tokens=None, temperature=None) -> BackendResult:
        return self.generate_for_model(messages, max_tokens=max_tokens, temperature=temperature)

    def generate_for_model(self, messages, model=None, max_tokens=None, temperature=None):
        backend = self._pick(messages, model)
        if backend is self.helper:
            try:
                result = self.helper.generate(messages, max_tokens=min(max_tokens or 256, 256), temperature=temperature)
                if result.content.strip() and not result.unsure:
                    return result
                raise ValueError("empty helper answer")
            except Exception as exc:
                if model == self.helper.model_id:
                    raise
                self._failed(exc)
        return self.primary.generate_for_model(messages, model, max_tokens=max_tokens, temperature=temperature)

    def generate_stream(self, messages, model=None, max_tokens=None, temperature=None) -> Iterator[str]:
        backend = self._pick(messages, model)
        if backend is self.helper:
            emitted = False
            try:
                gen = self.helper.generate_stream(
                    messages, max_tokens=min(max_tokens or 256, 256), temperature=temperature
                )
                try:
                    while True:
                        delta = next(gen)
                        emitted = emitted or bool(delta)
                        yield delta
                except StopIteration as done:
                    if done.value.content.strip() and not done.value.unsure:
                        return done.value
                    # `from None`: StopIteration acá es el fin normal del generador
                    # (trae el valor de retorno), no la causa raíz del fallo.
                    raise ValueError("empty helper stream") from None
                finally:
                    gen.close()
            except Exception as exc:
                if emitted or model == self.helper.model_id:
                    raise  # Never append a second answer to an emitted one.
                self._failed(exc)
        return (
            yield from self.primary.generate_stream(messages, model, max_tokens=max_tokens, temperature=temperature)
        )
