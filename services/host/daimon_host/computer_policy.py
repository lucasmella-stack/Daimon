"""Cuánto pregunta el agente de computadora antes de actuar, y lo que nunca hace.

La spec del acompañante (D3) dejó tres niveles, elegibles en Ajustes:
- `confirm_each`: confirma cada paso.
- `plan_then_act` (por defecto): cuenta el plan y actúa; lo sensible (pagar, borrar,
  enviar, iniciar sesión) se confirma.
- `act_silently`: actúa sin contar y no frena en nada. Es una decisión de Lucas
  (§5 bis: "modo auto es auto, es para la gente").

Lo que no depende del nivel (§3.6): nunca escribe en un campo de contraseña. No las
tiene, y si la persona se la dicta, que la escriba ella.
"""

from __future__ import annotations

import re
from typing import Any, Literal

#: Lo que se confirma (pagar, borrar, enviar, iniciar sesión…): por el nombre del control o lo que se escribe.
_SENSITIVE = re.compile(
    r"pag(ar|o|á|ue)|pay|checkout|compr(ar|á)|buy|purchase|elimin|borr(ar|á|e)|delete|remove|"
    r"envi(ar|á|e)|send|transfer|login|sign in|iniciar sesi|cerrar sesi|log ?out|password|contrase|"
    r"confirm|aceptar|publicar|post\b|reinici|restart|apag(ar|á)|desinstal|uninstall|vaci(ar|á)|"
    r"descart|discard|sobrescrib|overwrite|sin guardar|format(ear|eá)|restablec|reset",
    re.IGNORECASE,
)


def _is_sensitive(action: dict[str, Any], snap: dict[str, Any]) -> bool:
    kind = action.get("action")
    if kind == "type" and _SENSITIVE.search(str(action.get("text", ""))):
        return True
    # Una tecla (Enter) o un atajo actúan sobre el control con el foco.
    if kind in {"key", "hotkey"}:
        return bool(_SENSITIVE.search(str((snap.get("focused") or {}).get("name", ""))))
    ref = action.get("ref")
    if ref is None:
        return False
    for el in snap.get("elements", []):
        if el["ref"] == ref:
            return bool(_SENSITIVE.search(el.get("name", "")))
    return False


ActLevel = Literal["confirm_each", "plan_then_act", "act_silently"]
ACT_LEVELS: tuple[ActLevel, ...] = ("confirm_each", "plan_then_act", "act_silently")
DEFAULT_LEVEL: ActLevel = "plan_then_act"

_PASSWORD_ROLES = {"password text"}
#: Teclas que no escriben: moverse, mandar o cancelar sobre un campo de contraseña está bien.
_NOT_WRITING = {"tab", "return", "enter", "escape", "esc", "up", "down", "left", "right", "home", "end", "shift"}


def writes(action: dict[str, Any]) -> bool:
    """Si la acción puede dejar texto en el campo con el foco (escribir, una letra, pegar)."""
    kind = action.get("action")
    if kind == "type":
        return True
    if kind == "key":
        return str(action.get("key", "")).strip().lower() not in _NOT_WRITING
    if kind == "hotkey":
        return any(str(key).strip().lower() not in _NOT_WRITING for key in action.get("keys") or [])
    return False


def needs_confirmation(level: str, action: dict[str, Any], snap: dict[str, Any]) -> bool:
    """Si esta acción espera el Sí de la persona en este nivel."""
    # Sin accesibilidad (sólo la imagen) no se sabe qué campo tiene el foco: escribir lo mira la
    # persona en cualquier nivel, porque nunca se escribe una contraseña (§3.6).
    blind = not snap.get("elements")
    if blind and writes(action):
        return True
    if level == "confirm_each":
        return True
    if level == "act_silently":
        return False
    # Tampoco se sabe qué se toca: en el nivel por defecto, un clic o una tecla sobre la imagen preguntan.
    if blind and action.get("action") in {"click_xy", "key", "hotkey"}:
        return True
    return _is_sensitive(action, snap)


def refuses(action: dict[str, Any], snap: dict[str, Any]) -> str | None:
    """El motivo por el que esta acción no se hace en ningún nivel, o None."""
    if not writes(action):
        return None
    focused = snap.get("focused") or {}
    if str(focused.get("type", "")).lower() in _PASSWORD_ROLES:
        return "No escribo contraseñas: escribila vos."
    return None


def level_from(raw: object) -> ActLevel:
    """El nivel pedido, o el de por defecto si no es uno de los tres."""
    return raw if raw in ACT_LEVELS else DEFAULT_LEVEL  # type: ignore[return-value]
