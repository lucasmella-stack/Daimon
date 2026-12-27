#!/usr/bin/env python3
"""Una captura de la pantalla por el portal del sistema (ScreenCast) y PipeWire.

La usa Daimon para "señalar". En GNOME sobre Wayland la captura desde la ventana
de la app (getDisplayMedia) no anda: el diálogo del sistema no se engancha a una
ventana X11 y queda fuera de la vista. Acá se le pide la pantalla al sistema
directamente:

- La primera vez el sistema muestra SU diálogo y la persona elige qué compartir.
- El sistema devuelve un token; con él las veces siguientes no vuelve a preguntar.
- El puntero va dibujado en la imagen.

Uso: screen_portal.py <archivo_token> [ancho_máximo]
Salida: por stdout, una línea por pantalla compartida: `frame <x> <y> <ancho> <alto> <jpeg>`,
con dónde está esa pantalla en el escritorio (`- - - -` si el sistema no lo dice) y el JPEG en
base64. Se pueden compartir varias (la estela señala en cualquiera). La imagen nunca toca el disco.
Códigos: 0 bien · 2 la persona no aceptó · 3 venció el plazo · 4 falló la captura.
El motivo, en una línea, va por stderr.
"""
import base64
import os
import sys

import gi

gi.require_version("Gst", "1.0")
from gi.repository import Gio, GLib, Gst  # noqa: E402

OK, DECLINED, TIMED_OUT, FAILED = 0, 2, 3, 4
PORTAL = ("org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop")
SCREENCAST = "org.freedesktop.portal.ScreenCast"
# Cuánto se espera a la persona frente al diálogo del sistema.
WAIT_S = int(os.environ.get("DAIMON_SCREEN_WAIT", "120"))
FRAME_TIMEOUT_S = 10
MONITOR, CURSOR_EMBEDDED, PERSIST_UNTIL_REVOKED = 1, 2, 2

token_file = sys.argv[1]
max_width = int(sys.argv[2]) if len(sys.argv) > 2 else 1920

bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
sender = bus.get_unique_name()[1:].replace(".", "_")
loop = GLib.MainLoop()
state = {"calls": 0, "code": FAILED}


def finish(code: int, reason: str = "") -> None:
    state["code"] = code
    if reason:
        print(reason, file=sys.stderr)
    loop.quit()


def guarded(step):
    """Envuelve un paso que corre dentro del bucle de GLib.

    Una excepción en un callback de GLib no corta el programa: se imprime y el
    bucle sigue. Sin esto, un fallo a mitad de camino (falta `pipewiresrc`, no se
    puede guardar el token) dejaba al ayudante esperando hasta el plazo y la
    persona leía "nadie aceptó el diálogo" en vez del motivo.
    """

    def run(*args):
        try:
            step(*args)
        except Exception as exc:  # noqa: BLE001 - cualquier fallo termina la captura con su motivo
            finish(FAILED, f"{type(exc).__name__}: {exc}")
        return False

    return run


def request(method: str, body, on_done) -> None:
    """Llama a un método del portal y espera su respuesta, que llega como señal."""
    state["calls"] += 1
    token = f"daimon{os.getpid()}_{state['calls']}"
    path = f"/org/freedesktop/portal/desktop/request/{sender}/{token}"

    @guarded
    def response(_c, _s, _p, _i, _sig, args):
        bus.signal_unsubscribe(sub)
        code, results = args.unpack()
        if code == 1:
            return finish(DECLINED, "la persona no aceptó compartir la pantalla")
        if code != 0:
            return finish(FAILED, f"el sistema rechazó {method}")
        on_done(results)

    sub = bus.signal_subscribe(PORTAL[0], "org.freedesktop.portal.Request", "Response", path, None, 0, response)
    try:
        bus.call_sync(*PORTAL, SCREENCAST, method, body(token), None, 0, -1, None)
    except GLib.Error as exc:
        finish(FAILED, f"no se pudo hablar con el portal del sistema: {exc.message}")


def saved_token() -> str:
    try:
        with open(token_file, encoding="utf-8") as handle:
            return handle.read().strip()
    except OSError:
        # Sin token (o ilegible) es la primera vez: el sistema muestra su diálogo.
        return ""


def save_token(value: str) -> None:
    # Sólo la persona dueña lo lee: es lo que evita volver a preguntar.
    fd = os.open(token_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(value)


def create_session() -> None:
    def body(token):
        options = {"handle_token": GLib.Variant("s", token), "session_handle_token": GLib.Variant("s", f"daimon{os.getpid()}")}
        return GLib.Variant("(a{sv})", (options,))

    request("CreateSession", body, lambda results: select_sources(results["session_handle"]))


def select_sources(session: str) -> None:
    def body(token):
        options = {
            "handle_token": GLib.Variant("s", token),
            "types": GLib.Variant("u", MONITOR),
            "multiple": GLib.Variant("b", True),
            "cursor_mode": GLib.Variant("u", CURSOR_EMBEDDED),
            "persist_mode": GLib.Variant("u", PERSIST_UNTIL_REVOKED),
        }
        previous = saved_token()
        if previous:
            options["restore_token"] = GLib.Variant("s", previous)
        return GLib.Variant("(oa{sv})", (session, options))

    request("SelectSources", body, lambda _results: start(session))


def start(session: str) -> None:
    def body(token):
        return GLib.Variant("(osa{sv})", (session, "", {"handle_token": GLib.Variant("s", token)}))

    def started(results):
        streams = results.get("streams") or []
        if not streams:
            return finish(FAILED, "el sistema no entregó ninguna pantalla")
        # El token es de un solo uso: cada vez llega uno nuevo.
        fresh = results.get("restore_token")
        if fresh:
            save_token(fresh)
        try:
            reply, fds = bus.call_with_unix_fd_list_sync(
                *PORTAL, SCREENCAST, "OpenPipeWireRemote", GLib.Variant("(oa{sv})", (session, {})), None, 0, -1, None, None
            )
        except GLib.Error as exc:
            return finish(FAILED, f"no se pudo abrir el canal de video: {exc.message}")
        fd = fds.get(reply.unpack()[0])
        Gst.init(None)
        sent, reason = 0, ""
        for node, props in streams:
            props = dict(props)
            # En qué lugar del escritorio está cada pantalla: los trazos de la estela vienen en
            # coordenadas del escritorio y se dibujan encima de la que corresponde.
            place, size = props.get("position"), props.get("size")
            # Cada pantalla con su copia del canal: cerrar una no le corta el canal a la otra.
            image, reason = capture(os.dup(fd), node, size)
            # Una pantalla dormida (o la tapa cerrada) no tira las otras.
            if image is None:
                continue
            where = f"{place[0]} {place[1]} {size[0]} {size[1]}" if place and size else "- - - -"
            sys.stdout.write(f"frame {where} {image}\n")
            sent += 1
        sys.stdout.flush()
        os.close(fd)
        if sent == 0:
            return finish(FAILED, reason)
        finish(OK)

    request("Start", body, started)


def capture(fd: int, node: int, size) -> tuple[str | None, str]:
    """Un cuadro de esa pantalla, en JPEG base64, o `None` y por qué no."""
    scale = ""
    if size and size[0] > max_width:
        # Nunca se agranda: estirar píxeles no agrega información, sólo peso.
        height = round(size[1] * max_width / size[0] / 2) * 2
        scale = f"! videoscale ! video/x-raw,width={max_width},height={height} "
    pipeline = Gst.parse_launch(
        f"pipewiresrc fd={fd} path={node} num-buffers=3 ! videoconvert {scale}! jpegenc quality=92 ! appsink name=out max-buffers=1 drop=true sync=false"
    )
    sink = pipeline.get_by_name("out")
    pipeline.set_state(Gst.State.PLAYING)
    sample = sink.emit("try-pull-sample", FRAME_TIMEOUT_S * Gst.SECOND)
    pipeline.set_state(Gst.State.NULL)
    if sample is None:
        return None, "la pantalla no mandó ninguna imagen"
    buffer = sample.get_buffer()
    ok, info = buffer.map(Gst.MapFlags.READ)
    if not ok:
        return None, "no se pudo leer la imagen"
    try:
        return base64.b64encode(info.data).decode("ascii"), ""
    finally:
        buffer.unmap(info)


GLib.timeout_add_seconds(WAIT_S, lambda: finish(TIMED_OUT, "nadie aceptó el diálogo del sistema a tiempo"))
# El primer paso arranca DENTRO del bucle. Si corriera antes y fallara en el acto (un
# sistema sin portal), su `loop.quit()` caería en un bucle que todavía no corre, no haría
# nada, y el ayudante esperaría el plazo entero para terminar diciendo otra cosa.
GLib.idle_add(guarded(create_session))
loop.run()
sys.exit(state["code"])
