"""La puerta del teléfono: un puerto aparte, en la red de casa, que deja pasar sólo lo que usa la app.

El host de siempre escucha únicamente en esta máquina (y adentro hay una terminal y los
archivos). El teléfono no entra por ahí: entra por esta puerta, que

- empareja con un código de un solo uso (`POST /v1/phone/pair`), sin llave;
- a todo lo demás le exige la llave del teléfono (`Authorization: Bearer …`);
- deja pasar sólo lo que usa la app (los bots, el estado del correo, las charlas con Daimon, los
  proyectos, y las sesiones de Código: verlas, crearlas en un repo ya usado, seguirlas, renombrarlas,
  detenerlas y sus paneles —carpeta, git y la consola—) y nunca aprobar nada, que sigue siendo cosa
  de la computadora;
- y adentro le habla a la misma app del host, en el mismo proceso, con la clave compartida
  que el teléfono nunca ve.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections import deque
from collections.abc import Awaitable, Callable, MutableMapping
from datetime import UTC, datetime
from typing import Any

from ..api_key import API_KEY_HEADER, expected_key
from .mismem_door import PASS_PATH as MISMEM_PASS_PATH
from .mismem_door import MismemDoor, MismemPasses, is_mismem_path
from .origin import mark_phone
from .screen_door import PASS_PATH as SCREEN_PASS_PATH
from .screen_door import ScreenDoor, ScreenPasses, is_screen_path, screen_from_viewer_url
from .store import PairingError, PhoneStore

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]

PAIR_PATH = "/v1/phone/pair"
ME_PATH = "/v1/phone/me"
# Intentos de emparejar por dirección y por minuto: el código es de 192 bits, esto es sólo cortesía.
PAIR_ATTEMPTS = 10
PAIR_BODY_MAX = 4096

_BOTS = re.compile(r"^/v1/bots(/[A-Za-z0-9_.:-]+)*$")
# Las charlas con Daimon.
_CHATS = re.compile(r"^/v1/chats(/[A-Za-z0-9_.:-]+)*$")
# Código (§5): ver las sesiones, seguir una con un pedido nuevo (con modo, modelo y adjuntos, como la
# caja del escritorio) y detener una corrida. Nada de aprobar, borrar ni armar corridas
# en otra carpeta o con otro agente.
# Los proyectos documentales (§7 bis): ver, crear, subir archivos, indexar y preguntar.
_PROJECTS = re.compile(r"^/v1/projects(/[A-Za-z0-9_.:-]+)*$")
# Quitar un documento sí (es una baja lógica): uno que no se indexa traba el proyecto entero.
_PROJECT_SOURCE = re.compile(r"^/v1/projects/[A-Za-z0-9_.:-]+/sources/[A-Za-z0-9_.:-]+$")
# El estado para la pestaña Cerebro del teléfono (§7 bis): sólo lectura.
_PHONE_STATUS = "/v1/phone/status"
# CPU, RAM y GPU en vivo para la «Salud del equipo» del Cerebro (§7 quater): sólo lectura.
_SYSTEM_HEALTH = "/v1/system/health"
# El tablero del Kernel del Cerebro (§7 quater): lo que sabe siempre, sus módulos y el motor.
_KERNEL_STATE = "/v1/kernel/state"
# Personalizar (§7 quater): prender o apagar un módulo y crear uno. No ejecutan nada ni tocan claves.
_KERNEL_MODULES = "/v1/kernel/modules"
_KERNEL_MODULE = re.compile(r"^/v1/kernel/modules/[A-Za-z0-9_.:-]+$")
# Agentes (§7 quater): el catálogo de modelos locales, y bajar, reanudar o pausar uno. Cancelar borra
# lo bajado a medias: queda en la PC.
_MODEL_CATALOG = "/v1/models/catalog"
_MODEL_DOWNLOAD = re.compile(r"^/v1/models/[A-Za-z0-9_.:-]+/download(/pause)?$")
# Agentes: ver las conexiones (sin claves), los puestos del Equipo y los CLIs; elegir la conexión activa
# y el modo del chat. Conectar, borrar y probar (un proveedor o un CLI) quedan en la PC.
_PROVIDER_CONNECTIONS = "/v1/provider-connections"
_PROVIDER_TAGS = "/v1/provider-connections/tags"
_PROVIDER_ACTIVATE = re.compile(r"^/v1/provider-connections/[A-Za-z0-9_.:-]+/activate$")
_CLI_AGENTS = "/v1/agent-kernel/cli-agents"
# El Equipo como en el escritorio: los modelos de cada conexión, cada puesto «Por
# defecto» o «Manual» con su modelo, y el Proactivo. No tocan claves ni ejecutan nada.
_PROVIDER_MODELS = re.compile(r"^/v1/provider-connections/[A-Za-z0-9_.:-]+/models$")
_PROVIDER_TAG = re.compile(r"^/v1/provider-connections/tags/(arquitecto|peon)(/mode)?$")
_OBSERVER = "/v1/observer"
# Los Ajustes compartidos: leerlos y cambiarlos, como la PC.
_SETTINGS = "/v1/settings"
_POLICY = "/v1/policy"
# Stack: el oído (ver, instalar o elegir un modelo de Whisper) y a dónde va cada sentido; desde el
# teléfono se vuelve la visión al modelo local y se elige el oído (abajo). La voz, en la PC.
_WHISPER = "/v1/senses/whisper"
_WHISPER_INSTALL = re.compile(r"^/v1/senses/whisper/[A-Za-z0-9_.:-]+/install$")
_SENSE = re.compile(r"^/v1/senses/(vision|stt|tts)$")
_SENSE_VISION = "/v1/senses/vision"
# El oído: el de la PC, el del teléfono y su respaldo se eligen desde los dos, también
# un modelo de una conexión. La voz sigue eligiéndose en la PC.
_SENSE_STT = "/v1/senses/stt"
_PHONE_STT = re.compile(r"^/v1/senses/stt/phone(/fallback)?$")
# Conexiones: si D-Control está conectado (nunca el token). Conectarlo y probarlo, en la PC.
_D_CONTROL = "/v1/connectors/d-control"
# Conexiones (el Cerebro del teléfono como el del escritorio): qué servicios por token y
# qué servidores MCP están conectados, sin secretos (el host nunca devuelve un token). Desde el 23/12 el
# teléfono también pide la conexión («Conectar») y agrega un servidor por su dirección: el inicio de
# sesión se termina en el navegador de la PC, y lo conectado nace en sólo lectura. Quitar, dar permiso de
# escritura, dejar correr sin preguntar y todo lo que lleva una clave o un token siguen en la PC.
_CONNECTORS = "/v1/connectors"
_MCP_SERVERS = "/v1/mcp/servers"
_MCP_CONNECT = re.compile(r"^/v1/mcp/servers/[a-z0-9-]+/connect$")
_MAIL_CONNECT = frozenset({"/v1/mail/connect", "/v1/mail/imap/outlook"})
# Dónde puede vivir la computadora de un bot: la lista. Agregar o quitar un servidor, en la PC.
_BOT_SERVERS = "/v1/bot-servers"
# La Ayuda (§7 quater): explica lo que la persona señala, con el mismo motor que la PC, por una ruta
# angosta (`/v1/phone/help`: sólo la pregunta, sin elegir modelo ni módulos). `/v1/chat/completions`
# sigue cerrado: la charla del teléfono va por `/v1/chats`.
_PHONE_HELP = "/v1/phone/help"
# Nombre y correo de quien usa la PC, para el pie del panel: sólo lectura.
_PHONE_ACCOUNT = "/v1/phone/account"
# Si hay una versión más nueva de la app del móvil: sólo lectura. Actualizar la PC no se abre.
_PHONE_APP_UPDATE = "/v1/phone/app-update"
# Los modelos que ofrece la caja de Código del teléfono: sólo lectura.
_PHONE_CODE_MODELS = "/v1/phone/code-models"
# Detener una corrida de Código (no escribe nada en el repo) y subir un adjunto para el pedido.
_CODE_CANCEL = re.compile(r"^/v1/agent-kernel/runs/[A-Za-z0-9_.:-]+/cancel$")
_CODE_ATTACHMENT = "/v1/agent-context/attachments"
# Una sesión nueva, sólo en un repo que ya se usó desde la PC (lo controla el host, tanda 5e).
_CODE_NEW = "/v1/agent-kernel/coding-sessions"
# En qué está cada sesión de Código, para avisar cuando termina y mostrar que trabaja: sólo lectura.
_CODE_ACTIVITY = "/v1/agent-kernel/coding-activity"
_CODE_SESSION = re.compile(r"^/v1/agent-kernel/sessions/[A-Za-z0-9_.:-]+$")
# La Carpeta de la sesión (§7 ter): listar y leer, y guardar un archivo. La copia la elige el host.
_SESSION_FILES = re.compile(r"^/v1/agent-kernel/sessions/[A-Za-z0-9_.:-]+/files$")
_SESSION_FILE = re.compile(r"^/v1/agent-kernel/sessions/[A-Za-z0-9_.:-]+/file$")
# Git de la sesión (§7 ter): ver el estado, confirmar y sincronizar. Comandos fijos en el host.
_SESSION_GIT = re.compile(r"^/v1/agent-kernel/sessions/[A-Za-z0-9_.:-]+/git$")
_SESSION_GIT_ACTION = re.compile(r"^/v1/agent-kernel/sessions/[A-Za-z0-9_.:-]+/git/(commit|sync)$")
# La consola real (xterm.js): abrir y listar, la salida en vivo por SSE, las teclas y el tamaño por
# POST, y cerrar. Por HTTP: nada de websockets.
_SESSION_PTY = re.compile(r"^/v1/agent-kernel/sessions/[A-Za-z0-9_.:-]+/pty$")
_SESSION_PTY_ONE = re.compile(r"^/v1/agent-kernel/sessions/[A-Za-z0-9_.:-]+/pty/[A-Za-z0-9_]+$")
_SESSION_PTY_STREAM = re.compile(r"^/v1/agent-kernel/sessions/[A-Za-z0-9_.:-]+/pty/[A-Za-z0-9_]+/stream$")
_SESSION_PTY_KEYS = re.compile(r"^/v1/agent-kernel/sessions/[A-Za-z0-9_.:-]+/pty/[A-Za-z0-9_]+/(input|resize)$")
# Los cambios de una corrida (el panel Cambios de la sesión): sólo lectura.
_CODE_DIFF = re.compile(r"^/v1/agent-kernel/coding-runs/[A-Za-z0-9_.:-]+/diff$")
# Lo que salió de cada paso de una tarea, al abrirlo en el hilo: sólo lectura.
_CODE_TASK_STEPS = re.compile(r"^/v1/agent-kernel/tasks/[A-Za-z0-9_.:-]+/steps$")
_CODE_CONTINUE = re.compile(r"^/v1/agent-kernel/sessions/[A-Za-z0-9_.:-]+/continue$")
# Pedirle a la PC un código para el servidor que contesta cuando está apagada.
_PHONE_STANDBY = "/v1/phone/standby"
# En el servidor: copiar las charlas y pedir códigos. Sólo para la PC que lo enlazó.
_MIRROR = ("/v1/mirror/sync", "/v1/mirror/phone-code")
# Cabeceras que el teléfono no decide: la llave del host, la de aprobar y sus propias credenciales.
_DROP = {b"authorization", b"cookie", API_KEY_HEADER.encode(), b"x-daimon-approval", b"x-daimon-device"}

_log = logging.getLogger(__name__)


#: Lo que se apaga con cada permiso de la computadora (`PhoneStore.permissions`).
def _terminal(method: str, path: str) -> bool:
    """La consola real de una sesión: abrirla, leerla, escribirle y cerrarla."""
    return bool(
        _SESSION_PTY.fullmatch(path)
        or _SESSION_PTY_ONE.fullmatch(path)
        or _SESSION_PTY_STREAM.fullmatch(path)
        or _SESSION_PTY_KEYS.fullmatch(path)
    )


def _team_change(method: str, path: str) -> bool:
    """Cambiar quién trabaja y con qué reglas: la política, el Proactivo, los puestos y la conexión activa.

    Leerlos sigue abierto: apagado, el teléfono los muestra y no los cambia.
    """
    if method == "GET":
        return False
    return bool(path in (_POLICY, _OBSERVER) or _PROVIDER_TAG.fullmatch(path) or _PROVIDER_ACTIVATE.fullmatch(path))


def refused_by(method: str, path: str, permissions: dict[str, Any]) -> str | None:
    """Por qué la computadora no deja pedir esto ahora; `None` si lo deja."""
    if not permissions.get("terminal", True) and _terminal(method, path):
        return "La consola desde el teléfono está apagada en la computadora (Bots → Teléfono)."
    if not permissions.get("team", True) and _team_change(method, path):
        return "Cambiar el Equipo desde el teléfono está apagado en la computadora (Bots → Teléfono)."
    return None


def allowed(method: str, path: str) -> bool:
    """Lo que la app del teléfono puede pedir por la puerta (lo que nunca, haga lo que haga la PC)."""
    if "//" in path or "/./" in path or "/../" in path or path.endswith(("/.", "/..")) or "\\" in path:
        return False
    if path == "/v1/mail/status":
        return method == "GET"
    if path in _MAIL_CONNECT or _MCP_CONNECT.fullmatch(path):
        return method == "POST"
    if path == _MCP_SERVERS:
        return method in ("GET", "POST")
    if _BOTS.fullmatch(path):
        # Aprobar un envío no se hace desde el teléfono (spec de bots, correo §5). Se mira el último
        # tramo entero: un `…/p:approve` o `…/approve-x` de una ruta futura tampoco pasa.
        return "approve" not in path.rsplit("/", 1)[-1].lower()
    if path == "/v1/agent-kernel/sessions":
        return method == "GET"
    if _CODE_SESSION.fullmatch(path):
        # Verla, y renombrarla desde el título. El PATCH del host acepta también
        # fijar, archivar y ordenar: la app sólo manda el título. Borrarla sigue en la PC.
        return method in ("GET", "PATCH")
    if any(rule.fullmatch(path) for rule in (_CODE_DIFF, _CODE_TASK_STEPS, _SESSION_FILES, _SESSION_GIT)):
        return method == "GET"
    if _SESSION_GIT_ACTION.fullmatch(path) or _SESSION_PTY_KEYS.fullmatch(path):
        return method == "POST"
    if _SESSION_PTY.fullmatch(path):
        return method in ("GET", "POST")
    if _SESSION_PTY_STREAM.fullmatch(path):
        return method == "GET"
    if _SESSION_PTY_ONE.fullmatch(path):
        return method == "DELETE"
    if _SESSION_FILE.fullmatch(path):
        return method in ("GET", "PUT")
    if _CODE_CONTINUE.fullmatch(path):
        # Pedirle algo más a una sesión con el modo elegido a la vista; Auto nunca se hereda (spec §5).
        return method == "POST"
    if _MODEL_DOWNLOAD.fullmatch(path) or _PROVIDER_ACTIVATE.fullmatch(path):
        return method == "POST"
    if path == _SETTINGS:
        return method in ("GET", "PATCH")
    if _PROVIDER_TAG.fullmatch(path):
        return method == "PUT"
    if _PROVIDER_MODELS.fullmatch(path):
        return method == "GET"
    if path in (_POLICY, _WHISPER, _OBSERVER):
        return method in ("GET", "PUT")
    if _WHISPER_INSTALL.fullmatch(path):
        return method == "POST"
    if _SENSE.fullmatch(path):
        return method == "GET" or (method == "PUT" and path in (_SENSE_VISION, _SENSE_STT))
    if _PHONE_STT.fullmatch(path):
        return method == "GET" or method == "PUT"
    if path == _PHONE_HELP:
        return method == "POST"
    if path == _PHONE_STANDBY:
        return method in ("GET", "POST")
    if path == _KERNEL_MODULES:
        return method == "POST"
    if _KERNEL_MODULE.fullmatch(path):
        return method == "PUT"
    if path in (
        _PHONE_STATUS,
        _PHONE_ACCOUNT,
        _PHONE_APP_UPDATE,
        _PHONE_CODE_MODELS,
        _CODE_ACTIVITY,
        _SYSTEM_HEALTH,
        _KERNEL_STATE,
        _MODEL_CATALOG,
        _PROVIDER_CONNECTIONS,
        _PROVIDER_TAGS,
        _CLI_AGENTS,
        _D_CONTROL,
        _CONNECTORS,
        _BOT_SERVERS,
    ):
        return method == "GET"
    if _CODE_CANCEL.fullmatch(path) or path in (_CODE_ATTACHMENT, _CODE_NEW):
        return method == "POST"
    if _PROJECT_SOURCE.fullmatch(path) and method == "DELETE":
        return True
    if _PROJECTS.fullmatch(path):
        # Ni borrar ni editar un proyecto: eso se hace desde la PC.
        return method in ("GET", "POST")
    if _CHATS.fullmatch(path):
        # Leer, abrir y mandar. Borrar no lo usa ninguna pantalla del teléfono: no se abre.
        return method in ("GET", "POST")
    return False


def allowed_on_server(method: str, path: str, *, is_owner: bool) -> bool:
    """Lo que atiende el servidor sin PC: las charlas y, a la PC que lo enlazó, la copia. Nada más."""
    if path in _MIRROR:
        return is_owner and method == "POST"
    return bool(_CHATS.fullmatch(path)) and allowed(method, path)


def _header(scope: Scope, name: bytes) -> str:
    for key, value in scope.get("headers", []):
        if key == name:
            return value.decode("latin-1")
    return ""


def _bearer(scope: Scope) -> str:
    value = _header(scope, b"authorization")
    return value[7:].strip() if value.lower().startswith("bearer ") else ""


async def _json(send: Send, status: int, body: dict[str, Any]) -> None:
    payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [
                (b"content-type", b"application/json; charset=utf-8"),
                (b"content-length", str(len(payload)).encode()),
            ],
        }
    )
    await send({"type": "http.response.body", "body": payload})


async def _read_body(receive: Receive, limit: int) -> bytes | None:
    body = b""
    while True:
        message = await receive()
        if message["type"] != "http.request":
            return None
        body += message.get("body", b"")
        if len(body) > limit:
            return None
        if not message.get("more_body"):
            return body


class PhoneDoor:
    def __init__(
        self,
        app: ASGIApp,
        store: PhoneStore,
        *,
        clock: Callable[[], datetime] | None = None,
        mismem: MismemDoor | None = None,
        screen: ScreenDoor | None = None,
        viewer: Callable[[str], str] | None = None,
        controls: Callable[[str], bool] | None = None,
        server: bool = False,
    ) -> None:
        self.app = app
        # El servidor que contesta con la PC apagada: por su puerta pasan sólo las charlas y la copia.
        self.server = server
        # El escritorio en vivo de un bot (`screen_door`): `viewer` da la dirección de su noVNC y
        # `controls` dice si la persona tomó esa computadora.
        self.screen = screen or ScreenDoor(ScreenPasses(), controls=controls)
        self.viewer = viewer
        self.store = store
        # misMEM por la puerta (§7 quater): por defecto, la interfaz local que ya usa el escritorio.
        if mismem is None:
            from ..mismem_viewer_gate import mismem_viewer_port

            mismem = MismemDoor(MismemPasses(), f"http://127.0.0.1:{mismem_viewer_port()}")
        self.mismem = mismem
        self.clock = clock or (lambda: datetime.now(UTC))
        self._attempts: dict[str, deque[float]] = {}

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            # La app del host ya tiene su arranque en su propio servidor: acá no se repite.
            while True:
                message = await receive()
                if message["type"] == "lifespan.startup":
                    await send({"type": "lifespan.startup.complete"})
                elif message["type"] == "lifespan.shutdown":
                    await send({"type": "lifespan.shutdown.complete"})
                    return
        if not self.server and is_screen_path(scope.get("path", "")) and scope["type"] in ("http", "websocket"):
            # El escritorio de un bot entra con la cookie de su pase, no con la llave (ver `screen_door`).
            await self.screen(scope, receive, send)
            return
        if scope["type"] != "http":
            # Ni terminal ni nada más en vivo por esta puerta.
            if scope["type"] == "websocket":
                await send({"type": "websocket.close", "code": 1008})
            return

        path: str = scope.get("path", "")
        method: str = scope.get("method", "GET")
        if path == "/health":
            await _json(send, 200, {"ok": True, "door": "phone"})
            return
        if path == PAIR_PATH and method == "POST":
            await self._pair(scope, receive, send)
            return
        if not self.server and is_mismem_path(path):
            # La interfaz de misMEM entra con la cookie de su pase, no con la llave (ver `mismem_door`).
            await self.mismem(scope, receive, send)
            return

        device = self.store.device_for_token(_bearer(scope), now=self.clock())
        if device is None:
            await _json(send, 401, {"detail": "Este teléfono no está emparejado. Escaneá el QR de la computadora."})
            return
        permissions = self.store.permissions()
        if path == ME_PATH and method == "GET":
            # Con lo que la PC le deja hacer: la app esconde lo apagado en vez de mostrar un error.
            await _json(send, 200, {"id": device["id"], "name": device["name"], "permissions": permissions})
            return
        if self.server and not allowed_on_server(method, path, is_owner=device["id"] == self.store.owner_id()):
            await _json(send, 404, {"detail": "Eso necesita la PC prendida."})
            return
        if path == MISMEM_PASS_PATH and method == "POST":
            # Un pase de un solo uso, que vence en un minuto, para abrir la interfaz de misMEM.
            pase = self.mismem.passes.issue()
            await _json(send, 200, {"pass": pase, "path": f"/viewer/?pase={pase}"})
            return
        if path == SCREEN_PASS_PATH and method == "POST":
            await self._screen_pass(receive, send)
            return
        if not self.server and not allowed(method, path):
            await _json(send, 404, {"detail": "Eso no se pide desde el teléfono."})
            return
        refused = refused_by(method, path, permissions)
        if refused:
            await _json(send, 403, {"detail": refused})
            return

        headers = [(key, value) for key, value in scope.get("headers", []) if key not in _DROP]
        key = expected_key()
        if key:
            headers.append((API_KEY_HEADER.encode(), key.encode()))
        headers.append((b"x-daimon-device", device["id"].encode()))
        await self.app(mark_phone({**scope, "headers": headers}, device["id"]), receive, send)

    async def _screen_pass(self, receive: Receive, send: Send) -> None:
        """Un pase de un solo uso para ver el escritorio de un bot (`{"bot": "<id>"}`)."""
        body = await _read_body(receive, PAIR_BODY_MAX)
        try:
            bot_id = json.loads(body or b"{}").get("bot") if body is not None else None
        except (ValueError, AttributeError):
            bot_id = None
        if not isinstance(bot_id, str) or not bot_id:
            await _json(send, 400, {"detail": "Falta el bot."})
            return
        if self.viewer is None:
            await _json(send, 503, {"detail": "Las computadoras de los bots no andan en esta PC."})
            return
        try:
            url = await asyncio.to_thread(self.viewer, bot_id)
            screen = screen_from_viewer_url(bot_id, url, control=self.screen.controls(bot_id))
        except Exception as exc:  # noqa: BLE001 — el motivo de la computadora es lo que hay que mostrar.
            _log.info("pase del escritorio de %s: no se abrió: %s", bot_id, exc)
            await _json(send, 409, {"detail": str(exc) or "No se pudo abrir su escritorio."})
            return
        pase = self.screen.passes.issue(screen)
        await _json(send, 200, {"pass": pase, "path": f"/pantalla/?pase={pase}"})

    def _too_many(self, address: str) -> bool:
        now = time.monotonic()
        window = self._attempts.setdefault(address, deque())
        while window and now - window[0] > 60:
            window.popleft()
        window.append(now)
        return len(window) > PAIR_ATTEMPTS

    async def _pair(self, scope: Scope, receive: Receive, send: Send) -> None:
        client = scope.get("client") or ("", 0)
        if self._too_many(str(client[0])):
            await _json(send, 429, {"detail": "Demasiados intentos. Esperá un minuto."})
            return
        raw = await _read_body(receive, PAIR_BODY_MAX)
        try:
            body = json.loads(raw or b"")
            code, name = body["code"], body.get("name", "")
            if not isinstance(code, str) or not isinstance(name, str):
                raise TypeError
        except (ValueError, KeyError, TypeError):
            await _json(send, 400, {"detail": "Falta el código del QR."})
            return
        try:
            device, token = self.store.redeem(code, name, now=self.clock())
        except PairingError as error:
            await _json(send, 410, {"detail": str(error)})
            return
        await _json(send, 200, {"device": device, "token": token})
