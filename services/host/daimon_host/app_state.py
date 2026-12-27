"""Shared mutable state for the host app.

`create_app` used to hold everything in closures; the route modules now share
this explicit state object instead. Fields are mutable on purpose: PUT
/v1/cloud swaps `cloud_backend` and POST /v1/spores/active can replace the local backend — every reader must see
the new instance on the next request, exactly like the old `nonlocal`s did.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .backends import Backend
from .config import HostConfig, load_config
from .provider_connections import ProviderConnectionStore
from .tools import ToolRegistry
from .vision_captioner import VisionCaptioner


@dataclass
class AppState:
    """Backends, helpers and config location shared by all routes."""

    local: Backend
    backend_status: str
    cloud_backend: Backend | None
    # Local CPU-only image captioner (Qwen3-VL-2B) -- gives daimon-x/R real
    # vision without cloud. None if disabled/not configured; callers must
    # degrade gracefully (see vision_captioner.py, chat_routes.py).
    vision_captioner: VisionCaptioner | None
    # SporeRouter | None — typed loosely because cre-allucination is optional.
    auto_router: Any
    tools: ToolRegistry
    config_path: Path | None
    # Registro de conexiones de proveedor. El agente nativo resuelve su endpoint
    # desde acá; None cuando el perfil no monta el módulo cloud.
    provider_connections: ProviderConnectionStore | None = None
    # Motor RAG de Proyectos (MonkeyGrab). None cuando el perfil no monta el
    # módulo projects; el turno RAG del chat lo comprueba antes de usarlo.
    rag_engine: Any = None

    def config(self) -> HostConfig:
        """Re-read persisted config so routes always see the latest saved state."""
        return load_config(self.config_path)
