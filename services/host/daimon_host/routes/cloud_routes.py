"""Cloud provider endpoints: estado, modelos del proveedor, presets y PUT.

El PUT persiste en host.json y cambia el backend vivo del estado compartido,
así el próximo turno de chat ya usa el proveedor nuevo sin reiniciar.
"""

from __future__ import annotations

from fastapi import APIRouter

from ..app_state import AppState
from ..backends import build_cloud_backend
from ..cloud_models import clear_cache as clear_cloud_models
from ..cloud_models import provider_models
from ..config import save_config
from ..presets import _PROVIDER_PRESETS
from ..provider_config import (
    _cloud_backend_from_config,
    _cloud_config_from_update,
    _cloud_status,
)
from ..schemas import CloudProviderUpdate


def build_cloud_router(state: AppState) -> APIRouter:
    """Wire `/v1/cloud`, `/v1/cloud/models` and `/v1/providers/presets`."""
    router = APIRouter()

    @router.get("/v1/cloud")
    def get_cloud_provider() -> dict:
        return _cloud_status(state.cloud_backend, state.config())

    @router.get("/v1/cloud/models")
    def get_cloud_models(refresh: bool = False) -> dict:
        """Los modelos que ofrece el proveedor de la nube activo, pedidos a su API.

        `free_elsewhere`: los gratis de las otras conexiones, que el selector ofrece siempre.
        """
        listed = provider_models(state.cloud_backend, refresh=refresh)
        store = state.provider_connections
        if store is None:
            return listed
        return store.selector_catalog(listed, getattr(state.cloud_backend, "model_id", None))

    @router.get("/v1/providers/presets")
    def get_provider_presets() -> dict[str, dict[str, str]]:
        """Provider -> endpoint/default-model map for the shell.

        Single source of truth: the shell derives base URL and default model
        from here instead of duplicating the preset table client-side.

        Returns:
            Mapping of provider name to ``{"base_url", "model"}``.
        """
        return {
            provider: {"base_url": preset["base_url"], "model": preset["model"]}
            for provider, preset in _PROVIDER_PRESETS.items()
        }

    @router.put("/v1/cloud")
    def put_cloud_provider(update: CloudProviderUpdate) -> dict:
        cfg = state.config()
        cfg.cloud = _cloud_config_from_update(update)
        state.cloud_backend = _cloud_backend_from_config(cfg.cloud) if cfg.cloud else build_cloud_backend()
        # Otro proveedor u otra key pueden ver otros modelos: se vuelve a preguntar.
        clear_cloud_models()
        save_config(cfg, state.config_path)
        return _cloud_status(state.cloud_backend, cfg)

    return router
