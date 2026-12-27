#!/usr/bin/env python3
"""La estela de Daimon: dibuja sobre todas las pantallas mientras Daimon mira.

Una ventana override-redirect (`Gtk.WindowType.POPUP`) transparente por pantalla, del tamaño
de su área de trabajo, en XWayland. En GNOME sobre Wayland una ventana normal no se puede
ubicar en otra pantalla, y ponerla a pantalla completa se anima y esconde las barras; estas
no se animan, no piden el teclado y se ubican exacto (probado el 18/10/2026).

Uso: DAIMON_ESTELA_COLOR=#rrggbb estela_overlay.py   (se fuerza XWayland adentro)
Entrada, una orden por línea:  start voz | start texto | stop  (otra cosa se ignora: `ping`).
  hole x y w h                           dónde está la pantallita: la capa no toma el mouse ahí,
                                         así su dedo la apaga (`hole` solo, o mal escrito, lo borra)
El modo sólo le importa a la pantallita; acá las dos dibujan igual.
Salida, un JSON por línea (lo lee `estela.rs`):
  {"ev":"ready"}                         listo para dibujar
  {"ev":"pointer","x":..,"y":..}         dónde está el mouse (como mucho 30 por segundo)
  {"ev":"stroke","points":[[x,y],...]}   un trazo con el botón izquierdo, al soltarlo
  {"ev":"cancel"}                        click derecho
  {"ev":"idle"}                          20 s sin trazos: ya escondió la capa
La espera la cuenta este proceso y no la pantallita: la capa la tapa, y WebKitGTK frena los
relojes de una ventana tapada (la capa quedaba tomando el mouse sin salida).
Coordenadas: píxeles lógicos del escritorio. Termina cuando se le cierra la entrada.
"""
import json
import math
import os
import sys
import time

os.environ["GDK_BACKEND"] = "x11"
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
import cairo
from gi.repository import Gdk, GLib, Gtk

# El color lo decide el Rust (`ESTELA_COLOR` en estela.rs), que es el mismo del shell: sin él
# no se dibuja con uno inventado.
_HEX = os.environ["DAIMON_ESTELA_COLOR"].lstrip("#")
COLOR = tuple(int(_HEX[i : i + 2], 16) / 255 for i in (0, 2, 4))
FADE_S = 0.45
POINTER_EVERY_S = 1 / 30
STROKE_WIDTH = 5.0
IDLE_S = float(os.environ.get("DAIMON_ESTELA_IDLE_S", "20"))

state = {
    "active": False,
    "trail": [],
    "strokes": [],
    "current": None,
    "pointer": None,
    "told": 0.0,
    "since": 0.0,
    "hole": None,
}
# Cada capa con su área de trabajo (x, y, ancho, alto) en el escritorio.
windows: list[tuple[Gtk.Window, tuple[int, int, int, int]]] = []


def parse_hole(args: list[str]) -> tuple[int, int, int, int] | None:
    """El hueco de `hole x y w h`; sin medidas, o con alguna que no sirve, no hay hueco."""
    try:
        x, y, w, h = (int(arg) for arg in args)
    except ValueError:
        return None
    return (x, y, w, h) if w > 0 and h > 0 else None


def input_region(area: tuple[int, int, int, int], hole: tuple[int, int, int, int] | None) -> cairo.Region:
    """Dónde toma el mouse una capa: toda su área menos la pantallita (con la
    estela prendida, el dedo de la pantallita no la apagaba porque la capa se comía el clic)."""
    x, y, width, height = area
    region = cairo.Region(cairo.RectangleInt(0, 0, width, height))
    if hole:
        hx, hy, hw, hh = hole
        region.subtract(cairo.RectangleInt(hx - x, hy - y, hw, hh))
    return region


def say(event: dict) -> None:
    sys.stdout.write(json.dumps(event, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def glow_line(cr, points, width, alpha) -> None:
    if len(points) < 2:
        return
    for w, a in ((width * 3.2, alpha * 0.18), (width * 1.8, alpha * 0.35), (width, alpha)):
        cr.set_source_rgba(*COLOR, a)
        cr.set_line_width(w)
        cr.move_to(*points[0])
        for point in points[1:]:
            cr.line_to(*point)
        cr.stroke()


def draw(_widget, cr, origin) -> bool:
    ox, oy = origin
    cr.set_operator(0)  # CLEAR: lo que no es estela queda transparente
    cr.paint()
    cr.set_operator(2)  # OVER
    cr.set_line_cap(1)
    cr.set_line_join(1)
    now = time.monotonic()
    trail = state["trail"]
    for i in range(1, len(trail)):
        alpha = 1 - (now - trail[i][2]) / FADE_S
        if alpha > 0:
            segment = [(trail[i - 1][0] - ox, trail[i - 1][1] - oy), (trail[i][0] - ox, trail[i][1] - oy)]
            glow_line(cr, segment, 2 + 6 * alpha, 0.9 * alpha)
    current = [state["current"]] if state["current"] else []
    for stroke in state["strokes"] + current:
        glow_line(cr, [(x - ox, y - oy) for x, y in stroke], STROKE_WIDTH, 0.95)
    if state["pointer"]:
        px, py = state["pointer"]
        cr.set_source_rgba(*COLOR, 0.9)
        cr.set_line_width(2)
        cr.arc(px - ox, py - oy, 9 + math.sin(now * 5.5) * 2, 0, 2 * math.pi)
        cr.stroke()
    return False


def on_motion(_widget, event) -> bool:
    point = (event.x_root, event.y_root)
    state["pointer"] = point
    state["trail"].append((*point, time.monotonic()))
    if state["current"] is not None:
        state["current"].append(point)
    now = time.monotonic()
    if now - state["told"] >= POINTER_EVERY_S:
        state["told"] = now
        say({"ev": "pointer", "x": round(point[0]), "y": round(point[1])})
    return True


def on_press(_widget, event) -> bool:
    if event.button == 3:
        say({"ev": "cancel"})
    elif event.button == 1:
        state["current"] = [(event.x_root, event.y_root)]
    return True


def on_release(_widget, event) -> bool:
    stroke = state["current"]
    if event.button == 1 and stroke is not None:
        state["current"] = None
        if len(stroke) >= 2:
            state["strokes"].append(stroke)
            state["since"] = time.monotonic()
            say({"ev": "stroke", "points": [[round(x), round(y)] for x, y in stroke]})
    return True


def tick() -> bool:
    if state["active"]:
        now = time.monotonic()
        if state["current"] is None and now - state["since"] >= IDLE_S:
            stop()
            say({"ev": "idle"})
            return True
        state["trail"] = [p for p in state["trail"] if now - p[2] < FADE_S]
        for window, _area in windows:
            window.queue_draw()
    return True


def start() -> None:
    state.update(active=True, trail=[], strokes=[], current=None, pointer=None, since=time.monotonic())
    for window, area in windows:
        window.show_all()
        window.input_shape_combine_region(input_region(area, state["hole"]))


def stop() -> None:
    state.update(active=False, trail=[], strokes=[], current=None, pointer=None)
    for window, _area in windows:
        window.hide()


def on_order(channel, condition) -> bool:
    if condition & (GLib.IO_HUP | GLib.IO_ERR):
        Gtk.main_quit()
        return False
    line = channel.readline()
    if not line:  # la app que lo lanzó ya no está
        Gtk.main_quit()
        return False
    order = line.strip().split()
    if order[:1] == ["start"] and order[1:] in (["voz"], ["texto"]):
        start()
    elif order == ["stop"]:
        stop()
    elif order[:1] == ["hole"]:
        state["hole"] = parse_hole(order[1:])
    return True


def build() -> None:
    display = Gdk.Display.get_default()
    if display is None or type(display).__name__ != "X11Display":
        print("no hay XWayland: no se puede dibujar sobre la pantalla", file=sys.stderr)
        sys.exit(1)
    screen = display.get_default_screen()
    visual = screen.get_rgba_visual()
    if visual is None or not screen.is_composited():
        print("el escritorio no deja dibujar transparente", file=sys.stderr)
        sys.exit(1)
    for index in range(display.get_n_monitors()):
        area = display.get_monitor(index).get_workarea()
        window = Gtk.Window(type=Gtk.WindowType.POPUP)
        window.set_visual(visual)
        window.set_app_paintable(True)
        window.move(area.x, area.y)
        window.resize(area.width, area.height)
        window.add_events(
            Gdk.EventMask.POINTER_MOTION_MASK | Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.BUTTON_RELEASE_MASK
        )
        window.connect("draw", draw, (area.x, area.y))
        window.connect("motion-notify-event", on_motion)
        window.connect("button-press-event", on_press)
        window.connect("button-release-event", on_release)
        windows.append((window, (area.x, area.y, area.width, area.height)))


# El Rust lo lanza con `python3 -c` (es `__main__`); las pruebas lo cargan con otro nombre para
# usar sus funciones sin armar capas.
if __name__ == "__main__":
    build()
    stdin = GLib.IOChannel.unix_new(sys.stdin.fileno())
    GLib.io_add_watch(stdin, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, on_order)
    GLib.timeout_add(16, tick)
    say({"ev": "ready"})
    Gtk.main()
