"""Un turno de conversación con un bot, de punta a punta.

Guarda lo que dijo la persona, recuerda, corre el bucle de herramientas del
agente nativo con la persona del hilo y guarda la respuesta. Lo que va pasando
sale por `emit` como eventos, que la ruta convierte en SSE.

Falla escribiendo: si el modelo no se puede resolver o el proveedor se cae, el
mensaje de la persona queda guardado y el turno queda como `failed` con su
motivo, listo para reintentar. Nunca se cambia de modelo para "salvar" el turno:
contestaría otro con una respuesta igual de plausible.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import dataclasses
import logging
import re
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, Protocol

import httpx

from ..agents.endpoints import AgentEndpoint, is_local_ref, local_is_llama_server, resolve_agent_endpoint
from ..agents.loop_guard import AgentLoopError
from ..agents.openai_agent import ProviderLimited, run_tool_agent
from ..mismem_client import is_private_scope, private_scopes
from ..reasoning_variants import variant_params
from ..tools.calc_guard import solved_in, solved_note, with_exact_result
from .mail_tools import AVISO_SIN_CONECTAR, NOMBRES_CORREO, CuentaNoDisponible
from .persona import bot_system, creator_system, memory_block, now_block
from .schedule import local_tz_name
from .store import (
    BOTS_EFFORT_SETTING,
    BOTS_MODEL_SETTING,
    CREATOR_NAME,
    CREATOR_THREAD,
    DEFAULT_MODEL_REF,
    BotNotFound,
    BotStore,
    DraftNotPending,
)
from .tools import BotTools

if TYPE_CHECKING:
    from ..mail.mailbox import MailBox
    from .computer_tools import ComputerTools
    from .jobs import JobStore
    from .mcp_tools import McpTools
    from .proposals import MailProposals
    from .server_tools import ServerTools

logger = logging.getLogger(__name__)


MAX_TEXT_CHARS = 8_000
MAX_STEPS = 6
MAX_TOKENS = 2_048
MAX_RECALLED = 5
#: Una foto del teléfono, como data URL. Hasta 8 MB de imagen.
MAX_IMAGE_BYTES = 8 * 1024 * 1024
_IMAGE_URL = re.compile(r"data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)")
#: Cómo queda la foto en la charla: la imagen no se guarda.
PHOTO_MARK = "📷 foto"
#: Lo que dura como mucho una tarea programada: el reloj no puede quedarse colgado.
SCHEDULED_TIMEOUT_S = 120
#: Un bot con correo trabaja más: más pasos y más tiempo, pero el reloj no espera para siempre.
MAX_STEPS_CORREO = 16
#: Con computadora: cada acción pide mirar antes y después, así que hacen falta muchos más pasos.
MAX_STEPS_PC = 40
SCHEDULED_TIMEOUT_CORREO_S = 600
#: Lo que queda como respuesta cuando la cuenta cayó a mitad del turno.
_CAIDA_FINAL = (
    "No pude leer el correo: la cuenta tiene que volver a conectarse en Correo. "
    "Cuando esté conectada, volvé a pedírmelo."
)
#: Se agrega a la respuesta cuando el agente se quedó sin pasos usando el correo. No afirma que falló:
#: la respuesta puede estar completa, sólo que no se pudo confirmar que lo esté.
_SIN_TERMINAR = "Puede que no haya terminado todo: llegué al límite de pasos."
#: Lo que contesta el bot cuando una tarea programada no tiene nada que contar.
SILENT_REPLY = "NADA"
_SCHEDULED_PROMPT = (
    "[Tarea programada, nadie te está hablando ahora] {task}\n\n"
    "Hacé la tarea. Si tenés algo que valga la pena contarle a la persona, escribíselo como un mensaje "
    "corto. Si no hay nada que contar, contestá exactamente " + SILENT_REPLY + " y nada más."
)
#: Cuánto de la charla previa viaja con cada turno. Sin tope, un hilo largo desborda
#: el contexto del modelo y el proveedor rechaza el pedido: el bot dejaría de
#: contestar justo en las charlas que más se usan. ~24.000 caracteres son unos
#: 6.000–8.000 tokens, que entran holgados en el modelo local.
MAX_HISTORY_CHARS = 24_000
CREATOR_SCOPE = "daimon/bots"

Emit = Callable[[dict[str, Any]], Awaitable[None]]


class ThreadBusy(RuntimeError):
    """El hilo ya tiene un turno en curso."""


class BotArchived(RuntimeError):
    """El bot está archivado: se puede leer su charla, no escribirle."""


class NothingToRetry(RuntimeError):
    """El último turno del hilo salió bien; no hay qué reintentar."""


class TurnUncertain(NothingToRetry):
    """El turno se cortó después de hacer algo: reintentarlo entero lo repetiría. El mensaje es para la persona."""


class InvalidTurn(ValueError):
    """El mensaje está vacío o es demasiado largo."""


class Memory(Protocol):
    """Lo que el turno usa de `MisMemClient`."""

    def recall_hits(self, query: str, limit: int = 5, *, private: bool = False) -> list[dict[str, Any]]: ...

    def remember_async(self, title: str, content: str, *, scope: str | None = None) -> None: ...


def _default_should_remember(user_text: str, reply: str) -> bool:
    # Import perezoso: `chat_pipeline` arrastra los backends, y este módulo tiene que
    # poder importarse sin ellos.
    from ..chat_pipeline import should_remember

    return should_remember(user_text, reply)


def bot_scope(thread_id: str, *, private: bool = False) -> str | None:
    """El ámbito de memoria donde guarda un hilo.

    Lo dicho en un turno local se guarda dentro del primer ámbito personal: "Local"
    promete que no sale de la máquina, y un recuerdo en el ámbito común del bot
    viajaría a la nube en cuanto el bot (o el creador) cambie de modelo. Sin ámbitos
    personales configurados no hay dónde guardarlo privado: no se guarda (None).
    """
    shared = CREATOR_SCOPE if thread_id == CREATOR_THREAD else f"daimon/bot/{thread_id}"
    if not private:
        return shared
    prefixes = private_scopes()
    return f"{prefixes[0]}/{shared}" if prefixes else None


def _nota_de_herramientas(steps: list[dict[str, Any]]) -> str:
    """La línea que le dice al modelo qué herramientas ya corrieron en un turno con correo.

    Sólo nombres, sin argumentos ni resultados. Sin esta línea el modelo ve su respuesta pasada
    ("archivé…") sin ninguna prueba de que lo haya hecho, y en el turno siguiente lo repite.
    Vacía si el turno no usó el correo.
    """
    nombres = list(dict.fromkeys(paso["tool"] for paso in steps if paso.get("tool")))
    if not any(nombre in NOMBRES_CORREO for nombre in nombres):
        return ""
    return (
        f"[Herramientas usadas en este turno: {', '.join(nombres)}. "
        "Ya están hechas; no las repitas salvo que te lo pidan.]"
    )


def _contenido_para_el_modelo(message: dict[str, Any]) -> str:
    """El texto de un mensaje tal como lo ve el modelo. Sólo en el historial: lo guardado no cambia."""
    content = message["content"]
    if message["role"] != "assistant":
        return content
    nota = _nota_de_herramientas(message.get("steps") or [])
    if not nota:
        return content
    return f"{content}\n{nota}" if content else nota


def recent_history(messages: list[dict[str, Any]], max_chars: int = MAX_HISTORY_CHARS) -> list[dict[str, str]]:
    """Lo más reciente de la charla que entra en el presupuesto, listo para el modelo.

    Se cuenta desde el final hacia atrás y se corta en el primer mensaje que no
    entra. Lo que queda empieza siempre por un mensaje de la persona: un historial
    que arranca con una respuesta suelta confunde al modelo sobre quién habló.

    Args:
        messages: La charla en orden cronológico (`BotStore.history`).
        max_chars: Presupuesto total de caracteres.
    """
    kept: list[dict[str, str]] = []
    used = 0
    for message in reversed(messages):
        content = _contenido_para_el_modelo(message)
        used += len(content)
        if used > max_chars:
            break
        kept.append({"role": message["role"], "content": content})
    kept.reverse()
    while kept and kept[0]["role"] != "user":
        kept.pop(0)
    return kept


def history_with_pointer(store: BotStore, thread_id: str, messages: list[dict[str, Any]]) -> list[dict[str, str]]:
    """`recent_history`, y si quedó charla vieja afuera, una marca al principio que lo dice.

    Antes se cortaba en silencio y el bot creía que la charla empezaba ahí. La marca dice cuántos
    mensajes no ve y con qué herramientas buscarlos (idea de OpenBot: el traspaso apunta a
    `history_read`).
    """
    kept = recent_history(messages)
    # Lo que queda es siempre un final contiguo de `messages`: su primer mensaje dice desde dónde se ve.
    first_seq = messages[len(messages) - len(kept)]["seq"] if kept else None
    older = store.count_said(thread_id, before=first_seq) if first_seq is not None else store.count_said(thread_id)
    if older and kept:
        nota = (
            f"[Antes de esto hay {older} mensajes de esta charla que no ves acá. "
            "Si te hacen falta, buscalos con historial_buscar o leelos con historial_leer.]"
        )
        kept[0] = {**kept[0], "content": f"{nota}\n\n{kept[0]['content']}"}
    return kept


class _EmittingTools:
    """Las herramientas del hilo, avisando cada uso y cada cambio apenas ocurre."""

    def __init__(self, tools: BotTools, emit: Emit) -> None:
        self._tools = tools
        self._emit = emit
        self._sent = 0

    def names(self) -> tuple[str, ...]:
        return self._tools.names()

    def schemas(self) -> list[dict[str, Any]]:
        return self._tools.schemas()

    def take_images(self) -> list[str]:
        return self._tools.take_images()

    async def call(self, name: str, args: dict[str, Any]) -> str:
        await self._emit({"type": "step", "tool": name})
        result = await self._tools.call(name, args)
        for event in self._tools.events[self._sent :]:
            await self._emit(event)
        self._sent = len(self._tools.events)
        return result


def check_image(image: str) -> None:
    """Una foto válida: data URL png, jpeg o webp, de hasta `MAX_IMAGE_BYTES`.

    Raises:
        InvalidTurn: Otra cosa, o demasiado grande.
    """
    match = _IMAGE_URL.fullmatch(image.strip())
    if match is None:
        raise InvalidTurn("la foto tiene que ser png, jpeg o webp")
    try:
        size = len(base64.b64decode(match.group(2), validate=False))
    except (binascii.Error, ValueError) as exc:
        raise InvalidTurn("la foto no se pudo leer") from exc
    if size > MAX_IMAGE_BYTES:
        raise InvalidTurn("la foto no puede pasar de 8 MB")


def with_image(text: str, image: str | None) -> str | list[dict[str, Any]]:
    """El pedido del turno: el texto solo, o el texto con la foto para que el modelo la vea."""
    if image is None:
        return text
    return [
        {"type": "text", "text": text or "Mirá esta foto."},
        {"type": "image_url", "image_url": {"url": image.strip()}},
    ]


@dataclasses.dataclass(frozen=True)
class _Respuesta:
    """Lo que un turno deja como respuesta del bot."""

    output: str
    model_id: str
    steps: list[dict[str, Any]]


def _respuesta_de(outcome: Any, uso_correo: bool) -> _Respuesta:
    """La respuesta de una corrida. Si se quedó sin pasos usando el correo, lo dice."""
    texto = outcome.output
    if outcome.ran_out_of_steps and uso_correo:
        texto = f"{texto}\n\n{_SIN_TERMINAR}"
    return _Respuesta(texto, outcome.model_id, _pasos_guardados(outcome.steps))


def _bucle_de_correo(exc: AgentLoopError, tools: BotTools) -> bool:
    """Si el corte del agente vino de la cuenta caída, y no de otra herramienta que se repitió.

    El guard nombra la herramienta repetida entre comillas invertidas, o trae el aviso de cuenta caída
    cuando la cadena son errores de correo. Sólo eso cuenta como cuenta caída.
    """
    if not tools.correo_caido:
        return False
    texto = str(exc)
    return AVISO_SIN_CONECTAR in texto or any(f"`{nombre}`" in texto for nombre in NOMBRES_CORREO)


def _pasos_guardados(pasos: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Las herramientas de un turno como quedan guardadas: el nombre, y los argumentos salvo los sensibles.

    Los argumentos del correo pueden llevar texto de la persona o de un correo, y lo que el bot escribe
    en su computadora puede ser cualquier cosa de la pantalla: no se guardan.
    """
    return [{"tool": p["tool"], "args": {} if p["tool"] in _SIN_ARGUMENTOS else p["args"]} for p in pasos]


_SIN_ARGUMENTOS = frozenset(NOMBRES_CORREO) | {"pantalla_escribir"}


def _provider_of(ref: str, connections: Any) -> str | None:
    """El proveedor detrás de una referencia (para saber qué esfuerzos entiende); el local, ninguno.

    Para `cloud` lee la conexión activa, que escribe a disco: se llama sólo si hay
    un esfuerzo que aplicar.
    """
    if connections is None or ref in {"", "local"}:
        return None
    if ref == "cloud":
        cloud = connections.active_cloud_config()
        return cloud.provider if cloud is not None else None
    connection = connections.get(ref.removeprefix("connection:").partition("/")[0])
    return connection.provider if connection is not None else None


class BotTurns:
    """Corre los turnos de los bots: uno por hilo a la vez.

    Args:
        store: El almacén de bots.
        connections: Registro de conexiones de proveedor; None si el perfil no monta nube.
        memory: Cliente de memoria.
        transport: Transporte de httpx inyectable (tests).
        should_remember: Regla de qué intercambios valen la pena guardar.
        jobs: Las programadas de los bots.
        now: El reloj (tests); el sistema le dice al bot la fecha y la hora de la casa.
        tz: La zona horaria de la casa; sin ella, la de la PC.
        mailbox_for: Dado el hilo de un bot, su buzón de correo, o None si no tiene
            una cuenta conectada (o si la cuenta hay que reconectarla).
    """

    def __init__(
        self,
        store: BotStore,
        *,
        connections: Any,
        memory: Memory,
        transport: httpx.AsyncBaseTransport | None = None,
        should_remember: Callable[[str, str], bool] = _default_should_remember,
        jobs: JobStore | None = None,
        mailbox_for: Callable[[str], MailBox | None] | None = None,
        proposals: MailProposals | None = None,
        servers_for: Callable[[], ServerTools | None] | None = None,
        mcp_for: Callable[[str], McpTools | None] | None = None,
        local_photo: Callable[[str], str | None] | None = None,
        computer_for: Callable[[str], ComputerTools | None] | None = None,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        tz: str | None = None,
    ) -> None:
        self.store = store
        self._now = now
        self._tz = tz or local_tz_name()
        self._proposals = proposals
        # Las herramientas de D-Control, leídas en cada turno: conectar o desconectar no pide reiniciar.
        self._servers_for = servers_for
        # Las herramientas MCP del bot, armadas en cada turno: habilitar un servidor no pide reiniciar.
        self._mcp_for = mcp_for
        # Una foto para un bot con modelo local: el texto que la reemplaza (la descripción que hace
        # la visión local), o None si ese modelo ve por sí mismo y la foto viaja tal cual.
        self._local_photo = local_photo
        # La computadora del bot (si tiene una creada), armada en cada turno.
        self._computer_for = computer_for
        self._jobs = jobs
        self._connections = connections
        self._memory = memory
        self._transport = transport
        self._should_remember = should_remember
        self._mailbox_for = mailbox_for
        # Por hilo, las cuentas que no abrieron en su último turno y por qué (las nombra el sistema).
        self._caidas: dict[str, dict[str, str]] = {}
        self._busy: set[str] = set()

    def model_ref(self) -> str:
        """El modelo general: el del creador y con el que nace un bot."""
        return self.store.get_setting(BOTS_MODEL_SETTING, DEFAULT_MODEL_REF)

    def effort(self) -> str:
        """El esfuerzo general; vacío = el que use el proveedor."""
        return self.store.get_setting(BOTS_EFFORT_SETTING, "")

    def choice(self, thread_id: str) -> tuple[str, str]:
        """El modelo y el esfuerzo de un hilo: los del bot; el creador, los generales."""
        if thread_id != CREATOR_THREAD:
            bot = self.store.get_bot(thread_id)
            if bot is not None and bot["model"]:
                return bot["model"], bot["effort"]
        return self.model_ref(), self.effort()

    def _endpoint(self, ref: str, effort: str) -> AgentEndpoint:
        """El endpoint de la referencia, con los parámetros del esfuerzo si ese modelo lo tiene."""
        endpoint = resolve_agent_endpoint(ref, connections=self._connections)
        # El local no tiene esfuerzos: ni se busca proveedor ni se avisa en el log.
        if not effort or ref in {"", "local"}:
            return endpoint
        provider = _provider_of(ref, self._connections)
        params = variant_params(provider, endpoint.model, effort)
        if not params:
            return endpoint
        return dataclasses.replace(endpoint, extra_body={**(endpoint.extra_body or {}), **params})

    def _elige_siempre(self, ref: str) -> bool:
        """Si a ese modelo hay que obligarlo a elegir herramienta en cada paso (ver `answer_tool`)."""
        return is_local_ref(ref) and local_is_llama_server()

    def _servers(self) -> ServerTools | None:
        if self._servers_for is None:
            return None
        try:
            return self._servers_for()
        except Exception as exc:  # noqa: BLE001 - D-Control no puede tirar abajo la charla
            logger.warning("no se pudo armar D-Control para el bot: %s", type(exc).__name__)
            return None

    def _mcp(self, thread_id: str) -> McpTools | None:
        if self._mcp_for is None or thread_id == CREATOR_THREAD:
            return None
        try:
            return self._mcp_for(thread_id)
        except Exception as exc:  # noqa: BLE001 - un servidor MCP no puede tirar abajo la charla
            logger.warning("no se pudieron armar las herramientas MCP del bot: %s", type(exc).__name__)
            return None

    def _computadora(self, thread_id: str) -> ComputerTools | None:
        if self._computer_for is None or thread_id == CREATOR_THREAD:
            return None
        try:
            return self._computer_for(thread_id)
        except Exception as exc:  # noqa: BLE001 - Docker no puede tirar abajo la charla
            logger.warning("no se pudo armar la computadora del bot: %s", type(exc).__name__)
            return None

    async def _buzon(self, thread_id: str) -> tuple[dict[str, MailBox] | None, str]:
        """Los buzones de las cuentas del bot del hilo y en qué estado está su correo: "activo" (abrió al
        menos una), "reconectar", "no_disponible" o "sin_cuenta".

        El creador nunca tiene correo. Nunca falla: sin correo el bot sigue charlando, y su pedido de
        correo dice por qué. Con varias cuentas (12/12/2026), las que no abren quedan en `_caidas` para
        que el sistema del turno las nombre; las demás andan igual.
        """
        self._caidas[thread_id] = {}
        if thread_id == CREATOR_THREAD:
            return None, "sin_cuenta"
        bot = self.store.get_bot(thread_id)
        cuentas = bot["mail_accounts"] if bot else []
        if not cuentas:
            return None, "sin_cuenta"
        abiertos: dict[str, MailBox] = {}
        caidas: dict[str, str] = {}
        if self._mailbox_for is not None:
            for cuenta in cuentas:
                try:
                    buzon = await asyncio.to_thread(self._mailbox_for, thread_id, cuenta)
                except CuentaNoDisponible as exc:
                    caidas[cuenta] = "reconectar" if exc.motivo == "reconectar" else "no_disponible"
                    continue
                except Exception as exc:  # noqa: BLE001 - el correo no puede tirar abajo la charla
                    logger.warning("no se pudo abrir el correo del bot %s: %s", thread_id, type(exc).__name__)
                    caidas[cuenta] = "no_disponible"
                    continue
                if buzon is None:
                    caidas[cuenta] = "no_disponible"
                else:
                    abiertos[cuenta] = buzon
        else:
            caidas = dict.fromkeys(cuentas, "no_disponible")
        self._caidas[thread_id] = caidas
        if abiertos:
            return abiertos, "activo"
        return None, "reconectar" if "reconectar" in caidas.values() else "no_disponible"

    def _avisar_correo_una_vez_por_dia(self, thread_id: str, estado: str) -> None:
        """Una nota en la charla por día cuando una programada corre sin el correo de su bot."""
        bot = self.store.get_bot(thread_id)
        cuenta = ", ".join(self._caidas.get(thread_id) or {}) or (bot["mail_account"] if bot else "")
        if estado == "reconectar":
            texto = f"El correo de {cuenta} necesita volver a conectarse en Correo: esta tarea corrió sin él."
        else:
            texto = f"El correo de {cuenta} no está disponible ahora: esta tarea corrió sin él."
        hoy = datetime.now(UTC).date().isoformat()
        for mensaje in self.store.list_messages(thread_id, limit=200):
            if mensaje["role"] == "event" and mensaje["content"] == texto and mensaje["created_at"][:10] == hoy:
                return
        self.store.add_message(thread_id, role="event", content=texto)

    def is_busy(self, thread_id: str) -> bool:
        """Si el hilo tiene un turno en curso (para quien entra a la charla a mitad)."""
        return thread_id in self._busy

    def check(self, thread_id: str, *, text: str | None, retry: bool, image: str | None = None) -> None:
        """Rechaza un turno que no se puede empezar, antes de abrir la transmisión.

        Raises:
            BotNotFound: El hilo no existe.
            BotArchived: El bot está archivado.
            ThreadBusy: Ya hay un turno corriendo en el hilo.
            InvalidTurn: Mensaje vacío o demasiado largo.
            NothingToRetry: Se pidió reintentar y el último turno salió bien.
        """
        if thread_id != CREATOR_THREAD:
            bot = self.store.get_bot(thread_id)
            if bot is None:
                raise BotNotFound(thread_id)
            if bot["archived"]:
                raise BotArchived(thread_id)
        if thread_id in self._busy:
            raise ThreadBusy(thread_id)
        if retry:
            pending = self.store.last_failed_turn(thread_id)
            if pending is None:
                raise NothingToRetry(thread_id)
            hechos = self._efectos_del_turno(thread_id, pending["user"])
            if hechos:
                raise TurnUncertain(
                    "No lo reintento solo: antes de cortarse ya había " + ", ".join(hechos) + ". "
                    "Fijate en la charla y, si hace falta, pedímelo de nuevo."
                )
            return
        clean = (text or "").strip()
        if image is not None:
            check_image(image)
        elif not clean:
            raise InvalidTurn("el mensaje está vacío")
        if len(clean) > MAX_TEXT_CHARS:
            raise InvalidTurn(f"el mensaje no puede pasar de {MAX_TEXT_CHARS} caracteres")

    def reserve(self, thread_id: str, *, text: str | None, retry: bool, image: str | None = None) -> None:
        """`check` y, si pasa, deja el hilo tomado. Quien reserva tiene que llamar a `run`."""
        self.check(thread_id, text=text, retry=retry, image=image)
        self._busy.add(thread_id)

    def release(self, thread_id: str) -> None:
        """Suelta un hilo tomado con `reserve`. No hace nada si ya estaba libre."""
        self._busy.discard(thread_id)

    async def run(
        self,
        thread_id: str,
        text: str | None,
        emit: Emit,
        *,
        retry: bool = False,
        reserved: bool = False,
        image: str | None = None,
    ) -> dict[str, Any]:
        """Corre un turno y devuelve el mensaje que quedó guardado como respuesta.

        Args:
            thread_id: Un id de bot o el hilo del creador.
            text: Lo que dijo la persona. Se ignora al reintentar.
            emit: Recibe los eventos del turno: `user`, `delta`, `step`, `draft`, `bot`
                y al final `done` o `error`.
            retry: Volver a correr el último turno, que falló o quedó sin respuesta.
            reserved: El hilo ya fue tomado con `reserve`.
            image: Una foto (data URL png/jpeg/webp). La ve el modelo del bot en este
                turno; en la charla queda sólo la marca `📷 foto`.

        Returns:
            El mensaje del asistente: `status` es `ok` o `failed`.

        Raises:
            Lo mismo que `check`, si el turno no puede empezar.
        """
        if not reserved:
            self.reserve(thread_id, text=text, retry=retry, image=image)
        try:
            return await self._run(thread_id, text, emit, retry=retry, image=image)
        finally:
            self._busy.discard(thread_id)

    async def _run(
        self, thread_id: str, text: str | None, emit: Emit, *, retry: bool, image: str | None = None
    ) -> dict[str, Any]:
        store = self.store
        if retry:
            pending = store.last_failed_turn(thread_id)
            if pending is None:
                raise NothingToRetry(thread_id)
            user = pending["user"]
            if pending["failed"] is not None:
                store.mark_retried(pending["failed"]["id"])
            history = [m for m in store.history(thread_id) if m["seq"] < user["seq"]]
            # Una foto no se reintenta: no se guardó. Viaja la marca, que el modelo lee.
            prompt: str | list[dict[str, Any]] = user["content"]
        else:
            history = store.history(thread_id)
            said = (text or "").strip()
            # La foto no se guarda: queda la marca, y el modelo la ve sólo en este turno.
            content = f"{said}\n{PHOTO_MARK}".strip() if image else said
            user = store.add_message(thread_id, role="user", content=content)
            prompt = with_image(said, image)
            if image and self._local_photo is not None and is_local_ref(self.choice(thread_id)[0]):
                # El que conversa en Daimon-O no ve: sin esto el núcleo rechazaba el turno entero
                # con «image input is not supported» (28/11).
                seen = await asyncio.to_thread(self._local_photo, image)
                if seen is not None:
                    prompt = f"{said or 'Mirá esta foto.'}\n\n{seen}"
        await emit({"type": "user", "message": user})

        buzon, estado = await self._buzon(thread_id)
        tools = BotTools(
            store,
            thread_id,
            jobs=self._jobs,
            mailbox=buzon,
            proposals=self._proposals,
            servers=self._servers(),
            mcp=self._mcp(thread_id),
            computer=await asyncio.to_thread(self._computadora, thread_id),
        )
        # Una cuenta escrita en el mensaje va ya resuelta: el modelo chico la hace de cabeza y la
        # erra aunque tenga la calculadora (19/11: «15 % de 48.900» dio 7335,5).
        cuenta = solved_in(user["content"])
        try:
            ref, effort = self.choice(thread_id)
            endpoint = self._endpoint(ref, effort)
            # Los recuerdos personales viajan con el prompt: sólo si no sale de la máquina.
            hits = await asyncio.to_thread(
                self._memory.recall_hits, user["content"], MAX_RECALLED, private=ref == "local"
            )
            hits = hits[:MAX_RECALLED]
            try:
                outcome = await run_tool_agent(
                    endpoint=endpoint,
                    tools=_EmittingTools(tools, emit),
                    system=self._system(thread_id, estado=estado, computadora=tools.tiene_computadora)
                    + memory_block([hit["text"] for hit in hits])
                    + (f"\n\n{solved_note(cuenta)}" if cuenta else ""),
                    prompt=prompt,
                    history=history_with_pointer(store, thread_id, history),
                    on_delta=lambda piece: emit({"type": "delta", "text": piece}),
                    max_steps=(
                        MAX_STEPS_PC
                        if tools.tiene_computadora
                        else MAX_STEPS_CORREO
                        if buzon is not None
                        else MAX_STEPS
                    ),
                    max_tokens=MAX_TOKENS,
                    wrap_up=True,
                    transport=self._transport,
                    # El modelo local chico, librado a elegir, dice que hizo en vez de hacer.
                    answer_tool=self._elige_siempre(ref),
                )
                respuesta = _respuesta_de(outcome, tools.uso_correo)
                # Si el número no quedó bien en lo que escribió, se agrega la cuenta exacta.
                respuesta = _Respuesta(with_exact_result(respuesta.output, cuenta), respuesta.model_id, respuesta.steps)
            except AgentLoopError as exc:
                # La cuenta cayó y el modelo insistió con la misma llamada: el turno termina con el aviso.
                if not _bucle_de_correo(exc, tools):
                    raise
                respuesta = _Respuesta(_CAIDA_FINAL, endpoint.model, [])
        except asyncio.CancelledError:
            # El host se apaga o la tarea se cancela: no hay a quién avisarle, pero la
            # ficha a medio proponer no puede quedar colgada. El pedido queda sin
            # respuesta, que es justo lo que `last_failed_turn` deja reintentar.
            self._discard_pending(tools)
            raise
        except Exception as exc:  # noqa: BLE001 - cualquier falla del turno se escribe, no se pierde
            logger.warning("turno de bot fallido en %s: %s", thread_id, exc)
            # Primero el fallo, que es lo que la regla promete; después la limpieza.
            failed = store.add_message(thread_id, role="assistant", content="", status="failed", error=str(exc)[:500])
            self._discard_pending(tools)
            await emit({"type": "error", "message": failed})
            return failed

        reply = store.add_message(thread_id, role="assistant", content=respuesta.output, steps=respuesta.steps)
        # La persona estaba ahí cuando contestó: lo de su propia charla no es "nuevo".
        store.mark_read(thread_id, reply["seq"])
        # El ámbito de un bot no es personal: un turno posterior en nube lo recuerda y
        # lo manda al proveedor. Lo que se contestó con recuerdos personales en el
        # prompt no se guarda ahí, o saldría de la máquina por la puerta de atrás.
        # Y lo que se dijo en local se guarda privado, aunque no haya usado recuerdos.
        used_private = any(is_private_scope(hit.get("scope")) for hit in hits)
        scope = bot_scope(thread_id, private=used_private or ref == "local")
        # Un turno que tocó correo no se recuerda: lo que cita un correo no es un dato de la persona.
        if scope is not None and not tools.uso_correo and self._should_remember(user["content"], respuesta.output):
            self._memory.remember_async(
                user["content"][:80],
                f"Usuario: {user['content']}\n{self._speaker(thread_id)}: {respuesta.output}",
                scope=scope,
            )
        await emit({"type": "done", "message": reply, "model": respuesta.model_id})
        return reply

    async def run_scheduled(self, job: dict[str, Any]) -> dict[str, Any] | None:
        """Corre una tarea programada en el hilo de su bot, sin nadie del otro lado.

        Returns:
            El mensaje que dejó el bot, o None si no tenía nada que contar (calla).

        Raises:
            ThreadBusy: El bot está contestando una charla: el reloj lo intenta después.
            Exception: El modelo o el proveedor fallaron; el reloj cuenta el fallo.
        """
        thread_id = job["bot_id"]
        if thread_id in self._busy:
            raise ThreadBusy(thread_id)
        self._busy.add(thread_id)
        try:
            store = self.store
            buzon, estado = await self._buzon(thread_id)
            if estado in ("reconectar", "no_disponible"):
                self._avisar_correo_una_vez_por_dia(thread_id, estado)
            tools = BotTools(
                store,
                thread_id,
                jobs=self._jobs,
                scheduled=True,
                mailbox=buzon,
                proposals=self._proposals,
                servers=self._servers(),
                mcp=self._mcp(thread_id),
                antes_de_actuar=lambda: self._jobs.mark_acted(job["id"]) if self._jobs is not None else None,
            )
            ref, effort = self.choice(thread_id)
            endpoint = self._endpoint(ref, effort)
            hits = await asyncio.to_thread(self._memory.recall_hits, job["text"], MAX_RECALLED, private=ref == "local")
            plazo = SCHEDULED_TIMEOUT_CORREO_S if buzon is not None else SCHEDULED_TIMEOUT_S
            try:
                try:
                    outcome = await asyncio.wait_for(
                        run_tool_agent(
                            endpoint=endpoint,
                            tools=tools,
                            system=self._system(thread_id, estado=estado, programada=True)
                            + memory_block([hit["text"] for hit in hits[:MAX_RECALLED]]),
                            prompt=_SCHEDULED_PROMPT.format(task=job["text"]),
                            history=history_with_pointer(store, thread_id, store.history(thread_id)),
                            max_steps=MAX_STEPS_CORREO if buzon is not None else MAX_STEPS,
                            max_tokens=MAX_TOKENS,
                            wrap_up=True,
                            transport=self._transport,
                            answer_tool=self._elige_siempre(ref),
                        ),
                        timeout=plazo,
                    )
                except TimeoutError:
                    # Un TimeoutError sin texto dejaría el motivo de la programada en blanco.
                    raise RuntimeError(f"la tarea pasó de {plazo:g} s y se cortó") from None
                respuesta = _respuesta_de(outcome, tools.uso_correo)
            except AgentLoopError as exc:
                if not _bucle_de_correo(exc, tools):
                    raise
                respuesta = _Respuesta(_CAIDA_FINAL, endpoint.model, [])
            except ProviderLimited as exc:
                # Sólo se espera y se reintenta entera si todavía no hizo nada: si no, se repetiría.
                if tools.hizo_algo:
                    raise RuntimeError(str(exc)) from exc
                raise
            reply = respuesta.output.strip()
            if not reply or reply.strip(" .!").upper() == SILENT_REPLY:
                return None
            # La marca y la respuesta van juntas: una tarea que calla no deja rastro en la charla.
            store.add_message(thread_id, role="event", content=f"⏰ Tarea: {job['text']}")
            return store.add_message(thread_id, role="assistant", content=reply, steps=respuesta.steps)
        finally:
            self._busy.discard(thread_id)

    def _efectos_del_turno(self, thread_id: str, user: dict[str, Any]) -> list[str]:
        """Lo que dejó hecho el turno de `user` (que no cerró), según lo que quedó guardado.

        Idea de OpenBot (boot-recovery): un turno cortado que ya tuvo efectos no se repite a ciegas.
        Las fichas y propuestas de un turno que falló ya se descartaron (`_discard_pending`); las que
        siguen pendientes son de uno que se cortó de golpe (el host se cayó).
        """
        # Todo se guarda con la hora completa (microsegundos): se compara exacto.
        since = datetime.fromisoformat(user["created_at"])

        def despues(moment: str | None) -> bool:
            return bool(moment) and datetime.fromisoformat(moment) >= since

        hechos: list[str] = []
        notas = self.store.events_after(thread_id, user["seq"])
        if notas:
            hechos.append("tocado el correo" if len(notas) == 1 else f"tocado el correo {len(notas)} veces")
        if thread_id == CREATOR_THREAD:
            fichas = [d for d in self.store.list_drafts() if despues(d["created_at"])]
            if fichas:
                hechos.append("propuesto una ficha" if len(fichas) == 1 else f"propuesto {len(fichas)} fichas")
        else:
            if self._jobs is not None:
                nuevas = [j for j in self._jobs.list(thread_id) if despues(j["created_at"])]
                if nuevas:
                    hechos.append("programado algo" if len(nuevas) == 1 else f"programado {len(nuevas)} cosas")
            if self._proposals is not None:
                correos = [
                    p
                    for p in self._proposals.pending(thread_id)
                    if despues(p.get("created_at")) and p["status"] != "discarded"
                ]
                if correos:
                    hechos.append("propuesto un correo" if len(correos) == 1 else f"propuesto {len(correos)} correos")
        return hechos

    def _discard_pending(self, tools: BotTools) -> None:
        """Descarta las fichas que este turno propuso y nadie resolvió todavía.

        Un turno que no cerró se puede reintentar, y el modelo las volvería a
        proponer: quedarían dos iguales. La que la persona ya confirmó (puede
        hacerlo apenas aparece, con el turno todavía corriendo) no se toca.
        """
        for event in tools.events:
            if event["type"] != "draft":
                continue
            try:
                self.store.discard_draft(event["draft"]["id"])
            except (DraftNotPending, BotNotFound):
                continue
        # Un correo propuesto en un turno que no cerró: el reintento lo volvería a proponer. Si la persona
        # ya lo aprobó o descartó, el kernel lo dice con un error y no se toca.
        if self._proposals is None:
            return
        for event in tools.events:
            if event["type"] != "proposal":
                continue
            try:
                self._proposals.discard(event["proposal"]["id"])
            except (KeyError, ValueError):
                continue

    def _system(
        self, thread_id: str, *, estado: str = "sin_cuenta", programada: bool = False, computadora: bool = False
    ) -> str:
        ahora = now_block(self._now(), self._tz)
        if thread_id == CREATOR_THREAD:
            return creator_system(self.store.list_bots()) + ahora
        bot = self.store.get_bot(thread_id)
        if bot is None:
            raise BotNotFound(thread_id)
        caidas = self._caidas.get(thread_id) or {}
        return bot_system(bot, estado=estado, programada=programada, computadora=computadora, caidas=caidas) + ahora

    def _speaker(self, thread_id: str) -> str:
        if thread_id == CREATOR_THREAD:
            return CREATOR_NAME
        bot = self.store.get_bot(thread_id)
        return bot["name"] if bot else "Bot"
