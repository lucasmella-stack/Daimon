"""`GET /v1/system/health`: CPU, RAM y GPU en vivo, sólo lectura.

Lo consulta el panel "Salud del equipo" de la barra lateral del Cerebro. El
muestreo vive en `system_health.py`; acá sólo se monta la ruta.
"""

from __future__ import annotations

from fastapi import APIRouter

from ..system_health import SystemHealthSampler


def build_system_router(sampler: SystemHealthSampler | None = None) -> APIRouter:
    """El sampler es inyectable para que los tests no lean la máquina real."""
    router = APIRouter()
    system = sampler or SystemHealthSampler()

    @router.get("/v1/system/health")
    def system_health() -> dict[str, object]:
        return system.snapshot()

    return router
