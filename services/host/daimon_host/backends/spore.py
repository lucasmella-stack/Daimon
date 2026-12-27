"""Spore-backed local model backend.

Wraps ParasitCortex's Knowledge Injection pipeline (`load_spore_into_model` +
`_ask_one`) so the host can serve a frozen Qwen2.5-Coder with a `.spore` injected
as a KV-cache prefix. In strict mode the underlying model replies exactly
"I don't know." for anything outside the loaded manual — that maps directly to
the `unsure` signal the escalation policy consumes, so honesty is end-to-end.

Heavy dependencies (torch, transformers, bitsandbytes, CUDA, the model and the
spore) are imported lazily. The module imports cleanly without them; a missing
piece surfaces as `SporeBackendUnavailable` at load time, never an import crash.
"""

from __future__ import annotations

import os
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .base import BackendResult, ChatMessage, message_text

DEFAULT_MODEL = "Qwen/Qwen2.5-Coder-1.5B"
DEFAULT_MAX_NEW_TOKENS = 64

_UNSURE_PREFIXES = ("i don't know", "i dont know", "no lo sé", "no lo se")


class SporeBackendUnavailable(RuntimeError):
    """Raised when the spore pipeline cannot be loaded (no CUDA, model, etc.)."""


def _is_unsure(answer: str) -> bool:
    """Map the strict-mode 'I don't know.' refusal to the unsure signal."""
    norm = answer.strip().lower().rstrip(".").strip()
    return norm == "" or any(norm.startswith(p) for p in _UNSURE_PREFIXES)


class SporeBackend:
    """Local model backend that injects one or more `.spore` files before answering.

    Args:
        spore_paths: Path or list of paths to the `.spore` artifacts to inject.
        model_name: Base model id (must match the spores' compilation target).
        device: "auto" | "cpu" | "cuda".
        strict: Restrict answers to the loaded manual (recommended; enables the
            "I don't know." honesty path).
        max_new_tokens: Generation cap per turn.
        parasitcortex_root: Repo root to import the KI pipeline from; falls back
            to the DAIMON_PARASITCORTEX_ROOT env var.
        ask_fn: Test seam — a callable(question) -> answer that bypasses the real
            pipeline entirely. When provided, no heavy deps are loaded.
    """

    name = "spore"

    def __init__(
        self,
        spore_paths: str | Path | list[str | Path],
        model_name: str = DEFAULT_MODEL,
        *,
        device: str = "auto",
        strict: bool = True,
        max_new_tokens: int = DEFAULT_MAX_NEW_TOKENS,
        parasitcortex_root: str | Path | None = None,
        ask_fn: Callable[[str], str] | None = None,
    ) -> None:
        if isinstance(spore_paths, (str, Path)):
            self.spore_paths = [Path(spore_paths)]
        else:
            self.spore_paths = [Path(p) for p in spore_paths]

        self.model_name = model_name
        self.device = device
        self.strict = strict
        self.max_new_tokens = max_new_tokens
        self._root = parasitcortex_root
        self._ask_fn = ask_fn

        self._loaded = ask_fn is not None
        self._model: Any = None
        self._tokenizer: Any = None
        self._kv: Any = None
        self._corpus_len: int = 0
        self._torch_device: Any = None
        self._ask_one: Any = None

        self._update_model_id()

    def _update_model_id(self) -> None:
        if self.spore_paths:
            spore_stems = ",".join(p.stem for p in self.spore_paths)
            self.model_id = f"{self.model_name}+spores:{spore_stems}"
        else:
            self.model_id = f"{self.model_name}+spores:none"

    def _resolve_root(self) -> Path | None:
        root = self._root or os.environ.get("DAIMON_PARASITCORTEX_ROOT")
        return Path(root) if root else None

    def update_spores(self, spore_paths: list[str | Path]) -> None:
        """Dynamically reload the active spores without reloading the base model."""
        self.spore_paths = [Path(p) for p in spore_paths]
        self._update_model_id()
        self._loaded = False
        self.load()

    def load(self) -> None:
        """Lazily load the model + spores. Raises SporeBackendUnavailable on failure."""
        if self._loaded:
            return

        root = self._resolve_root()
        if root is None or not root.exists():
            raise SporeBackendUnavailable(
                "ParasitCortex root not found. Set DAIMON_PARASITCORTEX_ROOT or pass parasitcortex_root."
            )
        if str(root) not in sys.path:
            sys.path.insert(0, str(root))

        try:
            from scripts.knowledge_injection.kv_compress import (  # type: ignore
                decompress_many_to_concatenated_cache,
                deserialize_compressed,
                move_compressed_to_device,
            )
            from scripts.knowledge_injection.load_spore import (  # type: ignore
                _ask_one,
                _dummy_dynamic_cache,
                _load_q4_model,
                _print_metadata_summary,
                verify_compatibility,
            )
            from scripts.runtime_device import resolve_torch_device  # type: ignore
        except ImportError as exc:  # torch/transformers/repo missing
            raise SporeBackendUnavailable(f"KI pipeline import failed: {exc}") from exc

        # Ensure model and tokenizer are loaded
        if self._model is None or self._tokenizer is None:
            try:
                device = resolve_torch_device(self.device)
                if device.type != "cuda":
                    raise RuntimeError("Q4 .spore loading requires CUDA")
                model, tokenizer = _load_q4_model(self.model_name, device)
                self._model = model
                self._tokenizer = tokenizer
                self._torch_device = device
                self._ask_one = _ask_one
            except Exception as exc:
                raise SporeBackendUnavailable(f"Model load failed: {exc}") from exc

        # If no spores are active, load an empty DynamicCache
        if not self.spore_paths:
            self._kv = _dummy_dynamic_cache(self._model)
            self._corpus_len = 0
            self._loaded = True
            return

        # Deserialize all active spores
        compresseds = []
        for path in self.spore_paths:
            if not path.exists():
                raise SporeBackendUnavailable(f"spore not found: {path}")
            try:
                compressed = deserialize_compressed(path)
                _print_metadata_summary(compressed.metadata)
                ok, mismatches = verify_compatibility(compressed.metadata, self._model, strict=self.strict)
                if not ok:
                    err_msg = f"spore {path.name} is incompatible: {mismatches}"
                    if self.strict:
                        raise RuntimeError(err_msg)
                    else:
                        print(f"Warning: {err_msg}")
                move_compressed_to_device(compressed, self._torch_device)
                compresseds.append(compressed)
            except Exception as exc:
                raise SporeBackendUnavailable(f"Failed to load spore {path.name}: {exc}") from exc

        # Concatenate KV caches
        try:
            target_class = type(_dummy_dynamic_cache(self._model))
            kv, per_spore_lengths = decompress_many_to_concatenated_cache(compresseds, target_class)
            self._kv = kv
            self._corpus_len = sum(per_spore_lengths)
        except Exception as exc:
            raise SporeBackendUnavailable(f"Failed to concatenate spores: {exc}") from exc

        self._loaded = True

    def available(self) -> bool:
        """Whether the backend can serve (attempts a lazy load once)."""
        try:
            self.load()
            return True
        except SporeBackendUnavailable:
            return False

    @staticmethod
    def _question_from(messages: list[ChatMessage]) -> str:
        """Last user message, prefixed by any system context.

        System messages carry live context (e.g. a tool's result); dropping
        them would make the model honestly answer "I don't know" about data it
        was never shown.
        """
        last_user = next((m for m in reversed(messages) if m.role == "user"), None)
        question = message_text(last_user.content) if last_user else ""
        systems = [message_text(m.content) for m in messages if m.role == "system" and m.content]
        if systems:
            return "\n\n".join([*systems, question])
        return question

    def generate(
        self,
        messages: list[ChatMessage],
        max_tokens: int | None = None,
        temperature: float | None = None,
    ) -> BackendResult:
        question = self._question_from(messages)

        if self._ask_fn is not None:
            answer = self._ask_fn(question)
        else:
            self.load()
            limit = max_tokens if max_tokens is not None else self.max_new_tokens
            answer = self._ask_one(
                self._model,
                self._tokenizer,
                self._kv,
                self._corpus_len,
                self._torch_device,
                question,
                limit,
                strict_prompt=self.strict,
            )

        unsure = _is_unsure(answer)
        return BackendResult(
            content="" if unsure else answer,
            confidence=0.1 if unsure else None,
            unsure=unsure,
            model_id=self.model_id,
            completion_tokens=len(answer.split()),
        )
