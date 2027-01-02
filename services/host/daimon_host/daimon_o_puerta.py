"""La puerta única de Daimon-O: un solo modelo, `daimon-o`, que elige solo cuál de los cuatro contesta.

Daimon-O son dos motores (`scripts/daimon-o`): el núcleo en :8005, con `daimon-charla`, `daimon-ocr`
y `daimon-vista`, y el de código en :8000, con `mellum2.1`. Dentro de Daimon elige la aplicación: el
chat va a la charla y el editor a Mellum. Quien instalaba Daimon-O suelto se encontraba con cuatro
nombres en dos direcciones y tenía que saber cuál pedir. El 7/12/2026, a la primera persona que lo
instaló desde Hugging Face un pedido de código se lo contestó la charla, y creyó que el de código no
se había bajado: estaba en la otra dirección.

Esta puerta (:8010) se pone delante de los dos motores y muestra un solo modelo:

- una imagen la miran `daimon-ocr` y `daimon-vista` a la vez (`vision_captioner.py`, lo mismo que hace
  la app) y lo que vieron pasa como texto;
- si el pedido es de programar contesta Mellum, y si no, la charla. Se decide sin modelo, por lo que
  dice el último mensaje (`looks_like_code`): no agrega espera ni puede equivocarse distinto cada vez.
  De una imagen cuentan el código y los errores que muestra, no sus palabras sueltas;
- si el de código no está prendido, contesta la charla;
- quien pide uno de los cuatro por su nombre lo recibe;
- todo lo demás (la pantalla web de llama.cpp, `/health`…) pasa tal cual al núcleo.

Sólo biblioteca estándar, como `daimon_o.py`: corre con el `python3` del sistema. Escucha nada más
que en esta máquina y sólo habla con los dos motores de esta máquina.
"""

from __future__ import annotations

import argparse
import http.client
import json
import logging
import os
import re
import sys
import unicodedata
import urllib.error
import urllib.request
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qsl, urlencode, urlsplit

from .vision_captioner import VisionCaptioner

logger = logging.getLogger("daimon-o")

MODEL = "daimon-o"
CHARLA = "daimon-charla"
CODE = "mellum2.1"
NUCLEO_MODELS = (CHARLA, "daimon-ocr", "daimon-vista")
DEFAULT_PORT = 8010
HOST = "127.0.0.1"
IMAGE_HEADER = "[Imagen adjunta]"
CANT_SEE = "[Imagen adjunta: no la pude mirar, la visión local no respondió.]"
CHAT_PATHS = ("/v1/chat/completions", "/chat/completions")
#: Segundos sin que el motor mande nada: una imagen por el procesador tarda 20–30 s y Mellum piensa antes de escribir.
TIMEOUT = 600.0
#: Encabezados que son de cada tramo y no se copian de un lado al otro.
_HOP = {"connection", "keep-alive", "transfer-encoding", "content-length", "host", "upgrade", "te", "trailer"}

# --- ¿Es un pedido de programar? ------------------------------------------------------------------
#
# Tres clases de señal. Una fuerte alcanza; de las débiles hacen falta dos, porque solas también son
# castellano de todos los días («la función del hígado», «el código postal», «una clase de yoga»).

#: Código pegado o un error de programa: se mira el texto tal cual, con sus mayúsculas.
_PASTED = re.compile(
    r"```"
    r"|^\s*(?:def\s+\w+\s*\(|class\s+\w+\s*[:({]|function\s*\w*\s*\(|(?:const|let|var)\s+\w+\s*=|from\s+[\w.]+\s+import\b"
    r"|import\s+[\w.{*]|#include\s*[<\"]|fn\s+\w+\s*[(<]|func\s+\w+\s*\(|public\s+(?:static|class|void)\b)"
    r"|=>|\w::\w|\);\s*$|\b\w+\.\w+\("
    r"|</[a-zA-Z][\w-]*>|<[a-zA-Z][\w-]*(?:\s+[\w-]+=(?:\"[^\"]*\"|'[^']*'))+\s*/?>"
    r"|Traceback \(most recent call last\)|\b\w*(?:Error|Exception)\s*:"
    r"|\bSELECT\b[\s\S]{1,200}?\bFROM\b",
    re.MULTILINE,
)

#: El nombre de un archivo de código («utils.ts», «main.py»).
_FILENAME = re.compile(
    r"(?<![\w.])[\w-]{2,}\.(?:py|js|jsx|ts|tsx|rs|go|java|cpp|hpp|cs|rb|php|sh|sql|html|css|json|ya?ml|toml|c|h)\b(?!\.)"
)

#: Palabras que casi sólo se usan para programar. Se buscan en minúsculas y sin acentos.
_STRONG = re.compile(
    r"\b(?:python|javascript|typescript|java|kotlin|golang|haskell|php|sql|mysql|postgres(?:ql)?|sqlite|html|css|json"
    r"|yaml|xml|regex|expresion(?:es)? regular(?:es)?|regular expressions?|dockerfile|docker|kubernetes|nodejs|node\.js"
    r"|npm|pytest|django|flask|fastapi|bash|powershell|bugs?|debug\w*|depur\w+|compil\w+|refactor\w*|programming"
    r"|algoritmos?|algorithms?|endpoints?|backend|frontend|api|stack ?trace|traceback|codigo fuente|source code"
    r"|snippets?|unit tests?|tests? unitarios?|pull requests?|bucles?|arrays?|tuplas?|tuples?|booleanos?|booleans?"
    r"|frameworks?)\b"
    r"|c\+\+|c#"
    # Nombres que también son palabras comunes (rust es óxido, go es ir): sólo detrás de «en», «con»…
    r"|\b(?:en|in|con|with|usando|using)\s+(?:rust|go|swift|ruby|c|scala|perl|lua|dart|react|vue|angular|svelte|node)\b"
    r"|\breact\s+(?:components?|hooks?|native|router|app)\b|\bcomponentes?\s+(?:de|en)\s+react\b"
    # Órdenes de consola.
    r"|\b(?:sudo\s+\w+|apt(?:-get)?\s+install|pip3?\s+install|npm\s+(?:install|run|i)\b"
    r"|git\s+(?:clone|push|pull|commit|status|rebase|merge|checkout|branch|log|diff|stash|add|init)"
    r"|docker\s+(?:run|compose|build|ps|exec)|cargo\s+(?:build|run|test)|chmod\s+[\w+]|ls\s+-\w)"
    # «Escribí una función…», «write a function…».
    r"|\b(?:escrib\w+|hac\w+|haz|cre\w+|gener\w+|implement\w+|arm\w+|program\w+|write|create|make|build|code)\b"
    r"[^.?!\n]{0,40}\b(?:funcion|function|scripts?)\b"
)

_WEAK = re.compile(
    r"\b(?:codigos?|code|funcion(?:es)?|functions?|clases?|class(?:es)?|programas?|programs?|metodos?|methods?"
    r"|error(?:es)?|errors|terminal|comandos?|commands?|archivos?|files?|servidor(?:es)?|servers?|loops?|strings?"
    r"|variables?|scripts?|commits?|repositorios?|repos?|bases? de datos|databases?|librerias?|library|libraries"
    r"|linux|consola|console|sintaxis|syntax)\b"
)


def _plain(text: str) -> str:
    """En minúsculas y sin acentos: «función» y «funcion» se escriben de las dos maneras."""
    return "".join(c for c in unicodedata.normalize("NFD", text.lower()) if unicodedata.category(c) != "Mn")


def looks_like_code(text: str) -> bool:
    """True si el texto pide programar o trae código: va al modelo de código."""
    if _PASTED.search(text) or _FILENAME.search(text):
        return True
    plain = _plain(text)
    if _STRONG.search(plain):
        return True
    return len({match.group(0).rstrip("s") for match in _WEAK.finditer(plain)}) >= 2


def text_of(content: object) -> str:
    """El texto de un mensaje, venga como cadena o como lista de partes."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(
            part.get("text", "") for part in content if isinstance(part, dict) and part.get("type") == "text"
        )
    return ""


def pick(messages: list[dict]) -> str:
    """Quién contesta: el de código si el último mensaje de la persona es de programar, o si no lo
    dice pero la respuesta anterior traía código («ahora con validación»). Si no, la charla."""
    last = next((i for i in range(len(messages) - 1, -1, -1) if messages[i].get("role") == "user"), None)
    if last is None:
        return CHARLA
    said, shown = _said_and_shown(messages[last].get("content"))
    # De una imagen cuentan el código y los errores que muestra, no sus palabras: un gráfico que
    # nombra «llama.cpp» y «código» no es un pedido de programar (medido el 7/12).
    if looks_like_code(said) or _PASTED.search(shown):
        return CODE
    before = next((m for m in reversed(messages[:last]) if m.get("role") == "assistant"), None)
    if before is not None and "```" in text_of(before.get("content")):
        return CODE
    return CHARLA


def _said_and_shown(content: object) -> tuple[str, str]:
    """Lo que escribió la persona, y aparte lo que se vio en sus imágenes (`images_to_text`)."""
    if not isinstance(content, list):
        return text_of(content), ""
    texts = [part.get("text", "") for part in content if isinstance(part, dict) and part.get("type") == "text"]
    shown = [text for text in texts if text.startswith(IMAGE_HEADER)]
    return "\n".join(text for text in texts if not text.startswith("[Imagen adjunta")), "\n".join(shown)


def has_images(messages: list[dict]) -> bool:
    return any(
        isinstance(part, dict) and part.get("type") == "image_url"
        for message in messages
        if isinstance(message.get("content"), list)
        for part in message["content"]
    )


def images_to_text(messages: list[dict], caption: Callable[[str], str]) -> list[dict]:
    """Los mismos mensajes con cada imagen cambiada por lo que se ve en ella. La charla y Mellum no
    ven: `caption` (los dos modelos de visión) mira por ellos. La misma imagen se mira una sola vez."""
    seen: dict[str, str] = {}

    def look(url: str) -> str:
        if url not in seen:
            try:
                seen[url] = f"{IMAGE_HEADER}\n{caption(url)}"
            except Exception as exc:  # noqa: BLE001 - una visión caída no rompe el turno
                logger.warning("no pude mirar una imagen: %s", exc)
                seen[url] = CANT_SEE
        return seen[url]

    result = []
    for message in messages:
        content = message.get("content")
        if not isinstance(content, list):
            result.append(message)
            continue
        parts = []
        for part in content:
            if isinstance(part, dict) and part.get("type") == "image_url":
                image = part.get("image_url")
                url = image.get("url", "") if isinstance(image, dict) else str(image or "")
                parts.append({"type": "text", "text": look(url)})
            else:
                parts.append(part)
        result.append({**message, "content": parts})
    return result


# --- La puerta ------------------------------------------------------------------------------------


def _post_json(url: str, payload: dict) -> dict:
    """El pedido de la visión, con la biblioteca estándar (`VisionCaptioner` usa httpx si no se le pasa)."""
    request = urllib.request.Request(
        url, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=120) as response:  # noqa: S310 - siempre el núcleo de esta máquina
        return json.load(response)


class Unreachable(Exception):
    """El motor no está escuchando (o todavía está cargando el modelo)."""


class _Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, port: int, *, nucleo_url: str, code_url: str) -> None:
        super().__init__((HOST, port), _Handler)
        self.nucleo_url = nucleo_url.rstrip("/")
        self.code_url = code_url.rstrip("/")
        self.captioner = VisionCaptioner(self.nucleo_url, post_fn=_post_json)


class _Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server: _Server

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002 - firma de la clase base
        logger.debug("%s %s", self.address_string(), format % args)

    def _handle(self) -> None:
        # Una conexión por pedido: sin reuso no hay que llevar la cuenta de qué quedó a medio leer.
        self.close_connection = True
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        path = urlsplit(self.path).path
        try:
            if self.command == "GET" and path in ("/v1/models", "/models"):
                self._send_json(200, _models())
            elif self.command == "GET" and path == "/props":
                self._props()
            elif self.command == "POST" and path in CHAT_PATHS:
                self._chat(body)
            else:
                self._forward(self.server.nucleo_url, _as_charla(self.path), _body_as_charla(body))
        except Unreachable:
            self._send_json(
                502,
                {
                    "error": {
                        "message": f"El núcleo de Daimon-O no responde en {self.server.nucleo_url}. "
                        "Prendelo con: bash scripts/daimon-o arrancar",
                        "type": "upstream_unavailable",
                    }
                },
            )
        except (BrokenPipeError, ConnectionResetError):
            pass  # quien pedía cortó (el botón de frenar de la pantalla): no hay a quién contestarle

    do_GET = do_POST = do_PUT = do_DELETE = do_OPTIONS = do_HEAD = do_PATCH = _handle  # noqa: N815

    def _send_json(self, status: int, payload: dict) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    def _props(self) -> None:
        """Lo que la pantalla web lee para saber con qué habla: la charla, con el nombre de Daimon-O
        y con ojos (las imágenes las miran los dos de visión antes de que llegue el pedido)."""
        try:
            with urllib.request.urlopen(  # noqa: S310 - siempre el núcleo de esta máquina
                f"{self.server.nucleo_url}/props?model={CHARLA}", timeout=10
            ) as response:
                props = json.load(response)
        except urllib.error.HTTPError as exc:
            self._send_json(exc.code, {"error": {"message": f"El núcleo contestó {exc.code} al pedirle la charla."}})
            return
        except (OSError, ValueError) as exc:
            raise Unreachable(str(exc)) from exc
        props.pop("role", None)
        props["model_alias"] = MODEL
        props["model_path"] = MODEL
        props["modalities"] = {**props.get("modalities", {}), "vision": True}
        self._send_json(200, props)

    def _chat(self, body: bytes) -> None:
        try:
            payload = json.loads(body)
        except ValueError:
            payload = None
        if not isinstance(payload, dict):
            self._forward(self.server.nucleo_url, self.path, body)  # el núcleo dirá qué está mal
            return
        asked = payload.get("model")
        if asked in NUCLEO_MODELS:
            self._forward(self.server.nucleo_url, self.path, body)
            return
        if asked == CODE:
            self._forward(self.server.code_url, self.path, body)
            return
        messages = payload.get("messages")
        messages = messages if isinstance(messages, list) else []
        if has_images(messages):
            messages = images_to_text(messages, self.server.captioner.caption)
            payload["messages"] = messages
        model = pick(messages)
        logger.info("%s → %s", MODEL, model)
        if model == CODE:
            try:
                self._forward(self.server.code_url, self.path, _dump({**payload, "model": CODE}), fall_on_busy=True)
                return
            except Unreachable:
                logger.warning("el de código no responde: contesta la charla")
        self._forward(self.server.nucleo_url, self.path, _dump({**payload, "model": CHARLA}))

    def _forward(self, base_url: str, target: str, body: bytes, *, fall_on_busy: bool = False) -> None:
        """Pasa el pedido al motor y la respuesta de vuelta, a medida que llega. `Unreachable` si el
        motor no escucha (y, con `fall_on_busy`, si todavía está cargando): nada se le mandó aún a
        quien pedía, así que se puede probar con el otro."""
        url = urlsplit(base_url)
        headers = {k: v for k, v in self.headers.items() if k.lower() not in _HOP}
        if body or self.command in ("POST", "PUT", "PATCH"):
            headers["Content-Length"] = str(len(body))
        connection = http.client.HTTPConnection(url.hostname or HOST, url.port or 80, timeout=TIMEOUT)
        try:
            try:
                connection.request(self.command, target, body=body or None, headers=headers)
                response = connection.getresponse()
            except (OSError, http.client.HTTPException) as exc:
                raise Unreachable(str(exc)) from exc
            if fall_on_busy and response.status == 503:
                raise Unreachable("cargando el modelo")
            self.send_response(response.status, response.reason)
            for name, value in response.getheaders():
                if name.lower() not in _HOP:
                    self.send_header(name, value)
            length = response.getheader("Content-Length")
            if length is not None:
                self.send_header("Content-Length", length)
            self.send_header("Connection", "close")
            self.end_headers()
            if self.command == "HEAD":
                return
            while chunk := response.read1(65536):
                self.wfile.write(chunk)
                self.wfile.flush()
        finally:
            # Cerrar acá es lo que frena al motor cuando quien pedía cortó a mitad de la respuesta.
            connection.close()


def _models() -> dict:
    return {
        "object": "list",
        "data": [
            {
                "id": MODEL,
                "object": "model",
                "created": 0,
                "owned_by": "daimon",
                "aliases": [],
                "tags": [],
                "status": {"value": "loaded"},
                "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
            }
        ],
    }


def _dump(payload: dict) -> bytes:
    return json.dumps(payload, ensure_ascii=False).encode()


def _as_charla(target: str) -> str:
    """`?model=daimon-o` en la dirección pasa a ser la charla: el núcleo no conoce ese nombre."""
    url = urlsplit(target)
    if f"model={MODEL}" not in url.query:
        return target
    query = [(key, CHARLA if key == "model" and value == MODEL else value) for key, value in parse_qsl(url.query, True)]
    return f"{url.path}?{urlencode(query)}"


def _body_as_charla(body: bytes) -> bytes:
    """Lo mismo en el cuerpo de los pedidos que no son de chat (`/tokenize`, `/completion`…)."""
    if not body or MODEL.encode() not in body:
        return body
    try:
        payload = json.loads(body)
    except ValueError:
        return body
    if isinstance(payload, dict) and payload.get("model") == MODEL:
        return _dump({**payload, "model": CHARLA})
    return body


def build_server(port: int, *, nucleo_url: str, code_url: str) -> ThreadingHTTPServer:
    """La puerta lista para `serve_forever()`. Con `port=0` el sistema elige uno libre (pruebas)."""
    return _Server(port, nucleo_url=nucleo_url, code_url=code_url)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="daimon_o_puerta", description="La puerta única de Daimon-O.")
    parser.add_argument("--port", type=int, default=int(os.environ.get("DAIMON_O_PORT") or DEFAULT_PORT))
    parser.add_argument("--nucleo-port", type=int, default=int(os.environ.get("DAIMON_NUCLEO_PORT") or 8005))
    parser.add_argument("--code-port", type=int, default=int(os.environ.get("DAIMON_LLM_PORT") or 8000))
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", stream=sys.stderr)
    server = build_server(
        args.port, nucleo_url=f"http://{HOST}:{args.nucleo_port}", code_url=f"http://{HOST}:{args.code_port}"
    )
    logger.info(
        "puerta única en http://%s:%s (núcleo :%s, código :%s)", HOST, args.port, args.nucleo_port, args.code_port
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass  # Ctrl+C: así se cierra
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
