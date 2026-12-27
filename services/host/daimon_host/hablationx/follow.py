"""Seguir una sesión de Hablationx como una corrida con principio y fin.

La sesión de Hablationx es una conversación: escucha, piensa, actúa y vuelve a escuchar. Para un pedido
suelto (el «arreglá esto» de la pantallita, una tarea del Equipo) hace falta saber cuándo terminó y qué
contó. `follow` traduce sus eventos a cuatro cortos (`step`, `confirm`, `done`, `error`), termina con el
primero de los dos últimos y siempre cierra la sesión: no queda Hablationx con las manos listas.

`run_unattended` es la corrida sin nadie mirando (el Equipo): lo sensible se contesta que no.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Any

logger = logging.getLogger("daimon-host.hablationx")

#: Por qué se cerró la sesión, dicho para la persona.
CLOSED_TEXT = {
    "user": "Cortaste vos: paré.",
    "source": "Se cortó la captura de la pantalla: paré.",
    "overlay": "Se cerró mi cursor: paré.",
    "replaced": "Paré: abriste Hablationx en otro lado.",
    "limit": "Llegué al tope de pasos: paré.",
}
TERMINAL = {"done", "error"}
#: Herramientas que sólo hablan: lo que dicen ya llega como `said`/`ask`/`done`, no se cuenta dos veces.
TALK_TOOLS = {"say", "ask", "done"}
#: Lo máximo que una tarea del Equipo deja a Hablationx con la pantalla.
UNATTENDED_TIMEOUT_S = 300.0
EXPIRED_TEXT = "Nadie contestó a tiempo: no lo hice."
NO_ONE_TO_ASK = "No lo hice: necesitaba que alguien dijera que sí y en una tarea del Equipo no hay a quién preguntar."

OnEvent = Callable[[dict[str, Any]], Awaitable[None]]


async def follow(session: Any, on_event: OnEvent) -> None:
    """Cuenta la sesión con eventos cortos hasta `done`/`error`; al salir (aunque la cancelen) la cierra."""
    history, queue = session.events.subscribe()
    worked = False
    last = ""
    try:
        pending = list(history)
        while True:
            event = pending.pop(0) if pending else await queue.get()
            kind = str(event.get("kind", ""))
            text = str(event.get("text") or event.get("description") or "").strip()
            out: dict[str, Any] | None = None
            if kind in ("said", "ask") and text:
                last = text
                out = {"kind": "step", "text": text}
            elif kind == "action.start" and text and event.get("tool") not in TALK_TOOLS:
                out = {"kind": "step", "text": text}
            elif kind == "confirm.expired":
                # Sin respuesta a tiempo la acción no se hizo: que se sepa, y la tarjeta del Sí se va.
                out = {"kind": "step", "text": EXPIRED_TEXT}
            elif kind == "confirm":
                out = {"kind": "confirm", "text": text or "¿Lo hago?", "id": event.get("id")}
            elif kind == "done":
                out = {"kind": "done", "text": text or last or "Listo."}
            elif kind == "error":
                out = {"kind": "error", "text": text or "No pude hacerlo."}
            elif kind == "limit":
                # El tope de turnos no cierra la sesión, pero el pedido quedó sin terminar.
                out = {"kind": "done", "text": text or CLOSED_TEXT["limit"], "stopped": "limit"}
            elif kind == "state":
                if event.get("state") in ("thinking", "acting"):
                    worked = True
                elif event.get("state") == "listening" and worked:
                    # Terminó lo que tenía para hacer (o preguntó algo y espera): la corrida se cierra.
                    out = {"kind": "done", "text": last or "Listo."}
            elif kind == "session.closed":
                reason = str(event.get("reason", ""))
                out = {"kind": "done", "text": CLOSED_TEXT.get(reason, last or "Paré."), "stopped": reason or "closed"}
            if out is None:
                continue
            await on_event(out)
            if out["kind"] in TERMINAL:
                return
    finally:
        session.events.unsubscribe(queue)
        if not session.stopped:
            session.stop("done")


async def run_unattended(
    manager: Any,
    goal: str,
    *,
    level: str = "plan_then_act",
    max_turns: int = 15,
    timeout_s: float = UNATTENDED_TIMEOUT_S,
) -> dict[str, Any]:
    """Un pedido de punta a punta sin nadie mirando: lo que contó, cómo terminó y su respuesta."""
    from .routes import SessionCreate

    session = await manager.create(SessionCreate(goal=goal, level=level, max_turns=max_turns))
    steps: list[str] = []
    result: dict[str, Any] = {"goal": goal, "status": "done", "answer": "", "steps": steps}

    async def on_event(event: dict[str, Any]) -> None:
        if event["kind"] == "step":
            steps.append(event["text"])
        elif event["kind"] == "confirm":
            steps.append(f"Pidió permiso: {event['text']}. {NO_ONE_TO_ASK}")
            await session.resolve_confirm(False, event.get("id"))
        else:
            # Cerrada desde afuera (el mouse, otra sesión, el portal) no es «hecha», aunque cierre prolija.
            result["status"] = "stopped" if event.get("stopped") else event["kind"]
            result["answer"] = event["text"]

    try:
        await asyncio.wait_for(follow(session, on_event), timeout_s)
    except TimeoutError:
        result["status"] = "timeout"
        result["answer"] = f"Paré: pasaron {int(timeout_s)} s y no había terminado."
    return result
