"""The local model, served by llama-server or by Ollama, never both at once.

The Local selector lists the llama-server model and every chat-capable Ollama
model. Only one of them holds memory at a time: with 8 GB of VRAM, the
llama-server model (~5.7 GB) and an Ollama model do not fit together, and
Ollama spilling to CPU can starve llama-server's own buffers. Picking a model
of the other provider is a *switch*: Daimon stops its own llama-server through
the launcher, or unloads Ollama, before the other one loads.

The rest of the host sees one backend, `LocalSwitchBackend`, which delegates to
the active target. A request that names another local model is answered by the
active one and marked with `requested_model_id`, the same honest mismatch
llama-server already produces when it serves a different GGUF: a pinned
reference never evicts the model someone else is using.
"""

from __future__ import annotations

import logging
import os
import socket
import subprocess
import threading
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx

from ..procesos import launcher, quiet
from .base import BackendResult, ChatMessage
from .llama_server import LlamaServerBackend
from .ollama import OllamaBackend, OllamaClient, daimon_id, is_ollama_id, tag_of

log = logging.getLogger("daimon-host")

LLAMA = "llama-server"
OLLAMA = "ollama"
PROVIDERS = (LLAMA, OLLAMA)
LOCAL_REF = "local"

REPO_ROOT = Path(__file__).resolve().parents[4]


def repo_root() -> Path:
    """El clon cuyo lanzador manda sobre el `llm` (`DAIMON_REPO_ROOT` si el host corre desde otro)."""
    raw = os.environ.get("DAIMON_REPO_ROOT", "").strip()
    return Path(raw) if raw else REPO_ROOT


def selection_file() -> Path:
    raw = os.environ.get("DAIMON_LOCAL_SELECTION_FILE", "").strip()
    return Path(raw) if raw else repo_root() / ".daimon-runtime" / "local-selection.env"


def read_selection(path: Path | None = None) -> dict[str, str]:
    """The last selection persisted by the host (`KEY=value` lines)."""
    target = path or selection_file()
    try:
        lines = target.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return {}  # todavía no se eligió ninguno
    except OSError:
        log.warning("no se pudo leer qué modelo local estaba elegido (%s)", target, exc_info=True)
        return {}
    values = {}
    for line in lines:
        key, sep, value = line.strip().partition("=")
        if sep and key in {"DAIMON_LLM_PROVIDER", "DAIMON_OLLAMA_MODEL"}:
            values[key] = value.strip().strip("'\"")
    return values


def write_selection(provider: str, ollama_tag: str | None, path: Path | None = None) -> None:
    target = path or selection_file()
    target.parent.mkdir(parents=True, exist_ok=True)
    lines = [
        "# Escrito por el host al elegir modelo local en el selector. No editar a mano:",
        "# lo manual va en local-model.env, y el entorno gana a los dos.",
        f"DAIMON_LLM_PROVIDER={provider}",
    ]
    if ollama_tag:
        lines.append(f"DAIMON_OLLAMA_MODEL={ollama_tag}")
    target.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _port_open(base_url: str) -> bool:
    url = urlsplit(base_url)
    try:
        with socket.create_connection((url.hostname or "127.0.0.1", url.port or 80), timeout=0.5):
            return True
    except OSError:
        return False


class LlamaServiceControl:
    """Stops and starts the `llm` service through the launcher, never by itself.

    The launcher already knows which processes are Daimon's (`pids_of llm`) and
    only kills those, so a llama-server someone started by hand, or a test's,
    stays alive. `DAIMON_SERVICES=llm` limits `up`/`down` to that one service.
    """

    def __init__(self, base_url: str, *, run: Callable[[list[str], dict], int] | None = None) -> None:
        self.base_url = base_url
        self._run = run or self._subprocess

    @staticmethod
    def _subprocess(argv: list[str], env: dict) -> int:
        return subprocess.run(  # noqa: S603 - argv is the repo's own launcher
            argv,
            env=env,
            cwd=repo_root(),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=600,
            check=False,
            **quiet(),
        ).returncode

    def _launcher(self, action: str, provider: str, config: Path | None = None) -> int:
        env = {**os.environ, "DAIMON_SERVICES": "llm", "DAIMON_LLM_PROVIDER": provider}
        if config is not None:
            # Otro perfil del mismo `llm` (el modelo de código, ver backends/code_engine.py).
            env["DAIMON_LOCAL_MODEL_CONFIG"] = str(config)
        return self._run(launcher(action, root=repo_root()), env)

    def running(self) -> bool:
        return _port_open(self.base_url)

    def stop(self, timeout: float = 30.0) -> str | None:
        """Stop Daimon's llama-server. Returns why it could not, or None."""
        if not self.running():
            return None
        self._launcher("down", LLAMA)
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if not self.running():
                return None
            time.sleep(0.5)
        return (
            f"{self.base_url} sigue ocupado por un llama-server que no arrancó Daimon; "
            "hay que pararlo a mano para usar un modelo de Ollama"
        )

    def start(self, timeout: float = 300.0, config: Path | None = None) -> str | None:
        """Start llama-server (with `config` instead of `local-model.env`) and wait until it has loaded."""
        self._launcher("up", LLAMA, config)
        health = self.base_url.removesuffix("/v1").rstrip("/") + "/health"
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                if httpx.get(health, timeout=2.0).status_code == 200:
                    return None
            except httpx.HTTPError:
                pass  # todavía está cargando; si no llega a tiempo, lo dice el final
            time.sleep(1.0)
        return f"llama-server no quedó listo en {int(timeout)} s (ver .daimon-runtime/llm.log)"


@dataclass
class SwitchState:
    state: str = "idle"  # idle | switching | failed
    from_id: str | None = None
    to_id: str | None = None
    reason: str | None = None
    unloaded: tuple[str, ...] = ()

    def public(self) -> dict:
        return {
            "state": self.state,
            "from": self.from_id,
            "to": self.to_id,
            "reason": self.reason,
            "unloaded": list(self.unloaded),
        }


class LocalSwitchError(RuntimeError):
    """Raised while a switch is in progress: no request goes to a half-stopped provider."""


class LocalSwitchBackend:
    """The one local backend the host sees: the active llama-server or Ollama model."""

    def __init__(
        self,
        llama: LlamaServerBackend | None,
        *,
        provider: str = LLAMA,
        ollama_tag: str | None = None,
        ollama: OllamaClient | None = None,
        control: LlamaServiceControl | None = None,
        persist: bool = True,
    ) -> None:
        if provider not in PROVIDERS:
            raise ValueError(f"DAIMON_LLM_PROVIDER desconocido: {provider!r}")
        if provider == OLLAMA and not ollama_tag:
            raise ValueError("DAIMON_LLM_PROVIDER=ollama necesita DAIMON_OLLAMA_MODEL")
        if provider == LLAMA and llama is None:
            raise ValueError("llama-server sin DAIMON_LLM_BASE_URL")
        self.llama = llama
        self.ollama = ollama or OllamaClient()
        self.control = control or (LlamaServiceControl(llama.base_url) if llama is not None else None)
        self.persist = persist
        self._ollama_backends: dict[str, OllamaBackend] = {}
        self._lock = threading.Lock()
        self.switch = SwitchState()
        self.provider = provider
        self._active: Any = self._ollama_backend(ollama_tag or "") if provider == OLLAMA else llama

    # -- lo que el resto del host usa -------------------------------------------------

    @property
    def active(self):
        return self._active

    @property
    def name(self) -> str:
        return self._active.name

    @property
    def model_id(self) -> str:
        return self._active.model_id

    @property
    def model(self) -> str:
        return self._active.model

    @property
    def base_url(self) -> str:
        return self._active.base_url

    @property
    def timeout(self) -> float:
        return self._active.timeout

    @property
    def supports_vision(self) -> bool:
        return bool(getattr(self._active, "supports_vision", False))

    def status_line(self) -> str:
        return f"general ({self.model_id} @ {self.name})"

    def _ready_target(self):
        if self.switch.state == "switching":
            raise LocalSwitchError(f"cambiando de modelo local a {self.switch.to_id}")
        return self._active

    def _mark(self, result: BackendResult, requested: str | None) -> BackendResult:
        if requested and requested not in {LOCAL_REF, result.model_id} and result.requested_model_id is None:
            other_provider = is_ollama_id(requested) != (self.provider == OLLAMA)
            same_ollama = self.provider == OLLAMA and is_ollama_id(requested) and requested != result.model_id
            if other_provider or same_ollama:
                return replace(result, requested_model_id=requested)
        return result

    def generate(
        self, messages: list[ChatMessage], max_tokens=None, temperature=None, extra_body: dict | None = None
    ) -> BackendResult:
        return self._ready_target().generate(
            messages, max_tokens=max_tokens, temperature=temperature, extra_body=extra_body
        )

    def generate_for_model(
        self, messages, model=None, max_tokens=None, temperature=None, extra_body: dict | None = None
    ) -> BackendResult:
        target = self._ready_target()
        wire = None if (model in {None, LOCAL_REF} or is_ollama_id(model)) else model
        result = target.generate_for_model(
            messages,
            wire if self.provider == LLAMA else None,
            max_tokens=max_tokens,
            temperature=temperature,
            extra_body=extra_body,
        )
        return self._mark(result, model)

    def generate_stream(self, messages, model=None, max_tokens=None, temperature=None) -> Iterator[str]:
        target = self._ready_target()
        wire = None if (model in {None, LOCAL_REF} or is_ollama_id(model)) else model
        result = yield from target.generate_stream(
            messages, wire if self.provider == LLAMA else None, max_tokens=max_tokens, temperature=temperature
        )
        return self._mark(result, model)

    def raw_endpoint(self) -> tuple[str, dict[str, str]]:
        return self._ready_target().raw_endpoint()

    def adapt_raw_payload(self, body: dict) -> dict:
        target = self._ready_target()
        adapt = getattr(target, "adapt_raw_payload", None)
        return adapt(body) if callable(adapt) else {**body, "model": target.model}

    def context_tokens(self) -> int | None:
        if self.provider == OLLAMA:
            return self._active.context_tokens(load=True)
        try:
            value = int(os.environ.get("DAIMON_CTX", "") or 0)
        except ValueError:
            value = 0
        return value or None

    def served_status(self) -> dict:
        status = (
            dict(self._active.served_status())
            if callable(getattr(self._active, "served_status", None))
            else {"ready": True, "served": self.model_id}
        )
        status["provider"] = self.provider
        status["switch"] = self.switch.public()
        if self.switch.state == "switching":
            status["ready"] = False
        return status

    # -- catálogo ---------------------------------------------------------------------

    def _ollama_backend(self, tag: str) -> OllamaBackend:
        wire = tag_of(tag)
        backend = self._ollama_backends.get(wire)
        if backend is None:
            backend = self._ollama_backends[wire] = OllamaBackend(wire, client=self.ollama)
        return backend

    def _ollama_allowlist(self) -> set[str] | None:
        raw = os.environ.get("DAIMON_OLLAMA_MODELS", "").strip()
        if not raw:
            return None
        return {tag_of(t) for t in raw.replace(";", ",").split(",") if t.strip()}

    def local_models(self) -> list[dict]:
        """Every local model the selector can offer, the active one marked."""
        models: list[dict] = []
        if self.llama is not None:
            llama_up = bool(self.control and self.control.running()) if self.provider == OLLAMA else None
            served = self.llama.served_status() if self.provider == LLAMA else {"ready": False, "served": None}
            models.append(
                {
                    "id": self.llama.model_id,
                    "label": served.get("served") or self.llama.model_id,
                    "provider": LLAMA,
                    "active": self.provider == LLAMA,
                    "ready": bool(served.get("ready")),
                    "loaded": bool(served.get("ready")) if self.provider == LLAMA else bool(llama_up),
                    "vision": self.llama.supports_vision if self.provider == LLAMA and served.get("ready") else None,
                    "context": self.context_tokens() if self.provider == LLAMA else None,
                    "size_bytes": None,
                    "size_vram_bytes": None,
                    "family": None,
                }
            )
        allow = self._ollama_allowlist()
        loaded = {m["name"]: m for m in self.ollama.ps()}
        for entry in self.ollama.tags():
            tag = entry["name"]
            if allow is not None and tag not in allow:
                continue
            show = self.ollama.show(tag, entry.get("digest"))
            caps = [str(c) for c in show.get("capabilities") or []]
            if "completion" not in caps:
                continue  # embeddings (nomic-embed-text…) no son modelos de chat
            ps = loaded.get(tag)
            details = entry.get("details") or {}
            models.append(
                {
                    "id": daimon_id(tag),
                    "label": tag,
                    "provider": OLLAMA,
                    "active": self.provider == OLLAMA and self._active.tag == tag,
                    "ready": True,
                    "loaded": ps is not None,
                    "vision": "vision" in caps,
                    "context": int(ps["context_length"]) if ps and ps.get("context_length") else None,
                    "size_bytes": int(ps["size"]) if ps else int(entry.get("size") or 0),
                    "size_vram_bytes": int(ps.get("size_vram") or 0) if ps else None,
                    "family": details.get("family"),
                }
            )
        return models

    # -- el cambio ----------------------------------------------------------------------

    def select(self, model_id: str, *, wait: bool = False) -> dict:
        """Make `model_id` the active local model. Runs in the background unless `wait`."""
        with self._lock:
            if self.switch.state == "switching":
                raise LocalSwitchError(f"ya hay un cambio en curso hacia {self.switch.to_id}")
            target_provider = OLLAMA if is_ollama_id(model_id) else LLAMA
            if target_provider == OLLAMA and nucleo_on():
                # Con el núcleo, el `llm` es Mellum: cambiar a Ollama lo apagaba y el control esperaba
                # en vano a que se liberara el puerto del núcleo (/optimus, 12/11/2026).
                raise ValueError(
                    "con el núcleo local prendido la charla es Gemma E2B y la placa es de Mellum: "
                    "para usar Ollama, apagá DAIMON_LOCAL_NUCLEO"
                )
            if target_provider == LLAMA:
                if self.llama is None:
                    raise ValueError("no hay llama-server configurado (DAIMON_LLM_BASE_URL)")
                if model_id not in {self.llama.model_id, LLAMA, LOCAL_REF}:
                    raise ValueError(f"{model_id!r} no es un modelo local de Daimon")
            else:
                tag = tag_of(model_id)
                if not any(m.get("name") == tag for m in self.ollama.tags()):
                    raise ValueError(f"{tag} no está instalado en Ollama: ollama pull {tag}")
            to_id = self.llama.model_id if self.llama is not None and target_provider == LLAMA else daimon_id(model_id)
            if to_id == self.model_id and self.switch.state != "failed":
                return self.switch.public()
            self.switch = SwitchState("switching", self.model_id, to_id)
        if wait:
            self._run_switch(target_provider, to_id)
        else:
            threading.Thread(
                target=self._run_switch, args=(target_provider, to_id), name="local-switch", daemon=True
            ).start()
        return self.switch.public()

    def _run_switch(self, provider: str, to_id: str) -> None:
        try:
            unloaded = self._free_memory(provider)
            if provider == OLLAMA:
                backend = self._ollama_backend(to_id)
                if not backend.warm():
                    raise RuntimeError(f"Ollama no pudo cargar {backend.tag}")
                self._active, self.provider = backend, OLLAMA
            else:
                reason = self.control.start() if self.control else "sin control del servicio llm"
                if reason:
                    raise RuntimeError(reason)
                self._active, self.provider = self.llama, LLAMA
            if self.persist:
                write_selection(self.provider, self._active.tag if self.provider == OLLAMA else None)
            self.switch = SwitchState("idle", self.switch.from_id, to_id, None, unloaded)
            log.info("modelo local: ahora %s", to_id)
        except Exception as exc:  # noqa: BLE001 - el motivo es lo que ve la persona
            log.warning("modelo local: el cambio a %s falló: %s", to_id, exc)
            self.switch = SwitchState("failed", self.switch.from_id, to_id, str(exc))

    def _free_memory(self, provider: str) -> tuple[str, ...]:
        """Leave no chat model in memory before loading the next one."""
        loaded = tuple(m["name"] for m in self.ollama.ps())
        if provider == OLLAMA and self.control is not None:
            reason = self.control.stop()
            if reason:
                raise RuntimeError(reason)
        # Con Ollama de destino también sale su modelo anterior: uno solo en memoria.
        for tag in loaded:
            self.ollama.unload(tag)
        return loaded


def nucleo_on() -> bool:
    """El núcleo local está prendido (`DAIMON_LOCAL_NUCLEO=1`, docs/guides/vision-chica.md)."""
    return os.environ.get("DAIMON_LOCAL_NUCLEO", "").strip() == "1"


def build_switch_backend(llama: LlamaServerBackend | None) -> LocalSwitchBackend | None:
    """The switch from env + the persisted selection, or None when there is no local model at all."""
    persisted = read_selection()
    provider = (os.environ.get("DAIMON_LLM_PROVIDER") or persisted.get("DAIMON_LLM_PROVIDER") or LLAMA).strip()
    tag = (os.environ.get("DAIMON_OLLAMA_MODEL") or persisted.get("DAIMON_OLLAMA_MODEL") or "").strip() or None
    if provider == LLAMA and llama is None:
        return None
    return LocalSwitchBackend(llama, provider=provider, ollama_tag=tag)
