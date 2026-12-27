"""Pintar con números: la ventana activa como lista de controles, en vez de la captura.

Medido el 17/12 con Muse Ember: el turno con la captura tarda 2,1–3,4 s y con la lista 0,6–1,3 s, con el
clic exacto 4 de 4. La lista sale de la accesibilidad (AT-SPI). Sólo se usa cuando se le puede creer:

- la ventana tiene caja y no está en (0,0): las apps nativas de Wayland dan coordenadas relativas a su
  ventana y el clic caería en otro lado (Daimon corre en XWayland y da coordenadas de escritorio);
- ocupa al menos un cuarto de su pantalla (la pantallita de Daimon con el foco no es lo que hay que manejar);
- trae al menos `MIN_MARKS` controles con nombre.

Si no, va la captura como siempre. Firefox y Chromium en snap no dan nada (AppArmor) ni Electron tampoco.
"""

from __future__ import annotations

from typing import Any

from .protocol import Frame, Shot

MIN_MARKS = 5
MIN_WINDOW_SHARE = 0.25
MAX_MARKS = 70


def _shot_at(frame: Frame, x: float, y: float) -> Shot | None:
    for shot in frame.shots:
        if shot.x <= x < shot.x + shot.w and shot.y <= y < shot.y + shot.h:
            return shot
    return None


def _to_image(shot: Shot, x: float, y: float) -> tuple[int, int]:
    sx = shot.image_w / shot.w if shot.w else 1.0
    sy = shot.image_h / shot.h if shot.h else 1.0
    return int((x - shot.x) * sx), int((y - shot.y) * sy)


def _window_is_trustworthy(box: Any, frame: Frame) -> bool:
    if not isinstance(box, dict):
        return False
    try:
        x, y, w, h = (int(box[k]) for k in ("x", "y", "w", "h"))
    except (KeyError, TypeError, ValueError):
        return False
    if w <= 0 or h <= 0 or (x == 0 and y == 0):
        return False
    shot = _shot_at(frame, x + w / 2, y + h / 2)
    return shot is not None and w * h >= MIN_WINDOW_SHARE * shot.w * shot.h


def marks_text(snap: dict[str, Any] | None, frame: Frame | None) -> str | None:
    """La lista numerada en píxeles de la imagen (los de las herramientas), o None si va la captura."""
    if not snap or frame is None or not frame.shots or not _window_is_trustworthy(snap.get("box"), frame):
        return None
    lines: list[str] = []
    for element in snap.get("elements") or []:
        name = str(element.get("name") or "").strip()
        if not name:
            continue
        try:
            cx = int(element["x"]) + int(element["w"]) / 2
            cy = int(element["y"]) + int(element["h"]) / 2
        except (KeyError, TypeError, ValueError):
            continue
        shot = _shot_at(frame, cx, cy)
        if shot is None:
            continue
        ix, iy = _to_image(shot, cx, cy)
        where = f" [pantalla {shot.index}]" if len(frame.shots) > 1 else ""
        state = element.get("state")
        flags = f" ({', '.join(str(word) for word in state)})" if isinstance(state, list) and state else ""
        lines.append(
            f"{len(lines) + 1} · {element.get('type') or 'control'} «{name[:60]}»{flags} en ({ix},{iy}){where}"
        )
        if len(lines) >= MAX_MARKS:
            break
    if len(lines) < MIN_MARKS:
        return None
    window = str(snap.get("window") or "").strip()
    app = str(snap.get("app") or "").strip()
    shot = frame.shots[0]
    header = (
        f"[Pantalla en números, sin imagen: ventana «{window}» ({app}). Coordenadas en píxeles de una imagen "
        f"de {shot.image_w}x{shot.image_h}; para hacer clic usá el punto del control.]"
    )
    footer = (
        "Si la lista ya muestra que lo pedido quedó hecho (por ejemplo, el control seleccionado), terminá con "
        "done sin pedir la imagen. Si necesitás ver la pantalla (leer un texto, algo que no está en la lista), "
        "usá look."
    )
    return "\n".join([header, *lines, footer])
