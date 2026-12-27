"""Manos de Hablationx: ejecuta gestos con ritmo humano configurable y deja evidencia.

El gesto sale por el mismo ayudante de portal que los ojos (`PortalStream`) o por pyautogui en
Windows. El `ActionPlayer` se encarga de lo específico de Hablationx: mover el cursor con una
trayectoria suave (los pasos y la pausa dependen de `action_speed`), pasar siempre por la
política de permisos, pedir confirmación antes de lo sensible y anotar cada gesto en el ledger
de evidencia.
"""

from __future__ import annotations

import asyncio
import inspect
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any, Protocol

from .apps import AppLauncher, search_url
from .evidence import Confidence, EvidenceLedger, Limitation
from .overlay import send_overlay
from .policy import HablationxPolicy
from .protocol import DEFAULT_ANNOTATION_TTL_S, Frame, describe_action, map_point, region_to_screen

logger = logging.getLogger("daimon-host.hablationx")

#: Duración total del desplazamiento del cursor y pausa entre pasos por velocidad elegida.
# Gestos que meten entrada en el escritorio: mientras duran se baja la guardia del overlay (la capa que corta
# Hablationx si la persona usa el mouse o el teclado), para que lo que hace Daimon no la dispare. La guardia
# mira también el contador de inactividad de GNOME, que ve las teclas: por eso escribir y las teclas van (17/12).
POINTER_GESTURES = frozenset({"click", "move", "scroll", "drag", "type", "key"})
# Lo que tarda el overlay en dejar pasar el mouse antes de que el portal lo mueva.
GUARD_SWITCH_S = 0.04

# El celeste del overlay de siempre, si el shell no manda el color de ojos de la persona.
DEFAULT_ACCENT = "#00EBFF"

ACTION_SPEEDS: dict[str, dict[str, float]] = {
    "deliberate": {"glide_s": 0.42, "step_s": 0.035, "settle_s": 0.05},
    "balanced": {"glide_s": 0.20, "step_s": 0.015, "settle_s": 0.02},
    "fast": {"glide_s": 0.06, "step_s": 0.004, "settle_s": 0.0},
}

EventSink = Callable[[dict[str, Any]], Awaitable[None]]
ConfirmSink = Callable[[dict[str, Any]], Awaitable[bool]]


class HablationxHands(Protocol):
    async def move_to(self, x: int, y: int) -> None: ...

    async def click(self, x: int, y: int, *, button: str = "left", count: int = 1) -> None: ...

    async def drag(self, from_x: int, from_y: int, to_x: int, to_y: int, *, button: str = "left") -> None: ...

    async def type_text(self, text: str) -> None: ...

    async def key_combo(self, keys: str, *, repeat: int = 1) -> None: ...

    async def scroll(self, x: int, y: int, dy: int) -> None: ...


class PyAutoGuiHablationxHands:
    """Manos para Windows (o X11 sin portal): pyautogui detrás de `asyncio.to_thread`."""

    def __init__(self) -> None:
        self._last = (0, 0)

    async def move_to(self, x: int, y: int) -> None:
        self._last = (x, y)
        await asyncio.to_thread(lambda: self._gui().moveTo(x, y, duration=0))

    async def click(self, x: int, y: int, *, button: str = "left", count: int = 1) -> None:
        await self.move_to(x, y)
        await asyncio.to_thread(lambda: self._gui().click(x=x, y=y, clicks=count, button=button, interval=0.08))

    async def drag(self, from_x: int, from_y: int, to_x: int, to_y: int, *, button: str = "left") -> None:
        await self.move_to(from_x, from_y)
        await asyncio.to_thread(lambda: self._gui().mouseDown(button=button))
        try:
            await self.move_to(to_x, to_y)
        finally:
            await asyncio.to_thread(lambda: self._gui().mouseUp(button=button))

    async def type_text(self, text: str) -> None:
        await asyncio.to_thread(lambda: self._gui().write(text, interval=0.005))

    async def key_combo(self, keys: str, *, repeat: int = 1) -> None:
        names = [part.strip().lower() for part in keys.split("+") if part.strip()]
        for _ in range(max(1, int(repeat))):
            await asyncio.to_thread(lambda: self._gui().hotkey(*names))

    async def scroll(self, x: int, y: int, dy: int) -> None:
        if not dy:
            return
        await self.move_to(x, y)
        steps = round(dy / 120) or (1 if dy > 0 else -1)
        await asyncio.to_thread(lambda: self._gui().scroll(-steps))

    def _gui(self) -> Any:
        import pyautogui

        pyautogui.FAILSAFE = True
        return pyautogui


class NullHands:
    """Manos de mentira para tests o para el modo sólo mirar."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple[Any, ...]]] = []

    async def move_to(self, x: int, y: int) -> None:
        self.calls.append(("move_to", (x, y)))

    async def click(self, x: int, y: int, *, button: str = "left", count: int = 1) -> None:
        self.calls.append(("click", (x, y, button, count)))

    async def drag(self, from_x: int, from_y: int, to_x: int, to_y: int, *, button: str = "left") -> None:
        self.calls.append(("drag", (from_x, from_y, to_x, to_y, button)))

    async def type_text(self, text: str) -> None:
        self.calls.append(("type_text", (text,)))

    async def key_combo(self, keys: str, *, repeat: int = 1) -> None:
        self.calls.append(("key_combo", (keys, repeat)))

    async def scroll(self, x: int, y: int, dy: int) -> None:
        self.calls.append(("scroll", (x, y, dy)))


class ActionPlayer:
    """Traduce una herramienta del modelo en un gesto, con permisos, ritmo y evidencia."""

    def __init__(
        self,
        hands: HablationxHands,
        *,
        overlay: Any | None = None,
        policy: HablationxPolicy | None = None,
        emit: EventSink | None = None,
        confirm: ConfirmSink | None = None,
        speak: Callable[[str], Awaitable[None] | None] | None = None,
        ledger: EvidenceLedger | None = None,
        apps: AppLauncher | None = None,
        action_speed: str = "balanced",
        accent: str | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        clock: Callable[[], float] = time.time,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self.hands = hands
        self.overlay = overlay
        self.policy = policy or HablationxPolicy()
        self._emit = emit
        self._confirm = confirm
        self._speak = speak
        self.ledger = ledger or EvidenceLedger()
        self.apps = apps or AppLauncher()
        self.action_speed = action_speed if action_speed in ACTION_SPEEDS else "balanced"
        self.accent = accent or DEFAULT_ACCENT
        self._sleep = sleep
        self._clock = clock
        self._monotonic = monotonic
        self._cursor: tuple[int, int] | None = None

    async def emit(self, event: dict[str, Any]) -> None:
        if self._emit is not None:
            await self._emit(event)

    def _speed(self) -> dict[str, float]:
        return ACTION_SPEEDS.get(self.action_speed, ACTION_SPEEDS["balanced"])

    async def show_cursor(self, target: tuple[int, int], *, glide_s: float = 0.0) -> None:
        """El cursor de Daimon (lo dibuja el overlay) va hasta `target`, deslizándose en `glide_s`."""
        await send_overlay(
            self.overlay,
            {"op": "cursor", "x": target[0], "y": target[1], "color": self.accent, "glide_s": round(glide_s, 3)},
        )

    async def _glide(self, target: tuple[int, int], *, action_id: str) -> None:
        # El que se desliza es el cursor de Daimon: el puntero real salta una sola vez, justo antes del gesto.
        # Antes el puntero real hacía hasta 14 pasos por el portal y arrastraba el mouse de la persona.
        speed = self._speed()
        start = self._cursor or target
        distance = max(abs(target[0] - start[0]), abs(target[1] - start[1]))
        glide_s = speed["glide_s"] if distance >= 4 else 0.0
        await self.show_cursor(target, glide_s=glide_s)
        await self.emit({"kind": "cursor", "action_id": action_id, "x": target[0], "y": target[1]})
        if glide_s > 0:
            await self._sleep(glide_s)
        await self.hands.move_to(*target)
        self._cursor = target
        if speed["settle_s"] > 0:
            await self._sleep(speed["settle_s"])

    async def _confirm_if_needed(
        self, action_id: str, name: str, args: dict[str, Any], decision: Any
    ) -> tuple[bool, str]:
        if not decision.allow:
            return False, f"refused:{decision.reason}"
        if decision.needs_confirm:
            if self._confirm is None:
                return False, "skipped:no hay con quién confirmar la acción"
            request = {
                "kind": "confirm",
                "id": action_id,
                "tool": name,
                "description": describe_action(name, args),
                "reason": decision.reason,
                "args": args,
            }
            await self.emit(request)
            try:
                ok = bool(await self._confirm(request))
            except asyncio.CancelledError:
                raise
            if not ok:
                return False, "skipped:la persona no confirmó"
        return True, ""

    async def perform(self, name: str, args: dict[str, Any], *, frame: Frame | None, action_id: str) -> dict[str, Any]:
        """Ejecuta una herramienta y devuelve un resultado corto para el modelo y los eventos."""
        started = self._monotonic()
        description = describe_action(name, args)
        await self.emit(
            {"kind": "action.start", "id": action_id, "tool": name, "description": description, "args": args}
        )
        guarded = name in POINTER_GESTURES and self.overlay is not None
        try:
            if guarded:
                await send_overlay(self.overlay, {"op": "guard", "on": False})
                await self._sleep(GUARD_SWITCH_S)
            outcome = await self._perform(name, args, frame=frame, action_id=action_id)
        except asyncio.CancelledError:
            await self.emit({"kind": "action.cancelled", "id": action_id, "tool": name})
            raise
        except Exception as exc:  # noqa: BLE001 - un gesto fallido vuelve al modelo, no corta la sesión
            outcome = {"status": "error", "summary": f"{type(exc).__name__}: {exc}"}
        finally:
            if guarded:
                await send_overlay(self.overlay, {"op": "guard", "on": True})
        elapsed_ms = (self._monotonic() - started) * 1000
        outcome["elapsed_ms"] = round(elapsed_ms, 1)
        record = self.ledger.record(
            subject="desktop",
            operation=name,
            params={"args": args, "frame_digest": frame.digest if frame else None},
            result={"status": outcome.get("status"), "summary": outcome.get("summary")},
            confidence=Confidence.OBSERVED if outcome.get("status") == "done" else Confidence.DERIVED,
            ts=self._clock(),
            limitations=(Limitation("screen_state_after", "el resultado visual se comprueba en el turno siguiente"),),
        )
        outcome["evidence_id"] = record.id
        await self.emit(
            {
                "kind": "action.done",
                "id": action_id,
                "tool": name,
                "description": description,
                "status": outcome.get("status"),
                "summary": outcome.get("summary"),
                "elapsed_ms": outcome["elapsed_ms"],
                "evidence_id": record.id,
            }
        )
        # Sin los argumentos ni el resumen: pueden llevar lo que la persona dijo o escribió.
        logger.info("hablationx: %s → %s en %.0f ms", name, outcome.get("status"), elapsed_ms)
        await self.emit({"kind": "evidence", "record": record.as_dict()})
        return outcome

    async def _open(self, args: dict[str, Any], action_id: str) -> dict[str, Any]:
        """Abre una app del catálogo del escritorio, o un sitio en el navegador: sin mouse ni teclado."""
        wanted = str(args.get("app") or "").strip()
        query = str(args.get("search") or "").strip()
        wanted_profile = str(args.get("profile") or "").strip()
        profile = self.apps.browser_profile(wanted_profile) if wanted_profile else None
        if wanted_profile and profile is None:
            names = ", ".join(self.apps.profile_names()) or "ninguno"
            return {
                "status": "error",
                "summary": f"El navegador no tiene un perfil «{wanted_profile}»; tiene: {names}.",
            }
        await self.apps.warm()
        if query:
            url = search_url(wanted, query)
            if url is None:
                return {
                    "status": "error",
                    "summary": f"No sé buscar directo en «{wanted}»: abrilo y buscá en la pantalla.",
                }
        else:
            url = self.apps.site(wanted)
        if url is not None:
            decision = await self.policy.check("open", args)
            ok, why = await self._confirm_if_needed(action_id, "open", args, decision)
            if not ok:
                return await self._not_done(why, "open")
            shown = url.removeprefix("https://").removeprefix("www.")
            opened = await self.apps.open_url(url, profile=profile) if profile else await self.apps.open_url(url)
            if opened is False:
                return {"status": "error", "summary": f"No pude abrir {shown}: el navegador falló."}
            if opened is None:
                return {
                    "status": "done",
                    "opened": False,
                    "summary": f"Pedí abrir {shown}; el navegador todavía no contestó.",
                }
            return {"status": "done", "opened": True, "summary": f"Abrí {shown} en el navegador."}
        found = self.apps.find(wanted)
        if not found:
            similar = ", ".join(app.name for app in self.apps.find(wanted, loose=True)[:5])
            hint = f" Parecidas: {similar}." if similar else ""
            return {"status": "error", "summary": f"No encontré «{wanted}» entre las apps instaladas.{hint}"}
        if len(found) > 1:
            options = ", ".join(app.name for app in found[:6])
            return {"status": "error", "summary": f"«{wanted}» puede ser {options}: decí cuál."}
        decision = await self.policy.check("open", args)
        ok, why = await self._confirm_if_needed(action_id, "open", args, decision)
        if not ok:
            return await self._not_done(why, "open")
        if not await self.apps.launch(found[0]):
            return {"status": "done", "summary": f"Pedí abrir {found[0].name}; todavía está arrancando."}
        return {"status": "done", "summary": f"Abrí {found[0].name}."}

    async def _perform(self, name: str, args: dict[str, Any], *, frame: Frame | None, action_id: str) -> dict[str, Any]:
        if name == "say":
            text = str(args.get("text", ""))
            await self.emit({"kind": "said", "text": text})
            await send_overlay(self.overlay, {"op": "say", "text": text, "color": self.accent})
            if text and self._speak is not None:
                result = self._speak(text)
                if inspect.isawaitable(result):
                    await result
            return {"status": "done", "summary": f"Dije: {text}"}
        if name == "annotate":
            return await self._annotate(args, frame, action_id)
        if name == "done":
            summary = str(args.get("summary", ""))
            await self.emit({"kind": "done", "text": summary})
            return {"status": "done", "summary": summary}
        if name == "ask":
            question = str(args.get("question", ""))
            await self.emit({"kind": "ask", "text": question})
            await send_overlay(self.overlay, {"op": "say", "text": question, "color": self.accent})
            return {"status": "done", "summary": f"Pregunté: {question}", "awaiting_user": True}

        if name == "look":
            return {"status": "done", "summary": "Te mando la captura de la pantalla."}

        if name == "open":
            return await self._open(args, action_id)

        screen = int(args.get("screen") or 0)
        if name == "type":
            decision = await self.policy.check("type", args)
            ok, why = await self._confirm_if_needed(action_id, name, args, decision)
            if not ok:
                return await self._not_done(why, name)
            await self.hands.type_text(str(args.get("text", "")))
            if self.action_speed == "deliberate":
                await self._sleep(0.04)
            return {"status": "done", "summary": "Texto escrito."}
        if name == "key":
            decision = await self.policy.check("key", args)
            ok, why = await self._confirm_if_needed(action_id, name, args, decision)
            if not ok:
                return await self._not_done(why, name)
            await self.hands.key_combo(str(args.get("keys", "")), repeat=int(args.get("repeat") or 1))
            return {"status": "done", "summary": f"Tecla {args.get('keys')} presionada."}

        start_x = args.get("from_x", 0) if name == "drag" else args.get("x", 0)
        start_y = args.get("from_y", 0) if name == "drag" else args.get("y", 0)
        desktop = map_point(frame, screen, float(start_x), float(start_y))
        if name == "click":
            decision = await self.policy.check("click", args, desktop_point=desktop)
            ok, why = await self._confirm_if_needed(action_id, name, args, decision)
            if not ok:
                return await self._not_done(why, name)
            await self._glide(desktop, action_id=action_id)
            await self.hands.click(
                desktop[0],
                desktop[1],
                button=str(args.get("button") or "left"),
                count=int(args.get("count") or 1),
            )
            return {"status": "done", "summary": f"Clic en {desktop}."}
        if name == "move":
            decision = await self.policy.check("move", args, desktop_point=desktop)
            ok, why = await self._confirm_if_needed(action_id, name, args, decision)
            if not ok:
                return await self._not_done(why, name)
            await self._glide(desktop, action_id=action_id)
            return {"status": "done", "summary": f"Mouse en {desktop}, sin clic."}
        if name == "scroll" and not int(args.get("dy") or 0):
            # Con dy=0 el portal igual desplazaba un paso: el modelo lo usaba para «mover el mouse» (18/12).
            return {
                "status": "error",
                "summary": "scroll necesita dy distinto de 0; para sólo mover el mouse usá move.",
            }
        if name == "scroll":
            decision = await self.policy.check("scroll", args, desktop_point=desktop)
            ok, why = await self._confirm_if_needed(action_id, name, args, decision)
            if not ok:
                return await self._not_done(why, name)
            await self._glide(desktop, action_id=action_id)
            await self.hands.scroll(desktop[0], desktop[1], int(args.get("dy") or 0))
            return {"status": "done", "summary": f"Scroll {args.get('dy')} en {desktop}."}
        if name == "drag":
            target = map_point(frame, screen, float(args.get("to_x", 0)), float(args.get("to_y", 0)))
            decision = await self.policy.check("drag", args, desktop_point=desktop)
            ok, why = await self._confirm_if_needed(action_id, name, args, decision)
            if not ok:
                return await self._not_done(why, name)
            await self._glide(desktop, action_id=action_id)
            await self.hands.drag(desktop[0], desktop[1], target[0], target[1])
            self._cursor = target
            return {"status": "done", "summary": f"Arrastré de {desktop} a {target}."}
        return await self._not_done(f"error:herramienta desconocida {name}", name)

    async def _not_done(self, why: str, name: str) -> dict[str, Any]:
        if why.startswith("refused:"):
            reason = why.split(":", 1)[1]
            await self.emit({"kind": "refused", "tool": name, "reason": reason})
            return {"status": "refused", "summary": reason}
        reason = why.split(":", 1)[1] if ":" in why else why
        if self.overlay is not None:
            await send_overlay(self.overlay, {"op": "say", "text": f"No lo hice: {reason}", "color": self.accent})
        return {"status": "skipped", "summary": reason}

    async def _annotate(self, args: dict[str, Any], frame: Frame | None, action_id: str) -> dict[str, Any]:
        # Sin x,y la marca caía en la esquina (0,0) y contestaba «dibujada»: el modelo nunca se enteraba.
        if not all(isinstance(args.get(key), int | float) for key in ("x", "y")):
            return {"status": "error", "summary": "annotate necesita x e y en píxeles de la imagen."}
        screen = int(args.get("screen") or 0)
        box = region_to_screen(frame, screen)
        sx, sy = box.get("sx", 1.0), box.get("sy", 1.0)

        def tx(value: Any) -> float:
            return float(box.get("x", 0.0)) + float(value or 0) * sx

        def ty(value: Any) -> float:
            return float(box.get("y", 0.0)) + float(value or 0) * sy

        command: dict[str, Any] = {
            "op": "annotate",
            "id": action_id,
            "kind": str(args.get("kind") or "circle"),
            "x": tx(args.get("x")),
            "y": ty(args.get("y")),
            "w": float(args.get("w") or 0) * sx,
            "h": float(args.get("h") or 0) * sy,
            "to_x": tx(args.get("to_x")),
            "to_y": ty(args.get("to_y")),
            "text": str(args.get("text") or ""),
            "ttl": float(args.get("ttl") or DEFAULT_ANNOTATION_TTL_S),
            "color": self.accent,
        }
        await self.emit({"kind": "annotation", "annotation": command})
        # El cursor de Daimon va hasta lo que marca (sin mover el puntero real): así se ve quién señala.
        point = (
            round(command["x"] + command["w"] / 2) if command["w"] else round(command["x"]),
            round(command["y"] + command["h"] / 2) if command["h"] else round(command["y"]),
        )
        start = self._cursor or point
        moved = max(abs(point[0] - start[0]), abs(point[1] - start[1])) >= 4
        await self.show_cursor(point, glide_s=self._speed()["glide_s"] if moved else 0.0)
        self._cursor = point
        await send_overlay(self.overlay, command)
        return {"status": "done", "summary": "Marca dibujada en pantalla."}
