"""Las herramientas de los bots: crear uno, editarse y programar.

`crear_bot` sólo existe en el hilo del creador; `editar_bot` y las de programar
(`programar`, `ver_programadas`, `quitar_programada`, pieza 4) sólo en el de un
bot, que se edita y se programa a sí mismo: ningún bot toca a otro. Un pedido mal formado
vuelve como texto que empieza con "Error:", para que el modelo lo corrija en el
turno siguiente en vez de romper el turno.

`crear_bot` no crea nada: deja una ficha pendiente. El bot nace cuando la
persona la confirma (`BotStore.confirm_draft`).

Un bot con cuenta de correo suma las herramientas de `mail_tools` (también en sus
programadas). El creador nunca tiene correo.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from ..agents.tool_schemas import openai_tool_schemas
from ..tools.calculator import calculate
from ..tools.registry import ToolError
from .appearance import EYE_STYLE_IDS, SHELL_COLOR_IDS
from .computer_tools import NOMBRES_PC, ComputerTools
from .mail_tools import LEEN_CORREO, NOMBRES_CORREO, ErrorPedido, MailTools
from .mcp_tools import McpTools
from .proposals import MailProposals
from .schedule import InvalidSchedule, describe_next, local_tz_name, parse_schedule
from .server_tools import NOMBRES_SERVIDORES, ServerTools
from .store import CREATOR_THREAD, BotNotFound, BotStore, InvalidBot

if TYPE_CHECKING:
    from ..mail.mailbox import MailBox
    from .jobs import JobStore

#: Cuántos correos puede proponer un bot en un mismo turno, aunque el modelo llame varias veces.
MAX_PROPUESTAS_TURNO = 3

_JOB_KINDS = {"recordatorio": "reminder", "tarea": "task"}
_JOB_KIND_WORDS = {"reminder": "recordatorio", "task": "tarea"}

#: Cuántas fichas pueden esperar confirmación a la vez. Un modelo que se queda
#: llamando a `crear_bot` no puede llenar la pantalla de propuestas.
MAX_PENDING_DRAFTS = 5

#: Nombre del argumento que ve el modelo -> campo del bot.
_EDIT_FIELDS = {
    "nombre": "name",
    "mision": "mission",
    "personalidad": "personality",
    "ojos": "eye_style",
    "carcasa": "shell_color",
}


def _calcular(args: dict[str, Any]) -> str:
    """La cuenta resuelta como texto para el modelo; una cuenta imposible vuelve como «Error:»."""
    try:
        resultado = calculate({"expresion": str(args.get("expresion") or "")})
    except ToolError as exc:
        return f"Error: {exc}"
    if "error" in resultado:
        return f"Error: {resultado['error']}"
    texto = f"{resultado['expresion']} = {resultado['resultado']}"
    if resultado.get("fraccion"):
        texto += f" (exacto: {resultado['fraccion']})"
    return texto + (" (redondeado)" if resultado.get("redondeado") else "")


def _slug(value: str) -> str:
    """`" Verde Auro "` -> `"verde-auro"`: el modelo escribe los ids como los lee una persona."""
    return "-".join(value.strip().lower().replace("_", " ").split())


# Lo viejo de la charla: buscar y leer, sólo en la del propio bot (ninguno lee a otro).
HISTORIAL = ("historial_buscar", "historial_leer")
# La calculadora exacta (`tools/calculator.py`): la tienen todos, el creador también.
CALCULAR = "calcular"
HISTORIAL_HITS = 8
HISTORIAL_EXTRACTO = 240
HISTORIAL_LECTURA = 1500


def _linea_de_historial(message: dict[str, Any], largo: int, *, alrededor: str | None = None) -> str:
    """`#seq · fecha · quién: texto`, con el texto cortado (alrededor de lo buscado, si se pasa)."""
    quien = "persona" if message["role"] == "user" else "vos"
    texto = " ".join(message["content"].split())
    if len(texto) > largo:
        donde = texto.lower().find(alrededor.lower()) if alrededor else -1
        inicio = max(0, donde - largo // 3) if donde > 0 else 0
        texto = ("…" if inicio else "") + texto[inicio : inicio + largo] + "…"
    return f"#{message['seq']} · {message['created_at'][:16].replace('T', ' ')} · {quien}: {texto}"


class BotTools:
    """Despacha las herramientas de un hilo y junta lo que hay que avisarle a la pantalla.

    Attributes:
        events: Lo que cambió en este turno (`draft` o `bot`), para que quien corre el
            turno lo reenvíe al cliente sin volver a leer el almacén.
    """

    def __init__(
        self,
        store: BotStore,
        thread_id: str,
        *,
        jobs: JobStore | None = None,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        tz: str | None = None,
        scheduled: bool = False,
        mailbox: MailBox | None = None,
        proposals: MailProposals | None = None,
        servers: ServerTools | None = None,
        mcp: McpTools | None = None,
        computer: ComputerTools | None = None,
        antes_de_actuar: Callable[[], None] | None = None,
    ) -> None:
        """
        Args:
            store: Los bots.
            thread_id: El hilo del turno.
            jobs: Las programadas; sin ellas, el bot no programa.
            now: El reloj (inyectable en tests).
            tz: La zona horaria de la PC; sin ella, la del sistema.
            scheduled: El turno lo despertó el reloj: sólo puede mirar sus programadas,
                no crear otras (una tarea que programa tareas se encadenaría sola).
            mailbox: El correo del bot: sus buzones por cuenta (o uno solo); None si no tiene ninguno abierto.
            proposals: Donde se guardan los correos propuestos; sin ellos, el bot no propone.
                Una programada tampoco propone: nadie del otro lado puede decidir a tiempo.
            servers: Las herramientas de D-Control; None si el conector no está configurado.
                Nunca en el hilo del creador. La programada sólo mira.
            mcp: Las herramientas MCP de los servidores que la persona le habilitó (sólo las que
                leen). Nunca en el hilo del creador.
            antes_de_actuar: Se llama justo antes de tocar la cuenta de correo (no al leerla).
            computer: Las herramientas de su computadora, si tiene una. Nunca en el hilo del creador
                ni en una programada: operar la pantalla sin nadie mirando queda para más adelante.
        """
        self._store = store
        self._thread_id = thread_id
        self._jobs = jobs
        self._now = now
        self._tz = tz or local_tz_name()
        self._scheduled = scheduled
        self._proposals = proposals
        self._antes_de_actuar = antes_de_actuar
        puede_proponer = proposals is not None and not scheduled
        self._mail = (
            MailTools(
                mailbox,
                emit_note=self._nota_de_correo,
                proponer=self._proponer_envio if puede_proponer else None,
            )
            if mailbox is not None and thread_id != CREATOR_THREAD
            else None
        )
        self._servers = servers if thread_id != CREATOR_THREAD else None
        self._mcp = mcp if thread_id != CREATOR_THREAD else None
        if self._mcp is not None and scheduled:
            # Una programada no propone: nadie del otro lado puede decidir a tiempo.
            self._mcp = self._mcp.solo_lectura()
        if self._mcp is not None:
            # Una propuesta MCP se ve en la charla al toque, como un correo propuesto.
            self._mcp.al_proponer(lambda propuesta: self.events.append({"type": "proposal", "proposal": propuesta}))
        if self._servers is not None and scheduled:
            self._servers = self._servers.read_only()
        self.events: list[dict[str, Any]] = []
        self._pc = computer if thread_id != CREATOR_THREAD and not scheduled else None
        # Lo que el turno tocó en el correo (archivar, etiquetar…): con algo hecho, no se reintenta solo.
        self.notas_de_correo = 0

    @property
    def hizo_algo(self) -> bool:
        """Si el turno dejó algún efecto: una ficha, un cambio, una programada, una propuesta o algo en el correo."""
        return bool(self.events) or self.notas_de_correo > 0 or (self._pc is not None and self._pc.actuo)

    @property
    def tiene_computadora(self) -> bool:
        return self._pc is not None

    def take_images(self) -> list[str]:
        """Las capturas de pantalla del último paso, para que el bucle se las muestre al modelo."""
        return self._pc.take_images() if self._pc is not None else []

    def names(self) -> tuple[str, ...]:
        if self._thread_id == CREATOR_THREAD:
            return ("crear_bot", *HISTORIAL, CALCULAR)
        if self._jobs is None:
            propias: tuple[str, ...] = ("editar_bot",)
        elif self._scheduled:
            propias = ("ver_programadas",)
        else:
            propias = ("editar_bot", "programar", "ver_programadas", "quitar_programada")
        propias += (*HISTORIAL, CALCULAR)
        if self._servers is not None:
            propias += self._servers.names()
        if self._mail is not None:
            propias += self._mail.names()
        if self._pc is not None:
            propias += NOMBRES_PC
        return propias + self._mcp.names() if self._mcp is not None else propias

    def schemas(self) -> list[dict[str, Any]]:
        """Los esquemas para el modelo: los fijos de Daimon y los que publica cada servidor MCP."""
        mcp = set(self._mcp.names()) if self._mcp is not None else set()
        fijas = openai_tool_schemas(tuple(n for n in self.names() if n not in mcp))
        return fijas + (self._mcp.schemas() if self._mcp is not None else [])

    @property
    def uso_correo(self) -> bool:
        """Si el turno pidió alguna herramienta de correo (un turno así no se recuerda)."""
        return self._mail is not None and self._mail.uso

    @property
    def correo_caido(self) -> bool:
        """Si la cuenta de correo resultó necesitar reconexión durante el turno."""
        return self._mail is not None and self._mail.correo_caido

    def _proponer_envio(self, **pedido: Any) -> None:
        """Guarda la propuesta del turno. La charla la muestra; el modelo sólo recibe el texto fijo."""
        if self._proposals is None:
            raise InvalidBot("este bot no puede proponer correos")
        ya = sum(1 for evento in self.events if evento["type"] == "proposal")
        if ya >= MAX_PROPUESTAS_TURNO:
            raise ErrorPedido(
                f"ya propusiste {MAX_PROPUESTAS_TURNO} correos en este turno: el resto que los proponga en otro turno"
            )
        bot = self._store.get_bot(self._thread_id)
        if bot is None:
            raise BotNotFound(self._thread_id)
        # La cuenta la eligió la herramienta entre las del bot; sin elegir (un buzón suelto), la primera.
        cuenta = pedido.pop("account", "") or bot["mail_account"]
        if cuenta not in bot["mail_accounts"]:
            raise InvalidBot(f"{cuenta} no es una cuenta de este bot")
        propuesta = self._proposals.propose(self._thread_id, cuenta, **pedido)
        self.events.append({"type": "proposal", "proposal": propuesta})

    def _nota_de_correo(self, texto: str) -> None:
        """Lo que una acción tocó en el correo, como fila de la charla (el modelo no la lee)."""
        self.notas_de_correo += 1
        self._store.add_message(self._thread_id, role="event", content=texto)

    async def call(self, name: str, args: dict[str, Any]) -> str:
        if name not in self.names():
            return f"Error: la herramienta {name!r} no está disponible en esta conversación."
        if self._mail is not None and name in NOMBRES_CORREO:
            if self._antes_de_actuar is not None and name not in LEEN_CORREO:
                self._antes_de_actuar()
            return await self._mail.call(name, args)
        if self._servers is not None and name in NOMBRES_SERVIDORES:
            return await self._servers.call(name, args)
        if self._mcp is not None and name in self._mcp.names():
            return await self._mcp.call(name, args)
        if self._pc is not None and name in NOMBRES_PC:
            resultado = await self._pc.call(name, args)
            if name == "pedir_control" and self._pc.pidio_control and not resultado.startswith("Error"):
                # Queda en la charla, como lo que el bot toca en el correo; la pantalla abre su computadora.
                self._store.add_message(
                    self._thread_id, role="event", content=f"Pide que tomes el control: {self._pc.pedido_actual}"
                )
                self.events.append({"type": "computer_request", "request": self._pc.pedido_actual})
            return resultado
        try:
            if name == "crear_bot":
                return self._crear_bot(args)
            if name == "programar":
                return self._programar(args)
            if name == "ver_programadas":
                return self._ver_programadas()
            if name == CALCULAR:
                return _calcular(args)
            if name == "historial_buscar":
                return self._historial_buscar(args)
            if name == "historial_leer":
                return self._historial_leer(args)
            if name == "quitar_programada":
                return self._quitar_programada(args)
            return self._editar_bot(args)
        except (InvalidBot, InvalidSchedule) as exc:
            return f"Error: {exc}"
        except BotNotFound:
            return "Error: no existe esa programada (mirá los ids con ver_programadas)."

    def _crear_bot(self, args: dict[str, Any]) -> str:
        fields = {key: args.get(key, "") for key in ("nombre", "mision", "personalidad")}
        if not all(isinstance(value, str) for value in fields.values()):
            raise InvalidBot("nombre, mision y personalidad tienen que ser texto")
        if len(self._store.list_drafts()) >= MAX_PENDING_DRAFTS:
            raise InvalidBot(
                f"ya hay {MAX_PENDING_DRAFTS} fichas esperando que la persona las confirme o las descarte. "
                "No prepares otra: pedile que resuelva las que tiene en pantalla"
            )
        draft = self._store.create_draft(
            name=fields["nombre"], mission=fields["mision"], personality=fields["personalidad"]
        )
        self.events.append({"type": "draft", "draft": draft})
        return (
            f"Ficha lista: «{draft['name']}» (ojos {draft['eye_style']}, carcasa {draft['shell_color']}). "
            "El bot TODAVÍA NO EXISTE: la persona tiene que confirmar la ficha en pantalla. "
            "Contale qué propusiste y pedile que la confirme; no digas que ya está creado."
        )

    def _editar_bot(self, args: dict[str, Any]) -> str:
        changes: dict[str, Any] = {}
        for argument, field in _EDIT_FIELDS.items():
            if argument not in args or args[argument] is None:
                continue
            value = args[argument]
            if field in {"eye_style", "shell_color"} and isinstance(value, str):
                value = _slug(value)
            changes[field] = value
        if not changes:
            raise InvalidBot(
                "no dijiste qué cambiar. Podés cambiar: nombre, mision, personalidad, "
                f"ojos ({', '.join(EYE_STYLE_IDS)}) o carcasa ({', '.join(SHELL_COLOR_IDS)})"
            )
        bot = self._store.update_bot(self._thread_id, **changes)
        self.events.append({"type": "bot", "bot": bot})
        done = ", ".join(f"{argument} → {bot[field]}" for argument, field in _EDIT_FIELDS.items() if field in changes)
        return f"Hecho: {done}."

    def _programar(self, args: dict[str, Any]) -> str:
        assert self._jobs is not None
        kind = _JOB_KINDS.get(str(args.get("clase", "")).strip().lower())
        if kind is None:
            raise InvalidBot("la clase va 'recordatorio' (un texto fijo) o 'tarea' (algo que hacés vos)")
        horario, texto = args.get("horario"), args.get("texto")
        if not isinstance(horario, str) or not isinstance(texto, str):
            raise InvalidBot("horario y texto tienen que ser texto")
        now = self._now()
        schedule = parse_schedule(horario, now=now, tz=self._tz)
        job = self._jobs.create(self._thread_id, kind=kind, text=texto, schedule=schedule, now=now)
        when = describe_next(datetime.fromisoformat(job["next_run_at"]), tz=self._tz, now=now)
        repeat = "" if job["repeat"] == "una vez" else f" ({job['repeat']})"
        self._store.add_message(
            self._thread_id,
            role="event",
            content=f"Programado: {_JOB_KIND_WORDS[kind]} «{job['text']}»{repeat} · próximo {when}",
        )
        self.events.append({"type": "job", "job": job})
        return (
            f"Programado ({job['id']}): {_JOB_KIND_WORDS[kind]} «{job['text']}», {job['repeat']}. "
            f"La próxima vez: {when}. Decíselo a la persona con esa hora."
        )

    def _historial_buscar(self, args: dict[str, Any]) -> str:
        texto = args.get("texto")
        if not isinstance(texto, str) or len(texto.strip()) < 2:
            raise InvalidBot("decime qué buscar (al menos 2 letras)")
        found = self._store.search_said(self._thread_id, texto.strip(), limit=HISTORIAL_HITS)
        if not found:
            return f"No hay nada con «{texto.strip()}» en esta charla."
        return "\n".join(_linea_de_historial(m, HISTORIAL_EXTRACTO, alrededor=texto.strip()) for m in found)

    def _historial_leer(self, args: dict[str, Any]) -> str:
        desde, cantidad = args.get("desde"), args.get("cantidad", 10)
        if not isinstance(desde, int) or isinstance(desde, bool) or desde < 0:
            raise InvalidBot("desde tiene que ser el número (#) de un mensaje")
        if not isinstance(cantidad, int) or isinstance(cantidad, bool):
            raise InvalidBot("cantidad tiene que ser un número")
        mensajes = self._store.read_said(self._thread_id, start=desde, count=max(1, min(20, cantidad)))
        if not mensajes:
            return f"No hay mensajes desde el #{desde} en esta charla."
        return "\n".join(_linea_de_historial(m, HISTORIAL_LECTURA) for m in mensajes)

    def _ver_programadas(self) -> str:
        assert self._jobs is not None
        jobs = self._jobs.list(self._thread_id)
        if not jobs:
            return "No tenés nada programado."
        now = self._now()
        lines = []
        for job in jobs:
            when = (
                describe_next(datetime.fromisoformat(job["next_run_at"]), tz=self._tz, now=now)
                if job["next_run_at"]
                else "sin próxima"
            )
            state = " · en pausa" if job["status"] == "paused" else ""
            lines.append(
                f"- {job['id']}: {_JOB_KIND_WORDS[job['kind']]} «{job['text']}», {job['repeat']}, próxima {when}{state}"
            )
        return "\n".join(lines)

    def _quitar_programada(self, args: dict[str, Any]) -> str:
        assert self._jobs is not None
        job_id = args.get("id")
        if not isinstance(job_id, str) or not job_id.strip():
            raise InvalidBot("falta el id de la programada")
        self._jobs.remove(self._thread_id, job_id.strip())
        return f"Quitada: {job_id.strip()}."
