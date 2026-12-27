#!/usr/bin/env python3
"""La ventana activa leída por accesibilidad (AT-SPI): los controles con nombre, tipo y lugar.

Corre en el Python del sistema (`/usr/bin/python3 -I`), que es el que tiene PyGObject
con `Atspi`; el host tiene su propio entorno sin dependencias de GNOME (ver
`linux_eyes.py`). Es la mitad de los ojos de la spec del acompañante (§3.3): el texto
de la ventana, sin imagen, que el modelo local puede leer al instante.

Uso: atspi_snapshot.py [--point X Y]
Salida: una línea JSON con `window`, `app`, `elements` (tipo, nombre y extents de
escritorio) y `pointed` (el control bajo el punto señalado, si se pasa).
Si falta PyGObject, imprime una línea que empieza con `ERROR`.

Medido el 24/10/2026: Daimon (WebKitGTK) da ~140 controles con nombre, ZapZap (Qt)
~100, y las apps Electron (Claude, Codex) 0: ahí los ojos son la imagen.
"""

import json
import sys

try:
    import gi

    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
except (ImportError, ValueError):
    print("ERROR falta PyGObject (gi) con Atspi en el Python del sistema")
    sys.exit(0)

MAX_ELEMENTS = 70
MAX_DEPTH = 30
MAX_CHILDREN = 300
INTERACTIVE = {
    Atspi.Role.PUSH_BUTTON,
    Atspi.Role.TOGGLE_BUTTON,
    Atspi.Role.ENTRY,
    Atspi.Role.TEXT,
    Atspi.Role.PASSWORD_TEXT,
    Atspi.Role.LINK,
    Atspi.Role.MENU_ITEM,
    Atspi.Role.CHECK_BOX,
    Atspi.Role.RADIO_BUTTON,
    Atspi.Role.PAGE_TAB,
    Atspi.Role.COMBO_BOX,
    Atspi.Role.LIST_ITEM,
}


STATE_WORDS = [
    (getattr(Atspi.StateType, state, None), word)
    for state, word in (
        ("SELECTED", "seleccionado"),
        ("CHECKED", "marcado"),
        ("PRESSED", "apretado"),
        ("EXPANDED", "abierto"),
    )
]


def describe(node) -> dict:
    ext = node.get_extents(Atspi.CoordType.SCREEN)
    described = {
        "type": node.get_role_name(),
        "name": (node.get_name() or "")[:120],
        "x": ext.x,
        "y": ext.y,
        "w": ext.width,
        "h": ext.height,
    }
    # El estado deja confirmar un clic sin pedir la captura (pintar con números, 17/12).
    states = node.get_state_set()
    words = [word for state, word in STATE_WORDS if state is not None and states.contains(state)]
    if words:
        described["state"] = words
    return described


def active_window():
    desktop = Atspi.get_desktop(0)
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app is None:
            continue
        for j in range(app.get_child_count()):
            window = app.get_child_at_index(j)
            if window is not None and window.get_state_set().contains(Atspi.StateType.ACTIVE):
                return app, window
    return None, None


FOCUSED: dict = {}


def collect(window) -> list[dict]:
    """Los controles a la vista; de paso anota en FOCUSED el que tiene el foco."""
    found: list[dict] = []

    def visit(node, depth: int) -> None:
        # Lleno el cupo, se sigue bajando hasta encontrar el foco: la guarda de contraseñas lo
        # necesita aunque el campo esté debajo de un menú largo.
        if node is None or depth > MAX_DEPTH or (len(found) >= MAX_ELEMENTS and FOCUSED):
            return
        try:
            states = node.get_state_set()
            if node.get_role() in INTERACTIVE and states.contains(Atspi.StateType.FOCUSED):
                FOCUSED.update(describe(node))
            if (
                node.get_role() in INTERACTIVE
                and states.contains(Atspi.StateType.SHOWING)
                and len(found) < MAX_ELEMENTS
            ):
                found.append(describe(node))
            for k in range(min(node.get_child_count(), MAX_CHILDREN)):
                visit(node.get_child_at_index(k), depth + 1)
        except Exception:  # noqa: BLE001 - un nodo que se va a mitad del recorrido no corta la lectura
            return

    visit(window, 0)
    return found


def pointed(window, x: int, y: int) -> dict | None:
    """El control más chico cuya caja contiene el punto, bajando sólo por las cajas que lo contienen.

    No usa `get_accessible_at_point`: WebKitGTK (la ventana de Daimon) no lo contesta
    (24/10), y Qt sí. Este recorrido anda igual en los dos.
    """
    best = None
    best_area = None

    def visit(node, depth: int) -> None:
        nonlocal best, best_area
        if node is None or depth > MAX_DEPTH:
            return
        try:
            ext = node.get_extents(Atspi.CoordType.SCREEN)
            inside = (
                ext.width > 0 and ext.height > 0 and ext.x <= x < ext.x + ext.width and ext.y <= y < ext.y + ext.height
            )
            # Un contenedor sin caja (0x0) no descarta a sus hijos: se baja igual.
            if not inside and ext.width > 0 and ext.height > 0:
                return
            if inside and (node.get_role() in INTERACTIVE or node.get_name()):
                area = ext.width * ext.height
                if best_area is None or area <= best_area:
                    best, best_area = node, area
            for k in range(min(node.get_child_count(), MAX_CHILDREN)):
                visit(node.get_child_at_index(k), depth + 1)
        except Exception:  # noqa: BLE001
            return

    visit(window, 0)
    return describe(best) if best is not None else None


def main() -> None:
    point = None
    if len(sys.argv) == 4 and sys.argv[1] == "--point":
        point = (int(sys.argv[2]), int(sys.argv[3]))
    app, window = active_window()
    if window is None:
        print(json.dumps({"window": "", "app": "", "elements": [], "pointed": None}))
        return
    print(
        json.dumps(
            {
                "window": window.get_name() or "",
                "app": app.get_name() or "",
                "elements": collect(window),
                "pointed": pointed(window, *point) if point else None,
                "focused": FOCUSED or None,
                # La caja de la ventana: en (0,0) delata coordenadas relativas (apps nativas de Wayland).
                "box": {k: v for k, v in describe(window).items() if k in ("x", "y", "w", "h")},
            },
            ensure_ascii=False,
        )
    )


main()
