"""Ollama as a local model provider, next to llama-server.

Ollama speaks the same OpenAI `/v1/chat/completions` as llama-server, so the
backend is an `OpenAICompatBackend`. What differs, measured against Ollama
0.40.13 on 2026-11-01:

  - The `model` field is honoured: an id Ollama does not have is a 404, where
    llama-server answers with whatever GGUF it loaded. Inside Daimon an Ollama
    model is `ollama/<tag>`; only the bare tag travels on the wire.
  - `/v1/models` lists every installed tag, without capabilities and without
    saying what is loaded. Capabilities (vision, thinking, embedding) come from
    `POST /api/show`, what is loaded from `GET /api/ps`.
  - `chat_template_kwargs` is ignored; thinking is turned off with
    `reasoning_effort: "none"`. A thinking model left on can spend the whole
    budget in `message.reasoning` and return an empty `content`.
  - A prompt longer than the window is truncated silently (HTTP 200), so the
    window has to be known up front: `context_tokens()`.
"""

from __future__ import annotations

import logging
import os
import time
from collections.abc import Iterator
from dataclasses import replace
from typing import Any

import httpx

from .base import BackendResult, ChatMessage
from .cloud import CloudBackendError, OpenAICompatBackend, PostFn, StreamFn
from .llama_server import llama_timeout_secs

log = logging.getLogger("daimon-host")

DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434"
OLLAMA_PREFIX = "ollama/"


def ollama_url() -> str:
    """Ollama's root URL (no `/v1`), from `DAIMON_OLLAMA_URL`."""
    return (os.environ.get("DAIMON_OLLAMA_URL", "").strip() or DEFAULT_OLLAMA_URL).rstrip("/")


def is_ollama_id(model_id: str | None) -> bool:
    return bool(model_id) and str(model_id).startswith(OLLAMA_PREFIX)


def tag_of(model_id: str) -> str:
    """The wire tag for a Daimon id or a bare tag: `ollama/qwen3` -> `qwen3:latest`.

    Ollama lists an untagged model as `<name>:latest`; normalising here keeps
    the id stable whichever way the person typed it.
    """
    tag = model_id.removeprefix(OLLAMA_PREFIX).strip()
    name = tag.rsplit("/", 1)[-1]
    return tag if ":" in name else f"{tag}:latest"


def daimon_id(tag: str) -> str:
    return OLLAMA_PREFIX + tag_of(tag)


class OllamaClient:
    """The few native Ollama calls Daimon needs. Every failure is an empty answer, never a crash."""

    def __init__(self, root: str | None = None, *, timeout: float = 3.0) -> None:
        self.root = (root or ollama_url()).rstrip("/")
        self.timeout = timeout
        self._show: dict[str, tuple[str, dict]] = {}

    def _get(self, path: str) -> dict | None:
        try:
            r = httpx.get(f"{self.root}{path}", timeout=self.timeout)
            r.raise_for_status()
            return r.json()
        except (httpx.HTTPError, ValueError):
            return None

    def _post(self, path: str, body: dict, timeout: float | None = None) -> dict | None:
        try:
            r = httpx.post(f"{self.root}{path}", json=body, timeout=timeout or self.timeout)
            r.raise_for_status()
            return r.json()
        except (httpx.HTTPError, ValueError):
            return None

    def version(self) -> str | None:
        data = self._get("/api/version")
        return str(data.get("version")) if data else None

    def tags(self) -> list[dict]:
        data = self._get("/api/tags") or {}
        return [m for m in data.get("models") or [] if isinstance(m, dict) and m.get("name")]

    def ps(self) -> list[dict]:
        data = self._get("/api/ps") or {}
        return [m for m in data.get("models") or [] if isinstance(m, dict) and m.get("name")]

    def show(self, tag: str, digest: str | None = None) -> dict:
        """`/api/show` for a tag, cached until its digest changes. Does not load the model."""
        cached = self._show.get(tag)
        if cached is not None and (digest is None or cached[0] == digest):
            return cached[1]
        data = self._post("/api/show", {"model": tag}, timeout=5.0) or {}
        if data:
            self._show[tag] = (digest or "", data)
        return data

    def capabilities(self, tag: str) -> list[str]:
        return [str(c) for c in self.show(tag).get("capabilities") or []]

    def unload(self, tag: str) -> bool:
        """Free the model's memory now (`keep_alive: 0`)."""
        return self._post("/api/generate", {"model": tag, "keep_alive": 0}, timeout=30.0) is not None

    def warm(self, tag: str, timeout: float = 300.0) -> bool:
        """Load the model without generating (an empty prompt only loads it)."""
        return self._post("/api/generate", {"model": tag}, timeout=timeout) is not None


def _explain(exc: CloudBackendError, tag: str) -> CloudBackendError:
    if "404" in str(exc):
        return CloudBackendError(f"{tag} no está instalado en Ollama: ollama pull {tag}")
    return exc


class OllamaBackend(OpenAICompatBackend):
    """One Ollama model, reached over Ollama's OpenAI API."""

    name = "ollama"

    def __init__(
        self,
        tag: str,
        *,
        client: OllamaClient | None = None,
        timeout: float | None = None,
        post_fn: PostFn | None = None,
        stream_fn: StreamFn | None = None,
    ) -> None:
        self.client = client or OllamaClient()
        wire = tag_of(tag)
        super().__init__(
            f"{self.client.root}/v1",
            wire,
            api_key=None,
            timeout=llama_timeout_secs() if timeout is None else timeout,
            post_fn=post_fn,
            stream_fn=stream_fn,
        )
        self.model_id = daimon_id(wire)
        self._caps: list[str] | None = None
        self._ctx: int | None = None

    @property
    def tag(self) -> str:
        return self.model

    def capabilities(self) -> list[str]:
        if self._caps is None:
            caps = self.client.capabilities(self.tag)
            if not caps:
                return []  # sin respuesta no se cachea: puede ser Ollama arrancando
            self._caps = caps
        return self._caps

    @property
    def supports_vision(self) -> bool:
        forced = os.environ.get("DAIMON_LLM_VISION", "").strip().lower()
        if forced in ("1", "true", "yes"):
            return True
        if forced in ("0", "false", "no"):
            return False
        return "vision" in self.capabilities()

    def thinking_off(self) -> bool:
        if os.environ.get("DAIMON_OLLAMA_THINK", "0").strip() == "1":
            return False
        return "thinking" in self.capabilities()

    def _payload(self, messages, model_id, max_tokens, temperature, extra_body=None) -> dict[str, Any]:
        payload = super()._payload(messages, self.tag, max_tokens, temperature, extra_body)
        if self.thinking_off():
            payload.setdefault("reasoning_effort", "none")
        return payload

    def adapt_raw_payload(self, body: dict[str, Any]) -> dict[str, Any]:
        """The passthrough's body for Ollama: bare tag, and thinking off the way Ollama understands it."""
        payload = {**body, "model": self.tag}
        kwargs = payload.get("chat_template_kwargs")
        wants_off = isinstance(kwargs, dict) and kwargs.get("enable_thinking") is False
        if "reasoning_effort" not in payload and (wants_off or self.thinking_off()):
            payload["reasoning_effort"] = "none"
        return payload

    def _labelled(self, result: BackendResult) -> BackendResult:
        served = result.model_id or self.tag
        label = served if is_ollama_id(served) else daimon_id(served)
        requested = result.requested_model_id
        if requested and not is_ollama_id(requested):
            requested = daimon_id(requested)
        return replace(result, model_id=label, requested_model_id=None if requested == label else requested)

    def generate_for_model(
        self,
        messages: list[ChatMessage],
        model: str | None = None,
        max_tokens: int | None = None,
        temperature: float | None = None,
        extra_body: dict | None = None,
    ) -> BackendResult:
        try:
            result = super().generate_for_model(messages, self.tag, max_tokens, temperature, extra_body)
        except CloudBackendError as exc:
            raise _explain(exc, self.tag) from exc
        return self._labelled(result)

    def generate_stream(
        self,
        messages: list[ChatMessage],
        model: str | None = None,
        max_tokens: int | None = None,
        temperature: float | None = None,
    ) -> Iterator[str]:
        try:
            result = yield from super().generate_stream(messages, self.tag, max_tokens, temperature)
        except CloudBackendError as exc:
            raise _explain(exc, self.tag) from exc
        return self._labelled(result)

    def loaded_entry(self) -> dict | None:
        return next((m for m in self.client.ps() if m.get("name") == self.tag), None)

    def context_tokens(self, *, load: bool = False) -> int | None:
        """The window Ollama gave the model: `/api/ps` once loaded, else `DAIMON_OLLAMA_CTX`.

        Ollama truncates an oversized prompt without an error, so a caller about
        to send one asks with `load=True`: loading the model it is going to use
        anyway is the only way to learn the real window.
        """
        entry = self.loaded_entry()
        if entry is None and load and not self._ctx and self.warm():
            entry = self.loaded_entry()
        if entry and int(entry.get("context_length") or 0) > 0:
            self._ctx = int(entry["context_length"])
        if self._ctx:
            return self._ctx
        try:
            value = int(os.environ.get("DAIMON_OLLAMA_CTX", "") or 0)
        except ValueError:
            value = 0
        return value or None

    def served_status(self) -> dict:
        """Same contract as `LlamaServerBackend.served_status`, plus what `/api/ps` says."""
        installed = any(m.get("name") == self.tag for m in self.client.tags())
        entry = self.loaded_entry()
        return {
            "ready": installed,
            "served": self.model_id if installed else None,
            "loaded": entry is not None,
            "size": int(entry.get("size") or 0) if entry else None,
            "size_vram": int(entry.get("size_vram") or 0) if entry else None,
        }

    def unload(self) -> bool:
        return self.client.unload(self.tag)

    def warm(self) -> bool:
        started = time.monotonic()
        ok = self.client.warm(self.tag)
        log.info("ollama: %s %s en %.1fs", self.tag, "cargado" if ok else "no cargó", time.monotonic() - started)
        return ok
