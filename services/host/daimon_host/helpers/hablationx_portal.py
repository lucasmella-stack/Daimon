#!/usr/bin/env python3
"""Ayudante de Hablationx para Linux: una sesión del portal RemoteDesktop con video continuo.

Corre en el Python del sistema (PyGObject + GStreamer). Es el único ayudante del portal: lo usan
Hablationx y las manos del acompañante (`linux_hands.py`). Para Hablationx deja un pipeline
corriendo por pantalla y manda los cuadros JPEG por stdout apenas salen; las manos lo abren con
`{"op":"start","stream":false}` y piden cuadros sueltos con `{"op":"frame","max_width":..}`. También recibe las órdenes de mouse y teclado, así que
toda la sesión live usa un solo proceso y un solo permiso.

Uso: hablationx_portal.py <archivo_token>
Entrada (una línea JSON por orden, con `id` opcional que se devuelve en la respuesta):
  {"op":"start","max_width":1280,"quality":82,"fps":12,"id":"1"}
      -> {"ev":"ready","id":"1","streams":[{node,x,y,w,h}]} y después cuadros continuos:
         {"ev":"frame","stream":i,"node":n,"x":..,"y":..,"w":..,"h":..,"image_w":..,"image_h":..,"jpeg_b64":".."}
  {"op":"motion","stream":n,"x":f,"y":f}
  {"op":"button","button":272,"down":true}
  {"op":"keysym","keysym":n,"down":true}
  {"op":"scroll","steps":n}
  {"op":"config","fps":f}                 (ajusta el ritmo de muestreo sin reabrir el permiso)
  {"op":"stop"}                           -> cierra todo
"""

import base64
import contextlib
import json
import os
import sys
import threading

import gi

gi.require_version("Gst", "1.0")
from gi.repository import Gio, GLib, Gst  # noqa: E402

PORTAL = ("org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop")
RD, SC = "org.freedesktop.portal.RemoteDesktop", "org.freedesktop.portal.ScreenCast"
KEYBOARD, POINTER, MONITOR, CURSOR_EMBEDDED, PERSIST = 1, 2, 1, 2, 2
WAIT_S = 180

token_file = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/.config/daimon/remote-desktop.token")
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
sender = bus.get_unique_name()[1:].replace(".", "_")
state = {"calls": 0, "session": None, "streams": [], "pipelines": [], "sinks": [], "fds": [], "last": []}
config = {"max_width": 1280, "quality": 82, "fps": 12.0}
out_lock = threading.Lock()
timer_id = [0]
MAIN_LOOP = [None]


class Refused(Exception):
    pass


def reply(**fields) -> None:
    with out_lock:
        sys.stdout.write(json.dumps(fields, separators=(",", ":")) + "\n")
        sys.stdout.flush()


def request(iface: str, method: str, build) -> dict:
    state["calls"] += 1
    token = f"hablationx{os.getpid()}_{state['calls']}"
    path = f"/org/freedesktop/portal/desktop/request/{sender}/{token}"
    loop = GLib.MainLoop()
    outcome = {}

    def response(_c, _s, _p, _i, _sig, args):
        outcome["code"], outcome["results"] = args.unpack()
        loop.quit()

    sub = bus.signal_subscribe(PORTAL[0], "org.freedesktop.portal.Request", "Response", path, None, 0, response)
    timer = GLib.timeout_add_seconds(WAIT_S, lambda: (loop.quit(), False)[1])
    try:
        bus.call_sync(*PORTAL, iface, method, build(token), None, 0, -1, None)
        loop.run()
    finally:
        bus.signal_unsubscribe(sub)
        with contextlib.suppress(GLib.Error):
            GLib.source_remove(timer)
    if "code" not in outcome:
        raise Refused("nadie contestó el diálogo del sistema a tiempo")
    if outcome["code"] == 1:
        raise Refused("declined")
    if outcome["code"] != 0:
        raise Refused(f"el sistema rechazó {method}")
    return outcome["results"]


def saved_token() -> str:
    try:
        with open(token_file, encoding="utf-8") as handle:
            return handle.read().strip()
    except OSError:
        return ""


def forget_token() -> None:
    import contextlib

    with contextlib.suppress(FileNotFoundError):
        os.remove(token_file)


def save_token(value: str) -> None:
    os.makedirs(os.path.dirname(token_file) or ".", exist_ok=True)
    fd = os.open(token_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(value)


def open_remote_fd():
    reply_msg, fds = bus.call_with_unix_fd_list_sync(
        *PORTAL, SC, "OpenPipeWireRemote", GLib.Variant("(oa{sv})", (state["session"], {})), None, 0, -1, None, None
    )
    fd = fds.get(reply_msg.unpack()[0])
    return fd


def build_pipelines() -> None:
    teardown_pipelines()
    state["last"] = [None] * len(state["streams"])
    for index, stream in enumerate(state["streams"]):
        fd = open_remote_fd()
        width = min(int(stream["w"]), int(config["max_width"]))
        height = max(2, round(int(stream["h"]) * width / max(1, int(stream["w"])) / 2) * 2)
        desc = (
            f"pipewiresrc fd={fd} path={stream['node']} do-timestamp=true ! "
            f"videorate drop-only=true max-rate={max(1, round(config['fps']))} ! videoconvert ! videoscale ! "
            f"video/x-raw,width={width},height={height} ! jpegenc quality={int(config['quality'])} ! "
            "appsink name=out max-buffers=1 drop=true sync=false"
        )
        try:
            pipeline = Gst.parse_launch(desc)
        except GLib.Error as exc:
            os.close(fd)
            raise Refused(f"no se pudo armar el pipeline de la pantalla {index}: {exc}") from exc
        sink = pipeline.get_by_name("out")
        state["pipelines"].append(pipeline)
        state["sinks"].append(sink)
        state["fds"].append(fd)
        pipeline.set_state(Gst.State.PLAYING)


def teardown_pipelines() -> None:
    for pipeline in state["pipelines"]:
        with contextlib.suppress(GLib.Error):
            pipeline.set_state(Gst.State.NULL)
    state["pipelines"] = []
    state["sinks"] = []
    for fd in state["fds"]:
        with contextlib.suppress(OSError):
            os.close(fd)
    state["fds"] = []


def pull_frames() -> bool:
    for index, sink in enumerate(state["sinks"]):
        sample = sink.emit("try-pull-sample", 1_000_000)
        if sample is None:
            continue
        buffer = sample.get_buffer()
        ok, info = buffer.map(Gst.MapFlags.READ)
        if not ok:
            continue
        try:
            payload = bytes(info.data)
        finally:
            buffer.unmap(info)
        if state["last"][index] == payload:
            continue
        state["last"][index] = payload
        stream = state["streams"][index]
        caps = sample.get_caps()
        width = height = 0
        if caps is not None:
            structure = caps.get_structure(0)
            ok_w, width = structure.get_int("width")
            ok_h, height = structure.get_int("height")
            if not (ok_w and ok_h):
                width = height = 0
        reply(
            ev="frame",
            stream=index,
            node=stream["node"],
            x=stream["x"],
            y=stream["y"],
            w=stream["w"],
            h=stream["h"],
            image_w=width,
            image_h=height,
            jpeg_b64=base64.b64encode(payload).decode("ascii"),
        )
    return True


def schedule_pull() -> None:
    if timer_id[0]:
        GLib.source_remove(timer_id[0])
    interval_ms = max(16, int(1000 / max(1.0, float(config["fps"]))))
    timer_id[0] = GLib.timeout_add(interval_ms, pull_frames)


def start(order: dict) -> dict:
    if "max_width" in order:
        config["max_width"] = max(160, min(3840, int(order["max_width"])))
    if "quality" in order:
        config["quality"] = max(20, min(95, int(order["quality"])))
    if "fps" in order:
        config["fps"] = max(1.0, min(60.0, float(order["fps"])))
    created = request(
        RD,
        "CreateSession",
        lambda t: GLib.Variant(
            "(a{sv})",
            (
                {
                    "handle_token": GLib.Variant("s", t),
                    "session_handle_token": GLib.Variant("s", f"hablationx{os.getpid()}"),
                },
            ),
        ),
    )
    session = created["session_handle"]
    state["session"] = session

    def devices(t):
        options = {
            "handle_token": GLib.Variant("s", t),
            "types": GLib.Variant("u", KEYBOARD | POINTER),
            "persist_mode": GLib.Variant("u", PERSIST),
        }
        if saved_token():
            options["restore_token"] = GLib.Variant("s", saved_token())
        return GLib.Variant("(oa{sv})", (session, options))

    request(RD, "SelectDevices", devices)
    request(
        SC,
        "SelectSources",
        lambda t: GLib.Variant(
            "(oa{sv})",
            (
                session,
                {
                    "handle_token": GLib.Variant("s", t),
                    "types": GLib.Variant("u", MONITOR),
                    "multiple": GLib.Variant("b", True),
                    "cursor_mode": GLib.Variant("u", CURSOR_EMBEDDED),
                },
            ),
        ),
    )
    started = request(
        RD, "Start", lambda t: GLib.Variant("(osa{sv})", (session, "", {"handle_token": GLib.Variant("s", t)}))
    )
    if int(started.get("devices", 0)) & (KEYBOARD | POINTER) != KEYBOARD | POINTER:
        forget_token()
        raise Refused("no_control")
    if started.get("restore_token"):
        save_token(started["restore_token"])
    streams = []
    for node, props in started.get("streams") or []:
        props = dict(props)
        (x, y), (w, h) = props.get("position", (0, 0)), props.get("size", (0, 0))
        streams.append({"node": node, "x": x, "y": y, "w": w, "h": h})
    if not streams:
        raise Refused("el sistema no compartió ninguna pantalla")
    state["session"], state["streams"] = session, streams
    Gst.init(None)
    # Las manos del acompañante (linux_hands) piden cuadros sueltos con `frame`: no hace falta transmitir.
    if order.get("stream", True):
        build_pipelines()
        schedule_pull()
    return {"ev": "ready", "streams": streams}


def single_frame(max_width: int) -> dict:
    """Un cuadro de cada pantalla, ahora, sin la transmisión continua (para linux_hands)."""
    shots = []
    for stream in state["streams"]:
        fd = open_remote_fd()
        try:
            image = capture_once(fd, stream, max_width)
        finally:
            os.close(fd)
        if image:
            shots.append({**{k: stream[k] for k in ("x", "y", "w", "h")}, "jpeg_b64": image})
    if not shots:
        raise Refused("ninguna pantalla mandó imagen")
    return {"ev": "frame", "shots": shots}


def capture_once(fd: int, stream: dict, max_width: int):
    scale = ""
    if stream["w"] > max_width:
        height = round(stream["h"] * max_width / stream["w"] / 2) * 2
        scale = f"! videoscale ! video/x-raw,width={max_width},height={height} "
    pipeline = Gst.parse_launch(
        f"pipewiresrc fd={os.dup(fd)} path={stream['node']} num-buffers=3 ! videoconvert {scale}! jpegenc quality=88 "
        "! appsink name=out max-buffers=1 drop=true sync=false"
    )
    sink = pipeline.get_by_name("out")
    pipeline.set_state(Gst.State.PLAYING)
    sample = sink.emit("try-pull-sample", 5 * Gst.SECOND)
    pipeline.set_state(Gst.State.NULL)
    if sample is None:
        return None
    buffer = sample.get_buffer()
    ok, info = buffer.map(Gst.MapFlags.READ)
    if not ok:
        return None
    try:
        return base64.b64encode(info.data).decode("ascii")
    finally:
        buffer.unmap(info)


def notify(method: str, signature: str, *args) -> None:
    bus.call_sync(*PORTAL, RD, method, GLib.Variant(signature, (state["session"], {}, *args)), None, 0, -1, None)


def handle_order(order) -> None:
    if not isinstance(order, dict):
        reply(ev="error", reason="la orden no es un objeto JSON")
        return
    order_id = order.get("id")
    op = order.get("op")
    if op == "start":
        try:
            result = start(order)
            reply(id=order_id, **result)
        except Exception as exc:  # noqa: BLE001 - cualquier fallo contesta, no deja al host esperando
            teardown_pipelines()
            close_session()
            reason = str(exc) if isinstance(exc, Refused) else f"{type(exc).__name__}: {exc}"
            reply(ev="error", id=order_id, reason=reason)
        return
    if state["session"] is None:
        reply(ev="error", id=order_id, reason="no hay una sesión abierta: falta start")
        return
    try:
        if op == "motion":
            notify(
                "NotifyPointerMotionAbsolute", "(oa{sv}udd)", int(order["stream"]), float(order["x"]), float(order["y"])
            )
        elif op == "button":
            notify("NotifyPointerButton", "(oa{sv}iu)", int(order["button"]), 1 if order.get("down") else 0)
        elif op == "keysym":
            notify("NotifyKeyboardKeysym", "(oa{sv}iu)", int(order["keysym"]), 1 if order.get("down") else 0)
        elif op == "scroll":
            notify("NotifyPointerAxisDiscrete", "(oa{sv}ui)", 0, int(order["steps"]))
        elif op == "frame":
            reply(id=order_id, **single_frame(int(order.get("max_width") or 1280)))
            return
        elif op == "config":
            rebuild = False
            if "max_width" in order:
                value = max(160, min(3840, int(order["max_width"])))
                if value != config["max_width"]:
                    config["max_width"] = value
                    rebuild = True
            if "quality" in order:
                value = max(20, min(95, int(order["quality"])))
                if value != config["quality"]:
                    config["quality"] = value
                    rebuild = True
            if "fps" in order:
                config["fps"] = max(1.0, min(60.0, float(order["fps"])))
            if rebuild:
                build_pipelines()
            if rebuild or "fps" in order:
                schedule_pull()
        elif op == "stop":
            teardown_pipelines()
            close_session()
            reply(ev="ok", id=order_id)
            quit_main()
            return
        else:
            reply(ev="error", id=order_id, reason=f"orden desconocida: {op}")
            return
    except (GLib.Error, Refused, KeyError, ValueError, TypeError) as exc:
        reply(ev="error", id=order_id, reason=f"{type(exc).__name__}: {exc}")
        return
    reply(ev="ok", id=order_id)


def close_session() -> None:
    if state["session"]:
        with contextlib.suppress(GLib.Error):
            bus.call_sync(
                PORTAL[0], state["session"], "org.freedesktop.portal.Session", "Close", None, None, 0, -1, None
            )
        state["session"] = None


def quit_main() -> bool:
    loop = MAIN_LOOP[0]
    if loop is not None:
        loop.quit()
    return False


def stdin_reader() -> None:
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                order = json.loads(line)
            except ValueError:
                reply(ev="error", reason="la orden no es JSON")
                continue
            GLib.idle_add(handle_order, order)
    finally:
        GLib.idle_add(shutdown)


def shutdown() -> bool:
    teardown_pipelines()
    close_session()
    return quit_main()


def main() -> None:
    thread = threading.Thread(target=stdin_reader, daemon=True)
    thread.start()
    MAIN_LOOP[0] = GLib.MainLoop()
    MAIN_LOOP[0].run()


main()
