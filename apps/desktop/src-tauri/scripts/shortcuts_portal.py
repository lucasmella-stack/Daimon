#!/usr/bin/env python3
"""Los atajos globales de Daimon, pedidos al sistema por el portal GlobalShortcuts.

En GNOME sobre Wayland una app no puede capturar teclas con el foco en otra
ventana: los atajos se le piden al sistema, que muestra SU diálogo una vez para
que la persona los apruebe (y cambie las teclas si quiere) y después avisa cada
vez que se aprietan o se sueltan. La sesión vive mientras viva este proceso: si
se cierra, los atajos dejan de existir. Por eso queda corriendo.

Uso: shortcuts_portal.py <id_de_app> <id> <tecla_preferida> <descripción> [...]
     (de a tres por atajo; la tecla va como "ALT+z")

Salida, una línea por novedad (la lee `holds.rs`):
  repeat <1|0> <retardo_ms> <intervalo_ms>   cómo repite el teclado del sistema
  bound <id> <texto del atajo>               aprobado, y con qué teclas quedó
  activated <id> / deactivated <id>          lo que avisa el sistema, sin interpretar
  failed <motivo>                            no hay atajos; el proceso termina
Termina solo cuando se le cierra la entrada: la app que lo lanzó ya no está.
"""
import os
import sys

from gi.repository import Gio, GLib

PORTAL = "org.freedesktop.portal.Desktop"
PATH = "/org/freedesktop/portal/desktop"
SHORTCUTS = "org.freedesktop.portal.GlobalShortcuts"
REGISTRY = "org.freedesktop.host.portal.Registry"
KEYBOARD = "org.gnome.desktop.peripherals.keyboard"
FAILED = 4


def say(*words: object) -> None:
    print(*words, flush=True)


def fail(reason: str) -> None:
    say("failed", reason)
    sys.exit(FAILED)


if len(sys.argv) < 5 or (len(sys.argv) - 2) % 3:
    fail("faltan los atajos")
app_id = sys.argv[1]
wanted = [tuple(sys.argv[i : i + 3]) for i in range(2, len(sys.argv), 3)]

try:
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
except GLib.Error as exc:
    fail(f"no hay bus de sesión: {exc.message}")
sender = bus.get_unique_name()[1:].replace(".", "_")
loop = GLib.MainLoop()


def repeat_settings() -> str:
    # Sin el esquema (otro escritorio) no se sabe cómo repite: se dice que no repite,
    # y quien lee no usa el silencio para dar una tecla por soltada.
    source = Gio.SettingsSchemaSource.get_default()
    if source is None or source.lookup(KEYBOARD, True) is None:
        return "repeat 0 0 0"
    keyboard = Gio.Settings.new(KEYBOARD)
    return f"repeat {int(keyboard.get_boolean('repeat'))} {keyboard.get_uint('delay')} {keyboard.get_uint('repeat-interval')}"


def request(method: str, body, token: str, on_done) -> None:
    """Una llamada al portal: la respuesta llega después, como señal, en una ruta que se sabe de antemano."""

    def done(_bus, _sender, _path, _iface, _signal, params):
        code, results = params.unpack()
        on_done(code, results)

    bus.signal_subscribe(PORTAL, "org.freedesktop.portal.Request", "Response", f"{PATH}/request/{sender}/{token}", None, 0, done)
    try:
        bus.call_sync(PORTAL, PATH, SHORTCUTS, method, body, None, 0, -1, None)
    except GLib.Error as exc:
        fail(f"el sistema no ofrece atajos globales: {exc.message}")


def on_signal(_bus, _sender, _path, _iface, name, params):
    say(name.lower(), params.unpack()[1])


def created(code: int, results: dict) -> None:
    if code != 0:
        fail("el sistema no abrió la sesión de atajos")
    session = results["session_handle"]
    for name in ("Activated", "Deactivated"):
        bus.signal_subscribe(PORTAL, SHORTCUTS, name, PATH, None, 0, on_signal)

    def bound(code: int, results: dict) -> None:
        if code != 0:
            fail("no aprobaste los atajos de Daimon")
        say(repeat_settings())
        for ident, props in results.get("shortcuts", []):
            say("bound", ident, props.get("trigger_description", ""))

    shortcuts = [
        (ident, {"description": GLib.Variant("s", description), "preferred_trigger": GLib.Variant("s", trigger)})
        for ident, trigger, description in wanted
    ]
    body = GLib.Variant("(oa(sa{sv})sa{sv})", (session, shortcuts, "", {"handle_token": GLib.Variant("s", "daimonbind")}))
    request("BindShortcuts", body, "daimonbind", bound)


# El portal decide quién pide por la unidad de systemd que lanzó el proceso: abierta desde
# una terminal o desde otra app, Daimon quedaba con otro nombre y lo ya aprobado no se
# reconocía (el diálogo volvía a salir). Registrarse con el nombre de su .desktop lo deja
# fijo. Tiene que ser la primera llamada al portal; donde no existe, se sigue sin ella.
try:
    bus.call_sync(PORTAL, PATH, REGISTRY, "Register", GLib.Variant("(sa{sv})", (app_id, {})), None, 0, 5000, None)
except GLib.Error:
    pass

# La app que lo lanzó le deja la entrada abierta; cuando se cierra, la app ya no está.
GLib.io_add_watch(sys.stdin.fileno(), GLib.PRIORITY_DEFAULT, GLib.IOCondition.HUP | GLib.IOCondition.ERR, lambda *_: loop.quit() or False)

options = {"handle_token": GLib.Variant("s", "daimoncreate"), "session_handle_token": GLib.Variant("s", f"daimon{os.getpid()}")}
request("CreateSession", GLib.Variant("(a{sv})", (options,)), "daimoncreate", created)
loop.run()
