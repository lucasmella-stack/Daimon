"""Corridas de computadora que la pantallita sigue en vivo: eventos, confirmaciones y la cruz.

La pantallita le pide a Daimon que arregle algo que señaló («arreglá esto»); el trabajo lo hace una
sesión de Hablationx (ve la pantalla por el portal, actúa con las manos reales y dibuja su cursor) y
esta ruta la traduce a los eventos cortos que la pantallita ya sabe contar: `plan`/`step`, `confirm`,
`done`, `error` y `cloud`. Antes la hacía un agente propio que capturaba con `mss` (sin Wayland) y
sólo leía los controles de la ventana del frente (17/12).

Una corrida a la vez: son las mismas manos y la misma pantalla.
"""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ..hablationx.follow import TERMINAL as _TERMINAL
from ..hablationx.follow import follow

logger = logging.getLogger(__name__)

_LEVELS = {"confirm_each", "plan_then_act", "act_silently"}


class ComputerRunCreate(BaseModel):
    goal: str = Field(min_length=1, max_length=4_000)
    level: str = "plan_then_act"
    # Lo que mandaba el agente viejo: se aceptan para no romper a quien los mande, Hablationx mira solo.
    image_b64: str | None = Field(default=None, max_length=12_000_000)
    image_origin: tuple[int, int] | None = None
    pointer: tuple[int, int] | None = None


class ComputerRunConfirm(BaseModel):
    ok: bool


@dataclass
class _Run:
    events: asyncio.Queue[dict[str, Any]] = field(default_factory=asyncio.Queue)
    session: Any = None
    pump: asyncio.Task[Any] | None = None
    confirm_id: str | None = None
    over: bool = False


def _session_body(request: ComputerRunCreate) -> Any:
    from ..hablationx.routes import SessionCreate

    level = request.level if request.level in _LEVELS else "plan_then_act"
    return SessionCreate(goal=request.goal, level=level)


def _default_cloud_model(connections: Any) -> str | None:
    """El modelo de nube al que va la imagen de la pantalla, o None si se mira en local."""
    from ..agents.endpoints import resolve_agent_endpoint, resolve_vision_endpoint

    vision = resolve_vision_endpoint(connections)
    if vision == resolve_agent_endpoint("local"):
        return None
    return str(getattr(vision, "model", "") or "nube")


def build_computer_runs_router(
    *,
    connections: Any,
    manager: Any,
    cloud_model: Callable[[], str | None] | None = None,
) -> APIRouter:
    """Las rutas de las corridas; `manager` es el de Hablationx (compartido con `/v1/hablationx`)."""
    router = APIRouter()
    runs: dict[str, _Run] = {}

    def which_cloud() -> str | None:
        if cloud_model is not None:
            return cloud_model()
        try:
            return _default_cloud_model(connections)
        except Exception as exc:  # noqa: BLE001 - el aviso de nube no frena la corrida
            logger.warning("no pude saber si la vista va a la nube: %s", exc)
            return None

    async def emit(run: _Run, event: dict[str, Any]) -> None:
        if run.over:
            return
        if event.get("kind") in _TERMINAL:
            run.over = True
        await run.events.put(event)

    async def pump(run: _Run) -> None:
        """Cuenta la sesión de Hablationx en la pantallita; `follow` la cierra al terminar."""

        async def on_event(event: dict[str, Any]) -> None:
            if event["kind"] == "confirm":
                run.confirm_id = event.pop("id", None)
            else:
                event.pop("id", None)
            event.pop("stopped", None)
            await emit(run, event)

        try:
            await follow(run.session, on_event)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - la corrida termina con su motivo, no colgada
            logger.warning("la corrida de computadora falló: %s", exc)
            await emit(run, {"kind": "error", "text": str(exc)})

    @router.post("/v1/computer/runs", status_code=201)
    async def start_run(request: ComputerRunCreate) -> dict[str, str]:
        if any(not run.over for run in runs.values()):
            raise HTTPException(status_code=409, detail="Ya estoy haciendo otra cosa: cortala con la cruz o esperá.")
        run_id = f"comp_{uuid.uuid4().hex[:12]}"
        run = runs[run_id] = _Run()
        model = which_cloud()
        if model:
            await emit(run, {"kind": "cloud", "text": "", "model": model})
        try:
            run.session = await manager.create(_session_body(request))
        except Exception as exc:  # noqa: BLE001 - la pantallita cuenta por qué no arrancó
            logger.warning("la corrida %s no pudo abrir Hablationx: %s", run_id, exc)
            detail = getattr(exc, "detail", None) or str(exc) or "No pude abrir la pantalla."
            await emit(run, {"kind": "error", "text": f"No pude empezar: {detail}"})
            return {"run_id": run_id}
        run.pump = asyncio.create_task(pump(run))
        return {"run_id": run_id}

    @router.get("/v1/computer/runs/{run_id}/events")
    async def run_events(run_id: str) -> StreamingResponse:
        run = _get(runs, run_id)

        async def stream() -> AsyncIterator[str]:
            while True:
                event = await run.events.get()
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                if event.get("kind") in _TERMINAL:
                    return

        return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-store"})

    @router.post("/v1/computer/runs/{run_id}/confirm")
    async def run_confirm(run_id: str, body: ComputerRunConfirm) -> dict[str, bool]:
        run = _get(runs, run_id)
        if run.session is None or run.over or not await run.session.resolve_confirm(body.ok, run.confirm_id):
            raise HTTPException(status_code=409, detail="No hay nada esperando un sí o un no.")
        run.confirm_id = None
        return {"ok": body.ok}

    @router.post("/v1/computer/runs/{run_id}/stop")
    async def run_stop(run_id: str) -> dict[str, bool]:
        run = _get(runs, run_id)
        await emit(run, {"kind": "done", "text": "Paré."})
        if run.pump is not None and not run.pump.done():
            # Al cortarse, la bomba cierra la sesión de Hablationx (su `finally`).
            run.pump.cancel()
            await asyncio.gather(run.pump, return_exceptions=True)
        return {"stopped": True}

    return router


def _get(runs: dict[str, _Run], run_id: str) -> _Run:
    run = runs.get(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="No existe esa corrida.")
    return run
