"""Local backend selection.

Picks the local backend at startup by priority: a spore-backed model when
configured and loadable, else the general llama-server backend when configured,
else the stub — so the host always boots, degrading honestly instead of crashing.
"""

from __future__ import annotations

import logging
import os

from ..standby import is_server
from .base import Backend, BackendResult, ChatMessage
from .llama_server import build_general_backend
from .local_switch import build_switch_backend
from .spore import SporeBackend, SporeBackendUnavailable
from .stub import StubBackend

log = logging.getLogger("daimon-host")


class NoLocalBackend:
    """El servidor sin PC: no hay modelo local. Si la nube no contesta, el turno falla y lo dice.

    El de mentira (`StubBackend`) contestaba un eco de la pregunta, guardado como si fuera una respuesta.
    """

    name = "none"
    model_id = "sin-modelo-local"

    def generate(self, messages: list[ChatMessage], **_: object) -> BackendResult:
        raise RuntimeError("en el servidor no hay modelo local")


def build_local_backend() -> tuple[Backend, str]:
    """Return (backend, status) by priority: spore → general → stub.

    The knowledge-spore backend is strictly opt-in via DAIMON_SPORE_PATH; with no
    spores configured the host serves whatever llama-server has loaded (see
    `llama_server.DEFAULT_LLAMA_MODEL`), degrading to the stub.

    Env:
        DAIMON_SPORE_PATH: path(s) to `.spore` files (enables the spore backend).
            Can be semicolon-separated or comma-separated for multiple spores.
        DAIMON_MODEL: base model id for the spore backend.
        DAIMON_PARASITCORTEX_ROOT: repo root for the KI pipeline.
        DAIMON_LLM_BASE_URL: llama-server OpenAI base (enables general backend).
        DAIMON_LLM_PROVIDER: `llama-server` (default) or `ollama`, the provider
            active at startup (see `local_switch`).
        DAIMON_OLLAMA_MODEL: the Ollama tag active at startup with `ollama`.
    """
    if is_server():
        return NoLocalBackend(), "sin modelo local (servidor)"

    spore_path = os.environ.get("DAIMON_SPORE_PATH")

    if spore_path:
        model = os.environ.get("DAIMON_MODEL", "Qwen/Qwen2.5-Coder-1.5B")
        parasitcortex_root = os.environ.get("DAIMON_PARASITCORTEX_ROOT")
        paths = [p.strip() for p in spore_path.replace(",", ";").split(";") if p.strip()]

        backend = SporeBackend(paths, model, parasitcortex_root=parasitcortex_root)
        try:
            backend.load()
            return backend, f"spore ({backend.model_id})"
        except SporeBackendUnavailable as exc:
            log.warning("spore backend unavailable, trying general: %s", exc)

    try:
        local = build_switch_backend(build_general_backend())
    except ValueError as exc:
        log.warning("local model misconfigured, using the stub: %s", exc)
        return StubBackend(), f"stub ({exc})"
    if local is not None:
        from .. import local_model
        from . import code_engine

        local_model.register(local)
        # Mellum para programar, si hay perfil de código (backends/code_engine.py).
        code_engine.configure(local)
        helper_url = os.environ.get("DAIMON_HELPER_BASE_URL", "").strip()
        if helper_url and os.environ.get("DAIMON_LOCAL_TEAM") == "1":
            from .local_team import LocalTeamBackend, build_helper

            team = LocalTeamBackend(local, build_helper(helper_url))
            return team, team.status_line()
        return local, local.status_line()

    return StubBackend(), "stub (no DAIMON_SPORE_PATH / DAIMON_LLM_BASE_URL / DAIMON_LLM_PROVIDER=ollama set)"
