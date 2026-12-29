"""Usa la app instalada como la usaría una persona, en Linux o en Windows, y dice qué anda.

    ensayo.py <carpeta del programa> [paso ...]

`boton` se pide aparte: actualiza la app a ENSAYO_PAQUETE. La app tiene que estar abierta. Le habla por las mismas puertas que la ventana: la voz dice una frase y el
oído la escribe, chatea con una nube de mentira que vive acá, programa en un repo, le pone un horario a un
bot, y baja y usa un modelo local. Deja lo que probó en la carpeta de la persona: es para una compu descartable.
"""

from __future__ import annotations

import ctypes
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import ClassVar

WINDOWS = os.name == "nt"
#: La página de la ventana: es quien pide, y el host sólo le contesta a ella.
ORIGIN = "http://tauri.localhost" if WINDOWS else "tauri://localhost"
PHRASE = "Hola, soy Daimon y vivo en tu computadora."
MODEL = "qwen3-1.7b"
#: Lo que el agente escribe y corre: dice si leyó el archivo y si llega al motor de Daimon, que el encierro no deja.
LOOK = """import pathlib, socket
with socket.socket() as door:
    door.settimeout(3)
    loose = door.connect_ex(("127.0.0.1", {port})) == 0
print(pathlib.Path("saludo.txt").read_text().strip(), "suelto" if loose else "encerrado")
"""


class App:
    def __init__(self, program: Path) -> None:
        lines = (
            (program / "services/host/.env").read_text(encoding="utf-8").splitlines()
        )
        env = dict(line.split("=", 1) for line in lines if "=" in line)
        self.program = program
        self.port = {
            key[7:-5]: int(value)
            for key, value in env.items()
            if re.fullmatch(r"DAIMON_\w+_PORT", key)
        }

    def ask(
        self,
        method: str,
        path: str,
        body: object = None,
        *,
        port: str = "HOST",
        timeout: float = 60,
        raw=False,
    ):
        data = (
            body
            if isinstance(body, bytes)
            else None
            if body is None
            else json.dumps(body).encode()
        )
        kind = "application/json"
        if isinstance(body, bytes):
            kind = "multipart/form-data; boundary=corte"
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.port[port]}{path}",
            data,
            {"Origin": ORIGIN, "Content-Type": kind},
            method=method,
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as answer:
                content = answer.read()
        except urllib.error.HTTPError as error:
            raise AssertionError(
                f"{method} {path}: {error.code} {error.read()[:300].decode(errors='replace')}"
            ) from None
        return content if raw else json.loads(content or b"null")


def until(condition, seconds: float, what: str):
    limit, last = time.monotonic() + seconds, ""
    while time.monotonic() < limit:
        try:
            if value := condition():
                return value
        except Exception as error:  # noqa: BLE001 - mientras prende, puede fallar de cualquier forma
            last = f" ({type(error).__name__}: {error})"
        time.sleep(0.5)
    raise AssertionError(f"en {seconds:.0f} s no llegó {what}{last}"[:900])


class Cloud(BaseHTTPRequestHandler):
    """Un proveedor con el formato de OpenAI: saluda, y si le dan herramientas escribe dos archivos y corre uno."""

    script = ""
    #: Lo que contestó cada herramienta en la conversación más larga: después viene la de quien revisa.
    results: ClassVar[list[str]] = []

    def log_message(self, *_args) -> None:
        pass

    def _send(self, body: bytes, kind: str = "application/json") -> None:
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        self._send(
            json.dumps(
                {"object": "list", "data": [{"id": "nube", "object": "model"}]}
            ).encode()
        )

    def do_POST(self) -> None:
        asked = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        results = [
            json.dumps(message["content"], ensure_ascii=False)
            for message in asked["messages"]
            if message.get("role") == "tool"
        ]
        done = len(results)
        tools = {tool["function"]["name"] for tool in asked.get("tools") or []}
        Cloud.results = max(Cloud.results, results, key=len)
        python = "python" if WINDOWS else "python3"
        steps = [
            ("file_write", {"path": "saludo.txt", "content": "hola\n"}),
            ("file_write", {"path": "mirar.py", "content": self.script}),
            ("run_command", {"command": f"{python} mirar.py"}),
        ]
        message: dict = {
            "role": "assistant",
            "content": "Hola, contesta la nube de mentira.",
        }
        if done < len(steps) and steps[done][0] in tools:
            name, arguments = steps[done]
            call = {
                "id": f"p{done}",
                "type": "function",
                "function": {"name": name, "arguments": json.dumps(arguments)},
            }
            message = {"role": "assistant", "content": None, "tool_calls": [call]}
        end = "tool_calls" if "tool_calls" in message else "stop"
        base = {"id": "x", "model": "nube"}
        if not asked.get("stream"):
            usage = {"prompt_tokens": 5, "completion_tokens": 5, "total_tokens": 10}
            choice = {"index": 0, "message": message, "finish_reason": end}
            return self._send(
                json.dumps(
                    {
                        **base,
                        "object": "chat.completion",
                        "choices": [choice],
                        "usage": usage,
                    }
                ).encode()
            )
        delta = {
            **message,
            "tool_calls": [
                {"index": 0, **call} for call in message.get("tool_calls", [])
            ],
        }
        chunks = [
            {"index": 0, "delta": delta, "finish_reason": None},
            {"index": 0, "delta": {}, "finish_reason": end},
        ]
        events = [
            json.dumps({**base, "object": "chat.completion.chunk", "choices": [choice]})
            for choice in chunks
        ]
        return self._send(
            "".join(f"data: {event}\n\n" for event in [*events, "[DONE]"]).encode(),
            "text/event-stream",
        )


def abre(app: App) -> str:
    until(lambda: app.ask("GET", "/v1/chats") is not None, 180, "el motor")
    return ""


def servicios(app: App) -> str:
    launcher = ["bash", "scripts/daimon"]
    if WINDOWS:
        launcher = [
            "powershell.exe",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            "scripts/daimon.ps1",
        ]
    done = subprocess.run(
        [*launcher, "status"],
        cwd=app.program,
        capture_output=True,
        text=True,
        errors="replace",
        check=False,
    )
    return "\n" + (done.stdout + done.stderr).strip()


def voz(app: App) -> str:
    until(lambda: app.ask("GET", "/v1/health", port="VOICE"), 60, "la voz")
    app.wav = app.ask(
        "POST",
        "/v1/tts",
        {"text": PHRASE, "voice_id": "marvin-piper"},
        port="VOICE",
        raw=True,
    )
    assert app.wav[:4] == b"RIFF" and len(app.wav) > 40_000, (
        f"{len(app.wav)} bytes: {app.wav[:200]!r}"
    )
    return f"{len(app.wav) // 1024} KB"


def oido(app: App) -> str:
    if not hasattr(app, "wav"):
        voz(app)
    app.ask("POST", "/v1/senses/whisper/base/install?activate=true")

    until(
        lambda: app.ask("GET", "/v1/senses/whisper").get("running") == "base",
        180,
        "el oído",
    )
    part = 'Content-Disposition: form-data; name="{}"'
    body = b"".join([
        f"--corte\r\n{part.format('language')}\r\n\r\nes\r\n".encode(),
        f"--corte\r\n{part.format('file')}; filename=\"a.wav\"\r\nContent-Type: audio/wav\r\n\r\n".encode(),
        app.wav,
        b"\r\n--corte--\r\n",
    ])  # fmt: skip
    heard = until(
        lambda: app.ask("POST", "/inference", body, port="WHISPER"),
        60,
        "la transcripción",
    )["text"].strip()
    assert "computadora" in heard.lower(), f"entendió «{heard}»"
    return f"entendió «{heard}»"


def nube(app: App) -> str:
    server = ThreadingHTTPServer(("127.0.0.1", 0), Cloud)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/v1"
    connection = app.ask("POST", "/v1/provider-connections", {
        "provider": "custom", "label": "Nube de prueba", "base_url": url, "default_model": "nube", "api_key": "clave-de-mentira",
    })["id"]  # fmt: skip
    app.ask("POST", f"/v1/provider-connections/{connection}/activate", {})
    app.ask("PUT", "/v1/policy", {"mode": "cloud_always"})
    started = time.monotonic()
    said = chat(app, "hola, contame algo de vos", "cloud_always")
    assert "nube de mentira" in said, said[:300]
    return f"contestó en {time.monotonic() - started:.1f} s"


def chat(app: App, text: str, mode: str) -> str:
    raw = app.ask("POST", "/v1/chat/completions", {
        "messages": [{"role": "user", "content": text}], "stream": True, "routing_mode": mode,
        "session_id": str(uuid.uuid4()), "remember": False,
    }, timeout=240, raw=True)  # fmt: skip
    said = ""
    for line in raw.decode("utf-8").splitlines():
        if line.startswith("data: {"):
            event = json.loads(line[6:])
            for choice in event.get("choices") or []:
                said += (choice.get("delta") or {}).get("content") or ""
    return said


def codigo(app: App) -> str:
    folder = Path.home() / "Proyectos" / f"tienda-{uuid.uuid4().hex[:6]}"
    folder.mkdir(parents=True)
    (folder / "stock.txt").write_text("remeras: 12\n", encoding="utf-8")
    git = [
        shutil.which("git") or str(app.program / "git/cmd/git.exe"),
        "-C",
        str(folder),
        "-c",
        "user.name=ensayo",
        "-c",
        "user.email=ensayo@example.com",
    ]
    for order in (["init", "-q"], ["add", "-A"], ["commit", "-qm", "inicio"]):
        subprocess.run([*git, *order], check=True)
    Cloud.script, Cloud.results = LOOK.format(port=app.port["HOST"]), []
    started = time.monotonic()
    created = app.ask("POST", "/v1/agent-kernel/coding-runs", {
        "objective": "agregá un saludo", "workspace": str(folder), "run_mode": "auto", "short": True, "model_ref": "cloud",
        "idempotency_key": uuid.uuid4().hex,
    })  # fmt: skip
    run = created["run"]["id"]

    def finished():
        state = app.ask("GET", f"/v1/agent-kernel/runs/{run}")
        return (
            state
            if state["status"]
            in ("completed", "failed", "cancelled", "awaiting_approval")
            else None
        )

    state = until(finished, 120, "la corrida")
    failed = [task.get("error") for task in state["tasks"] if task.get("error")]
    assert state["status"] == "completed", f"{state['status']}: {failed}"
    diff = app.ask("GET", f"/v1/agent-kernel/coding-runs/{run}/diff")
    assert "saludo.txt" in json.dumps(diff), json.dumps(diff)[:600]
    took, said = time.monotonic() - started, Cloud.results[-1]
    assert "hola " in said, f"el comando no corrió: {said[:600]}"
    # En Windows todavía no hay con qué encerrar lo que corre un agente (docs/guides/beta.md).
    assert WINDOWS or "encerrado" in said, said[:600]
    how = "encerrado" if "encerrado" in said else "sin encierro"
    return f"escribió y corrió un comando, {how}, en {took:.1f} s"


def horario(app: App) -> str:
    code = "from daimon_host.bots.schedule import *; import datetime as d; now = d.datetime.now(d.UTC); print(describe_schedule(parse_schedule('todos los días a las 9', now=now, tz='Europe/Madrid')))"
    done = subprocess.run(
        [sys.executable, "-X", "utf8", "-c", code],
        cwd=app.program / "services/host",
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 0, done.stderr[-400:]
    return done.stdout.strip()


def modelo(app: App) -> str:
    started = time.monotonic()
    app.ask("POST", f"/v1/models/{MODEL}/download?use=true")

    app.switch = {}

    def settled() -> bool:
        report = app.ask("GET", "/v1/models/catalog")
        app.switch = report.get("switch") or {}
        return app.switch.get("state") == "error" or any(
            m["id"] == MODEL and m["active"] for m in report["models"]
        )

    try:
        until(settled, 600, "el modelo en uso")
    except AssertionError as error:
        raise AssertionError(f"{error}; {app.switch}") from None
    assert app.switch.get("state") != "error", app.switch
    ready = time.monotonic() - started
    until(lambda: app.ask("GET", "/health", port="LLM"), 120, "el motor del modelo")
    app.ask("PUT", "/v1/policy", {"mode": "local_always"})
    started = time.monotonic()
    said = chat(
        app, "Decime en una frase cuál es la capital de Francia.", "local_always"
    )
    assert "par" in said.lower(), f"dijo «{said[:300]}»"
    return f"listo en {ready:.0f} s; contestó en {time.monotonic() - started:.1f} s: «{said.strip()[:90]}»"


class GitHub(BaseHTTPRequestHandler):
    """La página de versiones de Daimon, con una sola: la 99.0.0, que trae `package`."""

    package: Path

    def log_message(self, *_args) -> None:
        pass

    def do_HEAD(self) -> None:
        self.send_response(302)
        self.send_header("Location", "/releases/tag/v99.0.0")
        self.end_headers()

    def do_GET(self) -> None:
        name = self.path.rpartition("/")[2]
        assert name in ("SHA256SUMS", self.package.name), self.path
        self.send_response(200)
        if name == "SHA256SUMS":
            with self.package.open("rb") as file:
                digest = hashlib.file_digest(file, "sha256").hexdigest()
            self.end_headers()
            self.wfile.write(f"{digest}  {self.package.name}\n".encode())
            return
        self.send_header("Content-Length", str(self.package.stat().st_size))
        self.end_headers()
        with self.package.open("rb") as file:
            shutil.copyfileobj(file, self.wfile, 1024 * 1024)


def launcher(app: App, action: str) -> None:
    command = ["daimon", action]
    if WINDOWS:
        script = str(app.program / "scripts/daimon.ps1")
        command = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass"]
        command += ["-File", script, action]
    quiet = subprocess.DEVNULL
    # Sin un modelo local, `up` levanta todo lo demás y avisa con un 1.
    subprocess.run(
        command, stdin=quiet, stdout=quiet, stderr=quiet, timeout=240, check=False
    )


def boton(app: App) -> str:
    """El botón de actualizar, de la versión 0.0.1 a la de ENSAYO_PAQUETE, con un GitHub de mentira.

    Se corre con un Python que no sea el de la app: al actualizar, ése se reemplaza.
    """
    GitHub.package = Path(os.environ["ENSAYO_PAQUETE"])
    github = ThreadingHTTPServer(("127.0.0.1", 0), GitHub)
    threading.Thread(target=github.serve_forever, daemon=True).start()
    # La app mira siempre el GitHub de Daimon: a esta copia, que se va a reemplazar, se le cambia la dirección.
    source = app.program / "services/host/daimon_host/app_update.py"
    text, real = (
        source.read_text(encoding="utf-8"),
        "https://github.com/lucasmella-stack/Daimon",
    )
    assert text.count(f'"{real}"') == 1, "app_update.py ya no dice la dirección así"
    text = text.replace(real, f"http://127.0.0.1:{github.server_port}")
    source.write_text(
        text.replace("RETRY_SECS = 60.0", "RETRY_SECS = 1.0"), encoding="utf-8"
    )
    for compiled in source.parent.glob("__pycache__/app_update.*"):
        compiled.unlink()
    if WINDOWS:  # en Linux la versión es la del paquete: ahí se instala antes uno viejo
        (app.program / "VERSION").write_text("0.0.1 ensayo\n", encoding="utf-8")
    launcher(app, "down")
    launcher(app, "up")

    def report() -> dict:
        app.update = app.ask("GET", "/v1/app-update", timeout=5)
        return app.update

    until(lambda: report()["available"], 90, "el aviso de la versión nueva")
    assert app.update["current"] == "0.0.1", app.update
    started = time.monotonic()
    app.ask("POST", "/v1/app-update")
    try:
        until(
            lambda: report()["current"] != "0.0.1" or app.update["error"],
            300,
            "la versión nueva",
        )
    except AssertionError as error:
        raise AssertionError(f"{error}; {app.update}") from None
    assert not app.update["error"], app.update
    assert real in source.read_text(encoding="utf-8"), "el programa no se reemplazó"
    return f"quedó {app.update['current']} en {time.monotonic() - started:.0f} s"


def ventana(app: App) -> str:
    """Lo mismo que `nube`, pero escrito en la ventana de verdad. WebView2 se deja manejar; WebKitGTK, no."""
    from playwright.sync_api import sync_playwright

    with sync_playwright() as play:
        browser = until(
            lambda: play.chromium.connect_over_cdp(
                "http://127.0.0.1:9222", timeout=5_000
            ),
            60,
            "la ventana",
        )
        page = next(
            page for page in browser.contexts[0].pages if "window=" not in page.url
        )
        try:
            enter = page.get_by_role("button", name="Continuar sin cuenta")
            box = page.get_by_placeholder("Escribí un mensaje...")
            enter.or_(box).first.wait_for(timeout=60_000)
            if enter.is_visible():
                enter.click()
            if not box.is_visible():
                page.get_by_role("button", name="Chat", exact=True).first.click()
            box.fill("hola desde la ventana")
            box.press("Enter")
            page.get_by_text("nube de mentira").first.wait_for(timeout=30_000)
        finally:
            page.screenshot(path=os.environ.get("ENSAYO_CAPTURA", "ventana.png"))
        return page.url


STEPS = {
    step.__name__: step
    for step in (abre, servicios, voz, oido, nube, codigo, horario, modelo)
}
APART = {"boton": boton}
# Con permisos de administrador WebView2 no hace caso de su variable de entorno, y la ventana no se deja manejar.
if WINDOWS and not ctypes.windll.shell32.IsUserAnAdmin():
    STEPS["ventana"] = ventana


def main() -> int:
    app = App(Path(sys.argv[1]))
    chosen = [(STEPS | APART)[name] for name in sys.argv[2:]] or list(STEPS.values())
    failed = 0
    for step in chosen:
        started = time.monotonic()
        try:
            mark, detail = "bien", step(app)
        except Exception as error:  # noqa: BLE001 - se prueban todos y se dice cuáles fallaron
            failed += 1
            mark, detail = "FALLA", f"{type(error).__name__}: {error}"
        print(
            f"{mark:5}  {step.__name__:10} {time.monotonic() - started:6.1f} s  {detail}",
            flush=True,
        )
    return min(failed, 1)


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    raise SystemExit(main())
