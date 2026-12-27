"""Permisos de Hablationx antes de tocar el mouse o el teclado.

Toma el patrón de aprobación de Craft Anything (`core_action_approve`: allow / ask / refuse por
tipo de acción, con preguntas al usuario en tarjeta) y lo adapta a las herramientas de Hablationx.
Copyright (c) 2026 ArtCraft Team y los contribuyentes de Craft Anything, licencia MIT OR Apache-2.0
(https://github.com/storytold/craft-anything).

También reutiliza el clasificador de acciones sensibles y la guarda de contraseñas que ya usa
el agente de computadora de Daimon (`computer_policy`), para que los dos caminos pregunten por
lo mismo.
"""

from __future__ import annotations

import asyncio
import inspect
import logging
import re
from dataclasses import dataclass
from typing import Any

from ..computer_policy import (
    _NOT_WRITING,
    _PASSWORD_ROLES,
    _SENSITIVE,
    ACT_LEVELS,
    DEFAULT_LEVEL,
    ActLevel,
    level_from,
)
from .apps import unknown_domain
from .protocol import ACTING_TOOLS

logger = logging.getLogger("daimon-host.hablationx")

__all__ = [
    "ACT_LEVELS",
    "DEFAULT_LEVEL",
    "ActLevel",
    "Decision",
    "HablationxPolicy",
    "default_snapshot_provider",
    "level_from",
    "writes",
]


async def default_snapshot_provider(point: tuple[int, int] | None = None) -> dict[str, Any]:
    """Lee el foco/controles de la ventana activa para la guarda de contraseñas y lo sensible.

    Usa la accesibilidad que ya tiene Daimon (`ComputerSession.snapshot`) en un hilo aparte y con
    plazo corto: si la app no expone AT-SPI/UIA, devuelve vacío y la política sigue sin tragarse
    el fallo (queda logueado).
    """
    from ..computer_session import get_computer

    try:
        snapshot = await asyncio.wait_for(asyncio.to_thread(get_computer().snapshot, point), timeout=1.0)
    except Exception as exc:  # noqa: BLE001 - sin accesibilidad se decide como imagen sola
        logger.warning("hablationx: no pude leer la accesibilidad para el permiso: %s", exc)
        return {"elements": [], "focused": None}
    return snapshot if isinstance(snapshot, dict) else {"elements": [], "focused": None}


#: Patrones que se rechazan siempre, incluso en `act_silently`: no son acciones de la tarea.
_REFUSED = [
    (
        re.compile(r"\brm\s+(?:(?:-[a-zA-Z]+|--no-preserve-root)\s+)+/(?:\*|\s|$)", re.I),
        "un comando que borra la raíz",
    ),
    (re.compile(r"mkfs|dd\s+if=.*of=/dev/", re.I), "formatear un disco"),
]
#: Comandos de terminal que piden confirmación aunque no estén en la lista de palabras sensibles.
_RISKY_SHELL = re.compile(
    r"\brm\s+-[a-z]*[rf]|\b(?:curl|wget)[^|]*\|\s*(?:ba)?sh\b|\bchmod\s+777\b|\bsudo\s+",
    re.I,
)


@dataclass(frozen=True)
class Decision:
    """Lo que la política decidió para una acción."""

    allow: bool
    needs_confirm: bool = False
    reason: str = ""

    def as_dict(self) -> dict[str, Any]:
        return {"allow": self.allow, "needs_confirm": self.needs_confirm, "reason": self.reason}


def writes(name: str, args: dict[str, Any]) -> bool:
    """Si la acción puede dejar texto en el campo con foco."""
    if name == "type":
        return True
    if name == "key":
        keys = [part.strip().lower() for part in str(args.get("keys", "")).split("+") if part.strip()]
        return any(key not in _NOT_WRITING for key in keys)
    return False


#: Teclas que aprietan el control con el foco (las demás navegan o cancelan).
_PRESSING_KEYS = frozenset({"return", "enter", "kp_enter", "space"})


def _presses_focused(args: dict[str, Any]) -> bool:
    keys = [part.strip().lower() for part in str(args.get("keys", "")).split("+") if part.strip()]
    return bool(keys) and keys[-1] in _PRESSING_KEYS


#: La tecla del sistema: sus atajos son de todo el escritorio (esconder ventanas, abrir apps, cerrar sesión).
_SYSTEM_KEYS = frozenset({"super", "win", "windows", "meta", "cmd", "command", "hyper", "logo"})
#: Atajos que cierran una app entera o actúan fuera de la ventana con foco.
_GLOBAL_COMBOS = frozenset({("alt", "f4"), ("ctrl", "q")})


def _unknown_address(name: str, args: dict[str, Any]) -> str | None:
    """El dominio desconocido que abriría la acción: `open` de una dirección, o escribir una dirección entera."""
    if name == "open" and not args.get("search"):
        return unknown_domain(str(args.get("app") or ""))
    if name == "type":
        return unknown_domain(str(args.get("text") or ""))
    return None


def _global_shortcut(args: dict[str, Any]) -> bool:
    """Si la tecla actúa sobre todo el escritorio: super+d escondió las ventanas de la persona sin preguntar (18/12)."""
    keys = [part.strip().lower() for part in str(args.get("keys", "")).split("+") if part.strip()]
    if any(key in _SYSTEM_KEYS for key in keys):
        return True
    if "ctrl" in keys and "alt" in keys:
        return True
    return tuple(keys) in _GLOBAL_COMBOS


def _sensitive_text(name: str, args: dict[str, Any]) -> bool:
    text = str(args.get("text", "")) if name == "type" else str(args.get("keys", "")) if name == "key" else ""
    return bool(text and (_SENSITIVE.search(text) or _RISKY_SHELL.search(text)))


class HablationxPolicy:
    """Evalúa una acción contra el nivel elegido, el foco y lo que hay bajo el puntero."""

    def __init__(self, level: ActLevel = DEFAULT_LEVEL, snapshot_provider: Any | None = None) -> None:
        self.level = level
        self._snapshot = snapshot_provider

    async def window_snapshot(self) -> dict[str, Any]:
        """La ventana activa por accesibilidad (para pintar con números); vacía si no hay."""
        return await self._snap(None)

    async def _snap(self, point: tuple[int, int] | None = None) -> dict[str, Any]:
        provider = self._snapshot
        if provider is None:
            return {"elements": [], "focused": None}
        try:
            if inspect.iscoroutinefunction(provider):
                snap = await provider(point)
            else:
                result = provider(point)
                snap = await result if inspect.isawaitable(result) else result
        except Exception as exc:  # noqa: BLE001 - sin accesibilidad se decide como imagen sola
            logger.warning("hablationx: falló el proveedor de accesibilidad: %s", exc)
            return {"elements": [], "focused": None}
        return snap if isinstance(snap, dict) else {"elements": [], "focused": None}

    @staticmethod
    def _refuses_writing(snap: dict[str, Any]) -> str | None:
        focused = snap.get("focused") or {}
        if str(focused.get("type", "")).lower() in _PASSWORD_ROLES:
            return "No escribo contraseñas: escribila vos."
        return None

    @staticmethod
    def _at_point(snap: dict[str, Any], desktop_point: tuple[int, int] | None) -> dict[str, Any] | None:
        if desktop_point is None:
            return None
        x, y = desktop_point
        candidates = []
        for element in snap.get("elements") or []:
            try:
                ex, ey, ew, eh = int(element["x"]), int(element["y"]), int(element["w"]), int(element["h"])
            except (KeyError, TypeError, ValueError):
                continue
            if ew > 0 and eh > 0 and ex <= x < ex + ew and ey <= y < ey + eh:
                candidates.append((ew * eh, element))
        if not candidates:
            return None
        candidates.sort(key=lambda item: item[0])
        return candidates[0][1]

    async def check(
        self,
        name: str,
        args: dict[str, Any],
        *,
        desktop_point: tuple[int, int] | None = None,
    ) -> Decision:
        """Devuelve allow / ask / refuse. Sólo consulta accesibilidad si hace falta."""
        if name not in ACTING_TOOLS:
            return Decision(allow=True)
        for pattern, why in _REFUSED:
            if name in {"type", "key"} and pattern.search(str(args.get("text", "") or args.get("keys", ""))):
                return Decision(allow=False, reason=f"Me niego: {why}.")
        needs_snapshot = writes(name, args) or (
            self.level == "plan_then_act"
            and (name in {"click", "drag", "scroll"} or (name == "key" and _presses_focused(args)))
        )
        snap = await self._snap(desktop_point) if needs_snapshot else {"elements": [], "focused": None}
        refusal = self._refuses_writing(snap) if writes(name, args) else None
        if refusal:
            return Decision(allow=False, reason=refusal)
        # Una dirección que escribió el modelo (no un sitio conocido ni una búsqueda) pregunta en cualquier nivel: una
        # página de la pantalla o un error del modelo no abre lo que quiera sin que la persona lo vea (20/12). También
        # escrita a mano: con Ctrl+L y `type` se llegaba igual, sin pasar por `open`.
        domain = _unknown_address(name, args)
        if domain:
            verb = "Abre" if name == "open" else "Escribe la dirección de"
            return Decision(
                allow=True, needs_confirm=True, reason=f"{verb} {domain}, que no está entre los sitios conocidos."
            )
        if self.level == "act_silently":
            return Decision(allow=True)
        if self.level == "confirm_each":
            return Decision(allow=True, needs_confirm=True, reason="Nivel «confirmar cada paso».")
        if _sensitive_text(name, args):
            return Decision(allow=True, needs_confirm=True, reason="La acción parece sensible.")
        if name == "key" and _global_shortcut(args):
            return Decision(
                allow=True, needs_confirm=True, reason=f"«{args.get('keys')}» actúa sobre todo el escritorio."
            )
        target = self._at_point(snap, desktop_point)
        if target is not None and _SENSITIVE.search(str(target.get("name", ""))):
            return Decision(allow=True, needs_confirm=True, reason=f"Toca «{target.get('name', '')}».")
        # Una tecla (Enter, espacio) aprieta el control con el foco, como un clic: «¿Eliminar?» pregunta igual.
        focused = snap.get("focused") or {}
        if name == "key" and _presses_focused(args) and _SENSITIVE.search(str(focused.get("name", ""))):
            return Decision(allow=True, needs_confirm=True, reason=f"Aprieta «{focused.get('name', '')}».")
        return Decision(allow=True)
