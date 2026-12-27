"""GET /v1/reasoning/variants: qué niveles de razonamiento tiene un modelo.

El selector de esfuerzo del shell pregunta acá en vez de tener su propia lista:
así muestra lo que el modelo tiene de verdad (ver `reasoning_variants`).
"""

from __future__ import annotations

from fastapi import APIRouter, Query

from ..app_state import AppState
from ..escalation import _cloud_model_override
from ..presets import _CLOUD_PROVIDER_MODEL_IDS
from ..reasoning_variants import reasoning_spec


def _provider_for(state: AppState, model: str) -> tuple[str | None, str]:
    """El proveedor que atendería ese modelo, y el id con el que lo atendería.

    Primero la nube configurada (si el modelo es suyo, incluidos sus alias, ej.
    deepseek-chat → deepseek-v4-pro); si no, el proveedor que lo lista en los
    presets. Un modelo local no tiene proveedor de nube: sin variantes.
    """
    backend = state.cloud_backend
    provider = getattr(backend, "provider_id", None)
    if backend is not None and provider:
        override = _cloud_model_override(model, provider, backend)
        if override or model == getattr(backend, "model_id", None):
            return provider, override or model
    for candidate, models in _CLOUD_PROVIDER_MODEL_IDS.items():
        if model in models:
            return candidate, _cloud_model_override(model, candidate) or model
    return None, model


def build_reasoning_router(state: AppState) -> APIRouter:
    router = APIRouter()

    @router.get("/v1/reasoning/variants")
    def reasoning_variants(model: str = Query(min_length=1, max_length=120)) -> dict:
        provider, served = _provider_for(state, model)
        spec = reasoning_spec(provider, served)
        return {
            "model": model,
            "provider": provider,
            "variants": spec.variants,
            "source": spec.source,
        }

    return router
