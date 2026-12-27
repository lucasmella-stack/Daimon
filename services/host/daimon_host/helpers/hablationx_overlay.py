#!/usr/bin/env python3
"""Overlay de Hablationx: dibuja marcas, puntero y texto sobre todas las pantallas.

Ventanas override-redirect (`Gtk.WindowType.POPUP`) transparentes, una por monitor, en XWayland;
no piden foco ni teclado y dejan pasar los clics. Corre con el Python del sistema (PyGObject +
Cairo/Pango), separado del host, igual que la estela de Daimon.

Entrada: una orden JSON por línea (stdin):
  {"op":"pointer","x":..,"y":..,"label":"..","ttl":4}
  {"op":"annotate","id":"..","kind":"circle|rectangle|arrow|text","x":..,"y":..,"w":..,"h":..,
   "to_x":..,"to_y":..,"text":"..","ttl":6}
  {"op":"say","text":"..","ttl":5}
  {"op":"cursor","x":..,"y":..,"color":"#rrggbb","glide_s":0.2}   (el cursor de Daimon; queda hasta "stop")
  {"op":"guard","on":true|false}   con la guardia arriba la capa atrapa el mouse: el primer movimiento o clic
                                   de la persona sale como {"ev":"user_input","kind":"motion|click"}
  {"op":"remove","id":".."}   |   {"op":"clear"}   |   {"op":"stop"}
Salida: {"ev":"ready"} al arrancar y {"ev":"error","reason":".."} si algo falla.
"""

import contextlib
import json
import math
import os
import sys
import threading
import time

os.environ["GDK_BACKEND"] = "x11"
import cairo
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, Gio, GLib, Gtk  # noqa: E402

try:
    import gi as _gi

    _gi.require_version("Pango", "1.0")
    _gi.require_version("PangoCairo", "1.0")
    from gi.repository import Pango, PangoCairo

    HAVE_PANGO = True
except (ImportError, ValueError):
    HAVE_PANGO = False

ACCENT = (0.0, 0.92, 1.0)
ITEMS = {}  # id -> dict con datos de dibujo y expira
STATE = {"pointer": None, "say": None, "cursor": None, "windows": [], "active": False}
GUARD = {"on": False, "origin": None, "armed_at": 0.0, "raised_at": 0.0}
# Sobre una ventana nativa de Wayland la capa (XWayland) casi no recibe el mouse: «no corta con el mouse encima
# del editor». El contador de inactividad de GNOME ve toda entrada, en cualquier ventana. Daimon
# baja la guardia mientras actúa, así que una entrada posterior a subirla es la persona.
ACTIVITY_POLL_MS = 100
# Lo que tarda el escritorio en anotar el gesto de Daimon: tras un alt+Tab anotó entradas 0,39 s después de
# subir la guardia, y con 0,3 cortaba la tarea a mitad (19/12). Lo de la persona se ve igual al rato.
ACTIVITY_MARGIN_S = 0.8
_IDLE_MONITOR: dict = {"proxy": None, "broken": False}
# Cuánto tiene que moverse el mouse para contar (el pulso de la mano no corta) y cuánto se espera al
# subir la guardia, para que el salto del propio gesto de Daimon no la dispare.
GUARD_MOVE_PX = 8
GUARD_GRACE_S = 0.15

# El cursor de Daimon: la flecha de siempre, ~1,8 veces más grande, con circuitos del color de sus ojos.
# Unidades con la punta en (0,0); CURSOR_SCALE las lleva a píxeles (alto ≈ 40 px contra ~22 del normal).
CURSOR_SCALE = 2.0
CURSOR_SHAPE = ((0, 0), (0, 17), (4, 13), (7, 20), (9.5, 19), (6.5, 12.3), (12, 12.3))
CURSOR_TRACES = (
    ((1.6, 4.6), (1.6, 11.6)),
    ((2.7, 6.4), (4.6, 8.3), (7.0, 8.3)),
    ((3.0, 10.2), (4.4, 11.6)),
    ((5.6, 13.4), (7.6, 17.9)),
)
CURSOR_BODY = (0.05, 0.07, 0.09)
LOCK = threading.Lock()
TEXT_COLOR = (1.0, 1.0, 1.0)
BG = (0.06, 0.07, 0.10)


def hex_to_rgb(value):
    try:
        value = str(value or "").lstrip("#")
        if len(value) == 6:
            return tuple(int(value[i : i + 2], 16) / 255 for i in (0, 2, 4))
    except ValueError:
        pass
    return ACCENT


def rounded_rect(cr, x, y, w, h, radius):
    cr.new_sub_path()
    cr.arc(x + w - radius, y + radius, radius, -math.pi / 2, 0)
    cr.arc(x + w - radius, y + h - radius, radius, 0, math.pi / 2)
    cr.arc(x + radius, y + h - radius, radius, math.pi / 2, math.pi)
    cr.arc(x + radius, y + radius, radius, math.pi, 3 * math.pi / 2)
    cr.close_path()


def set_color(cr, color):
    if len(color) == 4:
        cr.set_source_rgba(*color)
    else:
        cr.set_source_rgb(*color)


def draw_text(cr, text, x, y, max_width, size=15.0, color=TEXT_COLOR):
    """Texto con salto de línea; devuelve (ancho, alto) usados."""
    if HAVE_PANGO:
        layout = PangoCairo.create_layout(cr)
        desc = Pango.FontDescription(f"Sans {size}")
        layout.set_font_description(desc)
        layout.set_width(int(max_width * Pango.SCALE)) if max_width else None
        layout.set_wrap(Pango.WrapMode.WORD_CHAR)
        layout.set_text(str(text), -1)
        set_color(cr, color)
        cr.move_to(x, y)
        PangoCairo.show_layout(cr, layout)
        _ink, logical = layout.get_pixel_extents()
        return logical.width, logical.height
    set_color(cr, color)
    cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_NORMAL)
    cr.set_font_size(size)
    lines = str(text).splitlines() or [""]
    width = 0.0
    for i, line in enumerate(lines):
        cr.move_to(x, y + size + i * size * 1.3)
        cr.show_text(line)
        width = max(width, len(line) * size * 0.58)
    return (width, len(lines) * size * 1.3)


def text_size(cr, text, max_width, size=15.0):
    if HAVE_PANGO:
        layout = PangoCairo.create_layout(cr)
        layout.set_font_description(Pango.FontDescription(f"Sans {size}"))
        layout.set_width(int(max_width * Pango.SCALE))
        layout.set_wrap(Pango.WrapMode.WORD_CHAR)
        layout.set_text(str(text), -1)
        _ink, logical = layout.get_pixel_extents()
        return logical.width, logical.height
    lines = str(text).splitlines() or [""]
    return (min(max_width, max(len(line) for line in lines) * size * 0.58), len(lines) * size * 1.3)


def draw_bubble(cr, text, x, y, max_width=520, size=15.0, alpha=1.0, accent=ACCENT):
    tw, th = text_size(cr, text, max_width, size)
    pad = 12.0
    w, h = min(max_width, tw) + pad * 2, th + pad * 2
    cr.set_source_rgba(*BG, 0.88 * alpha)
    rounded_rect(cr, x, y, w, h, 12)
    cr.fill()
    cr.set_source_rgba(*accent, 0.9 * alpha)
    cr.set_line_width(2)
    rounded_rect(cr, x, y, w, h, 12)
    cr.stroke()
    draw_text(cr, text, x + pad, y + pad, max_width, size, (*TEXT_COLOR, alpha))


def draw_item(cr, item, ox, oy, now):
    ttl = float(item.get("ttl") or 6.0)
    remaining = item.get("until", now + ttl) - now
    alpha = max(0.0, min(1.0, remaining / min(1.2, ttl)))
    color = hex_to_rgb(item.get("color")) if item.get("color") else ACCENT
    kind = item.get("kind")
    x, y = item.get("x", 0) - ox, item.get("y", 0) - oy
    cr.set_source_rgba(*color, alpha)
    cr.set_line_width(3.5)
    if kind == "circle":
        cr.save()
        cr.translate(x + item.get("w", 80) / 2, y + item.get("h", 50) / 2)
        cr.scale(max(1.0, item.get("w", 80) / 2), max(1.0, item.get("h", 50) / 2))
        cr.arc(0, 0, 1.0, 0, 2 * math.pi)
        cr.restore()
        cr.stroke()
    elif kind == "rectangle":
        rounded_rect(cr, x, y, max(4, item.get("w", 80)), max(4, item.get("h", 50)), 8)
        cr.stroke()
    elif kind == "arrow":
        tx, ty = item.get("to_x", item.get("x", 0)) - ox, item.get("to_y", item.get("y", 0)) - oy
        cr.move_to(x, y)
        cr.line_to(tx, ty)
        cr.stroke()
        angle = math.atan2(ty - y, tx - x)
        for offset in (2.5, -2.5):
            cr.move_to(tx, ty)
            cr.line_to(tx - 16 * math.cos(angle + offset / 4), ty - 16 * math.sin(angle + offset / 4))
        cr.stroke()
    elif kind == "text":
        draw_bubble(cr, item.get("text", ""), x, y, size=15.0, alpha=alpha, accent=color)


def cursor_position(cursor, now):
    """Dónde va el cursor ahora: se desliza de donde estaba a donde va, frenando al llegar."""
    duration = cursor.get("dur", 0.0)
    progress = 1.0 if duration <= 0 else max(0.0, min(1.0, (now - cursor["t0"]) / duration))
    eased = 1 - (1 - progress) ** 3
    x = cursor["fx"] + (cursor["tx"] - cursor["fx"]) * eased
    y = cursor["fy"] + (cursor["ty"] - cursor["fy"]) * eased
    return x, y, progress < 1.0


def draw_cursor(cr, x, y, color):
    cr.save()
    cr.translate(x, y)
    cr.scale(CURSOR_SCALE, CURSOR_SCALE)
    cr.move_to(*CURSOR_SHAPE[0])
    for point in CURSOR_SHAPE[1:]:
        cr.line_to(*point)
    cr.close_path()
    path = cr.copy_path()
    cr.set_source_rgba(*color, 0.22)  # resplandor
    cr.set_line_width(2.6)
    cr.stroke()
    cr.append_path(path)
    cr.set_source_rgba(*CURSOR_BODY, 0.94)
    cr.fill_preserve()
    cr.set_source_rgba(*color, 1.0)
    cr.set_line_width(0.75)
    cr.set_line_join(cairo.LINE_JOIN_ROUND)
    cr.stroke()
    cr.set_line_width(0.5)
    cr.set_line_cap(cairo.LINE_CAP_ROUND)
    for trace in CURSOR_TRACES:
        cr.move_to(*trace[0])
        for point in trace[1:]:
            cr.line_to(*point)
        cr.stroke()
        for pad in (trace[0], trace[-1]):
            cr.arc(pad[0], pad[1], 0.55, 0, 2 * math.pi)
            cr.fill()
    cr.restore()


def draw_window(widget, cr, origin):
    ox, oy = origin
    cr.set_operator(cairo.OPERATOR_CLEAR)
    cr.paint()
    cr.set_operator(cairo.OPERATOR_OVER)
    now = time.monotonic()
    with LOCK:
        items = list(ITEMS.values())
        pointer = dict(STATE["pointer"]) if STATE["pointer"] else None
        say = dict(STATE["say"]) if STATE["say"] else None
        cursor = dict(STATE["cursor"]) if STATE["cursor"] else None
    for item in items:
        if item.get("until", now) > now:
            draw_item(cr, item, ox, oy, now)
    if pointer and pointer.get("until", now) > now:
        px, py = pointer["x"] - ox, pointer["y"] - oy
        remaining = pointer["until"] - now
        alpha = max(0.0, min(1.0, remaining / 0.8))
        pulse = 16 + math.sin(now * 6.0) * 3
        cr.set_source_rgba(*ACCENT, 0.95 * alpha)
        cr.set_line_width(3.5)
        cr.arc(px, py, pulse, 0, 2 * math.pi)
        cr.stroke()
        cr.arc(px, py, 4, 0, 2 * math.pi)
        cr.fill()
        if pointer.get("label"):
            draw_bubble(cr, str(pointer["label"]), px + 24, py + 18, max_width=320, size=14.0, alpha=alpha)
    if say and say.get("until", now) > now:
        remaining = say["until"] - now
        alpha = max(0.0, min(1.0, remaining / 1.0))
        _width, _height = text_size(cr, say.get("text", ""), 560, 16.0)
        sx = (widget.get_allocated_width() - min(560, _width) - 24) / 2
        sy = widget.get_allocated_height() - _height - 64
        draw_bubble(cr, say.get("text", ""), sx, sy, max_width=560, size=16.0, alpha=alpha, accent=say["color"])
    if cursor:
        cx, cy, _moving = cursor_position(cursor, now)
        draw_cursor(cr, cx - ox, cy - oy, cursor["color"])
    return False


def add_item(msg):
    now = time.monotonic()
    kind = msg.get("kind", "circle")
    item = {
        "kind": kind,
        "x": msg.get("x", 0),
        "y": msg.get("y", 0),
        "w": msg.get("w", 0),
        "h": msg.get("h", 0),
        "to_x": msg.get("to_x", msg.get("x", 0)),
        "to_y": msg.get("to_y", msg.get("y", 0)),
        "text": msg.get("text", ""),
        "color": msg.get("color"),
        "until": now + float(msg.get("ttl") or 6.0),
    }
    if kind == "circle" and not item["w"]:
        item["w"] = 90
        item["h"] = 60
    if kind == "rectangle" and not item["w"]:
        item["w"] = 140
        item["h"] = 70
    ITEMS[str(msg.get("id") or f"a{time.time_ns()}")] = item


def handle(msg):
    if not isinstance(msg, dict):
        return
    op = msg.get("op")
    now = time.monotonic()
    if op == "annotate":
        add_item(msg)
    elif op == "pointer":
        with LOCK:
            STATE["pointer"] = {
                "x": msg.get("x", 0),
                "y": msg.get("y", 0),
                "label": msg.get("label", ""),
                "until": now + float(msg.get("ttl") or 4.0),
            }
    elif op == "cursor":
        with LOCK:
            previous = STATE["cursor"]
            tx, ty = float(msg.get("x", 0)), float(msg.get("y", 0))
            if previous:
                fx, fy, _moving = cursor_position(previous, now)
            else:
                fx, fy = tx, ty
            STATE["cursor"] = {
                "fx": fx,
                "fy": fy,
                "tx": tx,
                "ty": ty,
                "t0": now,
                "dur": max(0.0, min(2.0, float(msg.get("glide_s") or 0.0))),
                "color": hex_to_rgb(msg.get("color")),
            }
    elif op == "guard":
        set_guard(msg.get("on"))
    elif op == "say":
        with LOCK:
            STATE["say"] = {
                "text": msg.get("text", ""),
                "color": hex_to_rgb(msg.get("color")) if msg.get("color") else ACCENT,
                "until": now + float(msg.get("ttl") or 5.0),
            }
    elif op == "remove":
        ITEMS.pop(str(msg.get("id")), None)
    elif op == "clear":
        ITEMS.clear()
        with LOCK:
            STATE["pointer"] = None
            STATE["say"] = None
    elif op == "stop":
        Gtk.main_quit()
        return
    for window in STATE["windows"]:
        window.queue_draw()


def tick():
    now = time.monotonic()
    changed = False
    for key in [k for k, v in list(ITEMS.items()) if v.get("until", now) <= now]:
        ITEMS.pop(key, None)
        changed = True
    with LOCK:
        if STATE["pointer"] and STATE["pointer"].get("until", now) <= now:
            STATE["pointer"] = None
            changed = True
        if STATE["say"] and STATE["say"].get("until", now) <= now:
            STATE["say"] = None
            changed = True
        visible = changed or any(v.get("until", now) > now for v in ITEMS.values())
        visible = visible or bool(STATE["pointer"]) or bool(STATE["say"])
        # Mientras el cursor se desliza hay que redibujar cada cuadro; quieto, no gasta.
        visible = visible or bool(STATE["cursor"] and cursor_position(STATE["cursor"], now)[2])
        need_redraw = visible or STATE["active"]
        STATE["active"] = visible
    if need_redraw:
        for window in STATE["windows"]:
            window.queue_draw()
    return True


def pointer_position():
    display = Gdk.Display.get_default()
    if display is None:
        return None
    _screen, x, y = display.get_default_seat().get_pointer().get_position()
    return x, y


def set_guard(on):
    """Arriba, la capa recibe el mouse; abajo, lo deja pasar a las ventanas de abajo."""
    GUARD["on"] = bool(on)
    # El origen sale del primer evento de la capa, no del seat: lo que ve XWayland puede estar viejo si el
    # mouse estaba sobre una ventana Wayland, y la guardia se disparaba sola a los 0,2 s (17/12).
    GUARD["origin"] = None
    GUARD["raised_at"] = time.monotonic()
    GUARD["armed_at"] = GUARD["raised_at"] + GUARD_GRACE_S
    for window in STATE["windows"]:
        gdk_window = window.get_window()
        if gdk_window is None:
            continue
        # PyGObject no acepta None para «toda la ventana»: va una región del tamaño de la ventana.
        size = cairo.RectangleInt(0, 0, window.get_allocated_width(), window.get_allocated_height())
        gdk_window.input_shape_combine_region(cairo.Region(size) if on else cairo.Region(), 0, 0)


def user_took_over(kind):
    if not GUARD["on"] or time.monotonic() < GUARD["armed_at"]:
        return
    set_guard(False)
    print(json.dumps({"ev": "user_input", "kind": kind}), flush=True)


def idle_seconds():
    """Hace cuánto no hay ninguna entrada en el escritorio (GNOME), o None si no se puede saber."""
    if _IDLE_MONITOR["broken"]:
        return None
    try:
        if _IDLE_MONITOR["proxy"] is None:
            _IDLE_MONITOR["proxy"] = Gio.DBusProxy.new_for_bus_sync(
                Gio.BusType.SESSION,
                Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_CONNECT_SIGNALS,
                None,
                "org.gnome.Mutter.IdleMonitor",
                "/org/gnome/Mutter/IdleMonitor/Core",
                "org.gnome.Mutter.IdleMonitor",
                None,
            )
        reply = _IDLE_MONITOR["proxy"].call_sync("GetIdletime", None, Gio.DBusCallFlags.NONE, 500, None)
        return reply.unpack()[0] / 1000.0
    except Exception as exc:  # noqa: BLE001 - sin GNOME queda sólo la guardia por la capa
        _IDLE_MONITOR["broken"] = True
        print(json.dumps({"ev": "error", "reason": f"sin monitor de inactividad: {exc}"}), flush=True)
        return None


def check_activity():
    """Con la guardia arriba: ¿hubo una entrada después de subirla? Entonces es la persona."""
    if GUARD["on"]:
        idle = idle_seconds()
        if idle is not None and time.monotonic() - idle > GUARD["raised_at"] + ACTIVITY_MARGIN_S:
            user_took_over("activity")
    return True


def on_motion(_widget, event):
    origin = GUARD["origin"]
    if origin is None or time.monotonic() < GUARD["armed_at"]:
        # Mientras dura la gracia sólo aprende dónde está el mouse (incluido el salto del gesto de Daimon).
        GUARD["origin"] = (event.x_root, event.y_root)
        return False
    if max(abs(event.x_root - origin[0]), abs(event.y_root - origin[1])) > GUARD_MOVE_PX:
        user_took_over("motion")
    return False


def on_click(_widget, _event):
    user_took_over("click")
    return True


def stdin_reader():
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            GLib.idle_add(lambda m=msg: (handle(m), False)[1])
    finally:
        GLib.idle_add(Gtk.main_quit)


def make_windows():
    display = Gdk.Display.get_default()
    if display is None:
        raise RuntimeError("no hay display gráfico (DISPLAY) para dibujar el overlay")
    for monitor in range(display.get_n_monitors()):
        geometry = display.get_monitor(monitor).get_geometry()
        window = Gtk.Window(type=Gtk.WindowType.POPUP)
        window.set_decorated(False)
        window.set_app_paintable(True)
        window.set_skip_taskbar_hint(True)
        window.set_skip_pager_hint(True)
        window.set_accept_focus(False)
        window.set_focus_on_map(False)
        window.stick()
        screen = window.get_screen()
        visual = screen.get_rgba_visual()
        if visual is not None and screen.is_composited():
            window.set_visual(visual)
        window.set_default_size(geometry.width, geometry.height)
        window.move(geometry.x, geometry.y)
        window.set_app_paintable(True)
        window.connect("draw", draw_window, (geometry.x, geometry.y))
        window.add_events(
            Gdk.EventMask.POINTER_MOTION_MASK | Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.SCROLL_MASK
        )
        window.connect("motion-notify-event", on_motion)
        window.connect("button-press-event", on_click)
        window.connect("scroll-event", on_click)
        window.realize()
        gdk_window = window.get_window()
        if gdk_window is not None:
            with contextlib.suppress(TypeError, AttributeError):
                gdk_window.input_shape_combine_region(cairo.Region(), 0, 0)
        window.show_all()
        STATE["windows"].append(window)
    if not STATE["windows"]:
        raise RuntimeError("el display no informó ningún monitor")


def main():
    try:
        make_windows()
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ev": "error", "reason": f"{type(exc).__name__}: {exc}"}), flush=True)
        return
    print(json.dumps({"ev": "ready"}), flush=True)
    threading.Thread(target=stdin_reader, daemon=True).start()
    GLib.timeout_add(33, tick)
    GLib.timeout_add(ACTIVITY_POLL_MS, check_activity)
    Gtk.main()


if __name__ == "__main__":
    main()
