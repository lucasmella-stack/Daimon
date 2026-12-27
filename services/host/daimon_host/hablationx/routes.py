"""Rutas HTTP de Hablationx en el host de Daimon.

Se consumen por SSE (host-rs reenvía HTTP pero no WebSockets): el shell abre una sesión, escucha
`/events` y manda texto, audio del micrófono, confirmaciones, velocidad y stop. La vista previa
de pantalla se pide por `/frame` (JPEG) para no meter base64 en cada evento.
"""

from __future__ import annotations

import base64
import binascii
import json
from collections.abc import AsyncIterator, Callable
from typing import Any, Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field

from .audio import Transcriber
from .manager import HablationxManager
from .policy import default_snapshot_provider
from .session import SessionConfig
from .support import TERMINAL_EVENTS

MAX_AUDIO_BYTES = 8 * 1024 * 1024


ModelSpeed = Literal["default", "fastest"]
ActionSpeed = Literal["deliberate", "balanced", "fast"]
ActLevelName = Literal["confirm_each", "plan_then_act", "act_silently"]


class SessionCreate(BaseModel):
    """Pedido de sesión nueva; los defaults coinciden con `SessionConfig`."""

    goal: str | None = Field(default=None, max_length=4_000)
    model_speed: ModelSpeed = "default"
    action_speed: ActionSpeed = "balanced"
    level: ActLevelName = "plan_then_act"
    max_fps: float = Field(default=12.0, ge=1, le=30)
    max_width: int = Field(default=1280, ge=320, le=3840)
    # Color de ojos del Daimon de la persona (#rrggbb): los circuitos del cursor.
    accent: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    jpeg_quality: int = Field(default=82, ge=30, le=95)
    max_turns: int = Field(default=30, ge=1, le=200)
    # El modelo elegido en el chat: «local» o «connection:<id>[/<modelo>]». Nada = la vista configurada.
    model: str | None = Field(default=None, max_length=300)


class SayBody(BaseModel):
    text: str = Field(min_length=1, max_length=4_000)
    interrupt: bool = True


class AudioBody(BaseModel):
    pcm_b64: str = Field(max_length=MAX_AUDIO_BYTES * 2)
    sample_rate: int = Field(default=16000, ge=8000, le=48000)


class ConfirmBody(BaseModel):
    ok: bool
    id: str | None = Field(default=None, max_length=64)


class SpeedBody(BaseModel):
    model_speed: ModelSpeed | None = None
    action_speed: ActionSpeed | None = None


def build_hablationx_router(
    *,
    connections: Any = None,
    model_factory: Callable[[SessionConfig], Any] | None = None,
    source_factory: Callable[[Any], Any] | None = None,
    hands_factory: Callable[[Any], Any] | None = None,
    overlay_factory: Callable[[], Any] | None = None,
    transcriber_factory: Callable[[], Transcriber] | None = None,
    manager: HablationxManager | None = None,
) -> APIRouter:
    """Las rutas de Hablationx; `manager` se pasa cuando otro router comparte las sesiones (las corridas)."""
    router = APIRouter(prefix="/v1/hablationx", tags=["hablationx"])
    manager = manager or HablationxManager(
        connections=connections,
        model_factory=model_factory,
        source_factory=source_factory,
        hands_factory=hands_factory,
        overlay_factory=overlay_factory,
        transcriber_factory=transcriber_factory,
        snapshot_provider=default_snapshot_provider,
    )

    @router.get("/health")
    async def health() -> dict[str, Any]:
        manager._prune()
        return {
            "ok": True,
            "framework": "hablationx",
            "active_sessions": len([s for s in manager.sessions.values() if not s.closed]),
        }

    @router.post("/sessions", status_code=201)
    async def create_session(body: SessionCreate) -> dict[str, Any]:
        session = await manager.create(body)
        return {"session_id": session.id, "config": session.config.as_dict()}

    @router.get("/sessions/{session_id}")
    async def session_status(session_id: str) -> dict[str, Any]:
        return manager.get(session_id).status()

    @router.get("/sessions/{session_id}/metrics")
    async def session_metrics(session_id: str) -> dict[str, Any]:
        return manager.get(session_id).status()["metrics"]

    @router.get("/sessions/{session_id}/evidence")
    async def session_evidence(session_id: str) -> dict[str, Any]:
        return {"records": manager.get(session_id).evidence()}

    @router.get("/sessions/{session_id}/frame")
    async def session_frame(session_id: str) -> Response:
        session = manager.get(session_id)
        frame = session.latest_frame()
        if frame is None or frame.primary is None or not frame.primary.jpeg_b64:
            raise HTTPException(status_code=404, detail="Todavía no hay ningún cuadro.")
        shot = frame.primary
        image = base64.b64decode(shot.jpeg_b64)
        return Response(
            content=image,
            media_type="image/jpeg",
            headers={
                "Cache-Control": "no-store",
                "X-Frame-Ts": f"{frame.ts:.3f}",
                "X-Frame-Digest": frame.digest,
                "X-Image-Size": f"{shot.image_w}x{shot.image_h}",
            },
        )

    @router.get("/sessions/{session_id}/events")
    async def session_events(session_id: str) -> StreamingResponse:
        session = manager.get(session_id)

        async def stream() -> AsyncIterator[str]:
            history, queue = session.events.subscribe()
            try:
                for event in history:
                    yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                    if event.get("kind") in TERMINAL_EVENTS:
                        return
                while True:
                    event = await queue.get()
                    yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                    if event.get("kind") in TERMINAL_EVENTS:
                        return
            finally:
                session.events.unsubscribe(queue)
                if session.events.subscribers == 0 and not session.stopped:
                    # Se fue el último que miraba (el shell cerró o se cortó el canal): sin nadie que vea ni
                    # micrófono para decir «cortá», la sesión no sigue sola con las manos listas (17/12).
                    session.stop("detached")

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    @router.post("/sessions/{session_id}/say", status_code=202)
    async def session_say(session_id: str, body: SayBody) -> dict[str, bool]:
        session = manager.get(session_id)
        await session.say(body.text, interrupt=body.interrupt, source="text")
        return {"ok": True}

    @router.post("/sessions/{session_id}/audio", status_code=202)
    async def session_audio(session_id: str, body: AudioBody) -> dict[str, Any]:
        session = manager.get(session_id)
        try:
            pcm = base64.b64decode(body.pcm_b64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise HTTPException(status_code=400, detail="pcm_b64 inválido") from exc
        if len(pcm) > MAX_AUDIO_BYTES:
            raise HTTPException(status_code=413, detail="el trozo de audio es demasiado grande")
        active = await session.feed_audio(pcm, sample_rate=body.sample_rate)
        return {"ok": True, "listening": active}

    @router.post("/sessions/{session_id}/confirm")
    async def session_confirm(session_id: str, body: ConfirmBody) -> dict[str, Any]:
        session = manager.get(session_id)
        resolved = await session.resolve_confirm(body.ok, body.id)
        if not resolved:
            raise HTTPException(status_code=409, detail="No hay nada esperando confirmación.")
        return {"ok": True, "accepted": body.ok}

    @router.post("/sessions/{session_id}/speed")
    async def session_speed(session_id: str, body: SpeedBody) -> dict[str, Any]:
        session = manager.get(session_id)
        return await session.set_speed(model_speed=body.model_speed, action_speed=body.action_speed)

    @router.post("/sessions/{session_id}/interrupt")
    async def session_interrupt(session_id: str) -> dict[str, bool]:
        interrupted = await manager.get(session_id).interrupt(source="user")
        return {"ok": True, "interrupted": interrupted}

    @router.post("/sessions/{session_id}/overlay/clear")
    async def session_overlay_clear(session_id: str) -> dict[str, bool]:
        await manager.get(session_id).clear_overlay()
        return {"ok": True}

    @router.post("/sessions/{session_id}/stop")
    async def session_stop(session_id: str) -> dict[str, bool]:
        session = manager.get(session_id)
        session.stop("user")
        return {"stopped": True}

    return router
