"""Piezas de soporte de una sesión Hablationx: configuración, bus de eventos y métricas."""

from __future__ import annotations

import asyncio
import logging
import statistics
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any

from .protocol import (
    DEFAULT_FASTEST_FPS,
    DEFAULT_JPEG_QUALITY,
    DEFAULT_MAX_FPS,
    DEFAULT_MAX_WIDTH,
    ToolCallDone,
)

TERMINAL_EVENTS = {"session.closed"}
logger = logging.getLogger("daimon-host.hablationx")
ALLOWED_MODEL_SPEEDS = {"default", "fastest"}


class EventBus:
    """Historial corto + suscriptores por cola: el SSE no pierde lo que pasó antes de conectar."""

    def __init__(self, backlog: int = 2000) -> None:
        self._history: deque[dict[str, Any]] = deque(maxlen=backlog)
        self._subs: set[asyncio.Queue[dict[str, Any]]] = set()
        self._closed = False

    async def emit(self, event: dict[str, Any]) -> None:
        item = {"ts": time.time(), **event}
        self._history.append(item)
        terminal = item.get("kind") in TERMINAL_EVENTS
        for queue in list(self._subs):
            try:
                queue.put_nowait(item)
            except asyncio.QueueFull:
                if terminal:
                    try:
                        queue.get_nowait()
                        queue.put_nowait(item)
                    except (asyncio.QueueEmpty, asyncio.QueueFull):
                        logger.warning("hablationx: no pude entregar %s al SSE", item.get("kind"))
                logger.warning("hablationx: suscriptor SSE lento, descarto evento %s", item.get("kind"))
        if terminal:
            self._closed = True

    def subscribe(self) -> tuple[list[dict[str, Any]], asyncio.Queue[dict[str, Any]]]:
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=1000)
        self._subs.add(queue)
        return list(self._history), queue

    def unsubscribe(self, queue: asyncio.Queue[dict[str, Any]]) -> None:
        self._subs.discard(queue)

    @property
    def subscribers(self) -> int:
        return len(self._subs)

    @property
    def closed(self) -> bool:
        return self._closed

    def history(self) -> list[dict[str, Any]]:
        return list(self._history)


@dataclass
class SessionConfig:
    model_speed: str = "default"
    action_speed: str = "balanced"
    level: str = "plan_then_act"
    max_fps: float = DEFAULT_MAX_FPS
    fastest_fps: float = DEFAULT_FASTEST_FPS
    max_width: int = DEFAULT_MAX_WIDTH
    jpeg_quality: int = DEFAULT_JPEG_QUALITY
    confirm_timeout_s: float = 90.0
    max_turns: int = 30
    max_actions: int = 60
    history_messages: int = 24
    language: str = "es"
    frame_settle_timeout_s: float = 0.6
    # Pintar con números: la ventana activa en texto en vez de la captura cuando la accesibilidad alcanza.
    marks: bool = True
    # Color de ojos del Daimon de la persona: lo usan los circuitos del cursor.
    accent: str | None = None
    # El modelo elegido en el chat («local» o «connection:<id>[/<modelo>]»); nada = la vista configurada.
    model_ref: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "model_speed": self.model_speed,
            "action_speed": self.action_speed,
            "level": self.level,
            "fps": self.fps,
            "max_width": self.max_width,
            "jpeg_quality": self.jpeg_quality,
            "max_turns": self.max_turns,
            "max_actions": self.max_actions,
        }

    @property
    def fps(self) -> float:
        return self.fastest_fps if self.model_speed == "fastest" else self.max_fps


@dataclass
class UserInput:
    text: str
    interrupt: bool = True
    source: str = "text"


@dataclass
class TurnState:
    calls: list[ToolCallDone] = field(default_factory=list)
    results: list[tuple[ToolCallDone, dict[str, Any]]] = field(default_factory=list)
    done: bool = False
    awaiting_user: bool = False
    action_count: int = 0
    text: str = ""

    @property
    def mute(self) -> bool:
        """El modelo terminó sin decir ni hacer nada (por ejemplo, se gastó el tope razonando)."""
        return not self.calls and not self.text.strip()


class Metrics:
    """Contadores y latencias por etapa (sin dependencias; percentiles simples)."""

    def __init__(self) -> None:
        self.started_at = time.time()
        self.capture_frames = 0
        self.capture_changed = 0
        self.capture_errors = 0
        self.capture_ms: deque[float] = deque(maxlen=200)
        self.frames_skipped_while_busy = 0
        self.model_turns = 0
        self.model_errors = 0
        self.model_ttft_ms: deque[float] = deque(maxlen=200)
        self.model_turn_ms: deque[float] = deque(maxlen=200)
        self.actions: dict[str, int] = {}
        self.action_ms: deque[float] = deque(maxlen=200)
        self.voice_utterances = 0
        self.confirmations = 0
        self.last_latency_ms: dict[str, float] = {}

    @staticmethod
    def _stats(values: deque[float]) -> dict[str, float]:
        if not values:
            return {"count": 0, "p50": 0.0, "p95": 0.0, "avg": 0.0}
        ordered = sorted(values)
        index95 = min(len(ordered) - 1, int(len(ordered) * 0.95))
        return {
            "count": len(ordered),
            "p50": round(statistics.median(ordered), 1),
            "p95": round(ordered[index95], 1),
            "avg": round(sum(ordered) / len(ordered), 1),
        }

    def snapshot(self) -> dict[str, Any]:
        elapsed = max(0.001, time.time() - self.started_at)
        return {
            "uptime_s": round(elapsed, 1),
            "capture": {
                "frames": self.capture_frames,
                "changed": self.capture_changed,
                "errors": self.capture_errors,
                "fps": round(self.capture_frames / elapsed, 2),
                "ms": self._stats(self.capture_ms),
                "skipped_while_busy": self.frames_skipped_while_busy,
            },
            "model": {
                "turns": self.model_turns,
                "errors": self.model_errors,
                "ttft_ms": self._stats(self.model_ttft_ms),
                "turn_ms": self._stats(self.model_turn_ms),
            },
            "actions": {
                "by_status": dict(self.actions),
                "total": sum(self.actions.values()),
                "ms": self._stats(self.action_ms),
            },
            "voice_utterances": self.voice_utterances,
            "confirmations": self.confirmations,
            "last_latency_ms": dict(self.last_latency_ms),
        }
