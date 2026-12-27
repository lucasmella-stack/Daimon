"""Las rutas de los bots: lo que consumen el escritorio y el teléfono.

Un turno se contesta como SSE (`text/event-stream`), un evento JSON por línea
`data:`. El turno corre en una tarea aparte de la conexión: si quien escucha se
va —se cerró la app, se cortó la red— el bot termina igual y la respuesta queda
guardada. Volver a entrar es releer los mensajes del hilo.

Las rutas fijas (`/v1/bots/settings`, `/v1/bots/drafts`) se declaran antes que
`/v1/bots/{bot_id}` para que ésta no se las quede.
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field

from ..approval_key import APPROVAL_HEADER, approval_header_ok
from ..auth_middleware import _local_browser_or_tool
from ..phone.origin import phone_device
from .clock import BotClock
from .jobs import JobStore
from .models import model_catalog
from .proposals import MailProposals
from .store import (
    BOTS_EFFORT_SETTING,
    BOTS_MODEL_SETTING,
    CREATOR_THREAD,
    BotNotFound,
    BotStore,
    DraftNotPending,
    InvalidBot,
    check_model,
    normalizar_cuenta,
)
from .turn import (
    BotArchived,
    BotTurns,
    InvalidTurn,
    Memory,
    NothingToRetry,
    ThreadBusy,
    TurnUncertain,
)
from .voice import DictationError, SpeechError, speak_for_bots, transcribe_for_bots

logger = logging.getLogger(__name__)

#: Lo más largo que se acepta como parcial del dictado en vivo: ~1 minuto en el AAC de 48 kbit/s
#: del teléfono. Más largo, el texto llega sólo al terminar.
PARTIAL_MAX_BYTES = 400_000


class BotCreate(BaseModel):
    name: str
    mission: str
    personality: str = ""
    eye_style: str | None = None
    shell_color: str | None = None
    model: str | None = None
    effort: str | None = None
    mail_account: str | None = None
    mail_accounts: list[str] | None = None


class BotUpdate(BaseModel):
    name: str | None = None
    mission: str | None = None
    personality: str | None = None
    eye_style: str | None = None
    shell_color: str | None = None
    model: str | None = None
    effort: str | None = None
    #: La cuenta de correo del bot; "" la quita. La elige la persona, nunca el modelo.
    mail_account: str | None = None
    #: Todas sus cuentas, en orden (12/12/2026); [] las quita. Reemplaza a `mail_account` si vienen las dos.
    mail_accounts: list[str] | None = None
    daily_wakeups: int | None = None
    #: Los servidores MCP que el bot puede usar; [] los quita. Los elige la persona, nunca el modelo.
    mcp_servers: list[str] | None = None
    #: Si el teléfono y la app de escritorio avisan cuando el bot dijo algo que nadie leyó.
    notify: bool | None = None


class JobPause(BaseModel):
    paused: bool


class ProposalApprove(BaseModel):
    #: La huella de lo que la persona vio en la tarjeta: el host manda sólo si coincide.
    payload_hash: str = Field(min_length=64, max_length=64)


class BotSettings(BaseModel):
    model: str
    effort: str = ""


class MessageCreate(BaseModel):
    text: str = ""
    #: Una foto como data URL (png, jpeg o webp, hasta 8 MB): la ve el modelo del bot.
    image: str | None = Field(default=None, max_length=12_000_000)


def _http_error(exc: Exception) -> HTTPException:
    """La excepción del dominio como respuesta HTTP: 404 no existe, 409 no ahora, 422 mal pedido."""
    if isinstance(exc, BotNotFound):
        return HTTPException(status_code=404, detail="no existe")
    if isinstance(exc, ThreadBusy):
        return HTTPException(status_code=409, detail="este bot todavía está contestando")
    if isinstance(exc, BotArchived):
        return HTTPException(status_code=409, detail="el bot está archivado")
    if isinstance(exc, TurnUncertain):
        return HTTPException(status_code=409, detail=str(exc))
    if isinstance(exc, NothingToRetry):
        return HTTPException(status_code=409, detail="no hay nada que reintentar")
    if isinstance(exc, DraftNotPending):
        return HTTPException(status_code=409, detail=str(exc))
    if isinstance(exc, InvalidBot | InvalidTurn):
        return HTTPException(status_code=422, detail=str(exc))
    raise exc


def build_bots_router(
    store: BotStore,
    *,
    connections: Any,
    memory: Memory,
    turns: BotTurns | None = None,
    jobs: JobStore | None = None,
    start_clock: bool = False,
    mail_accounts: Callable[[], list[str]] | None = None,
    mailbox_for: Callable[[str], Any] | None = None,
    proposals: MailProposals | None = None,
    servers_for: Callable[[], Any] | None = None,
    mcp_for: Callable[[str], Any] | None = None,
    local_photo: Callable[[str], str | None] | None = None,
    computer_for: Callable[[str], Any] | None = None,
    delete_computer: Callable[[str, bool], None] | None = None,
    mcp_servers: Callable[[], set[str]] | None = None,
    mcp_proposals: Any = None,
) -> APIRouter:
    """Arma las rutas `/v1/bots…`.

    Args:
        store: El almacén de bots.
        connections: Registro de conexiones de proveedor (para el ajuste "nube").
        memory: Cliente de memoria.
        turns: Corredor de turnos; inyectable para tests.
        jobs: Las programadas; inyectable para tests.
        start_clock: Que el reloj de los bots arranque y se apague con la app (el host
            de verdad); los tests lo dejan quieto y lo manejan a mano.
        mail_accounts: Las cuentas de correo conectadas en el host, leídas en cada pedido.
            None si el host no tiene correo: entonces ningún bot puede llevar una cuenta.
        mailbox_for: Dado el hilo de un bot, su buzón de correo (o None). Lo usan los turnos.
        proposals: Los correos propuestos por los bots. None si el host no tiene correo: entonces no hay propuestas.
        servers_for: Devuelve las herramientas de D-Control, o None si el conector no está configurado.
        mcp_for: Dado el hilo de un bot, sus herramientas MCP (o None). Lo usan los turnos.
        local_photo: Dada una foto, el texto que la reemplaza para un bot con modelo local (o None
            si ese modelo la ve por sí mismo).
        computer_for: Dado el hilo de un bot, las herramientas de su computadora (o None si no tiene).
        delete_computer: Al eliminar un bot, borra su bóveda y, con `True`, su computadora. Lanza
            `ComputadoraError` si no se puede: entonces el bot tampoco se elimina.
        mcp_servers: Los servidores MCP conectados en el host. None si el host no tiene MCP:
            entonces ningún bot puede tener uno habilitado.
        mcp_proposals: Las acciones MCP propuestas por los bots (`McpProposals`). Van por las mismas
            rutas que los correos; la lista las suma sólo con `?mcp=1` (el teléfono no las conoce).
    """
    router = APIRouter()
    schedules = jobs or JobStore(store)
    runner = turns or BotTurns(
        store,
        connections=connections,
        memory=memory,
        jobs=schedules,
        mailbox_for=mailbox_for,
        proposals=proposals,
        servers_for=servers_for,
        mcp_for=mcp_for,
        local_photo=local_photo,
        computer_for=computer_for,
    )
    if start_clock:
        clock = BotClock(store, schedules, runner)
        clock_task: list[asyncio.Task[None]] = []

        async def start() -> None:
            clock_task.append(asyncio.create_task(clock.run_forever(), name="bots-clock"))

        async def stop() -> None:
            for task in clock_task:
                task.cancel()

        router.add_event_handler("startup", start)
        router.add_event_handler("shutdown", stop)
    # Referencia fuerte a los turnos en curso: asyncio sólo guarda una débil, y un
    # turno que sobrevive a su conexión no puede desaparecer a mitad.
    running: set[asyncio.Task[None]] = set()

    def _revisar_cuenta(cuenta: Any) -> None:
        """Una cuenta asignada tiene que estar conectada en el host.

        Vacía o no texto pasa: la vacía limpia la asignación, y lo que no es texto lo rechaza el store.

        Raises:
            InvalidBot: La cuenta no está conectada.
        """
        if not isinstance(cuenta, str) or not normalizar_cuenta(cuenta):
            return
        conectadas = {normalizar_cuenta(correo) for correo in mail_accounts()} if mail_accounts else set()
        if normalizar_cuenta(cuenta) not in conectadas:
            raise InvalidBot(
                f"la cuenta {normalizar_cuenta(cuenta)} no está conectada en el correo del host. "
                "Conectala en Correo antes de asignarla"
            )

    def _revisar_cuentas(cambios: dict[str, Any]) -> None:
        """Cada cuenta pedida (una suelta o la lista) tiene que estar conectada; si falta una, no se guarda ninguna."""
        if "mail_accounts" in cambios:
            pedidas = cambios["mail_accounts"]
            for cuenta in pedidas if isinstance(pedidas, list) else []:
                _revisar_cuenta(cuenta)
        else:
            _revisar_cuenta(cambios.get("mail_account"))

    def _revisar_servidores(servidores: Any) -> None:
        """Los servidores MCP habilitados tienen que estar conectados en el host. Lo que no es lista lo
        rechaza el store."""
        if not isinstance(servidores, list) or not servidores:
            return
        conectados = mcp_servers() if mcp_servers else set()
        faltan = [s for s in servidores if isinstance(s, str) and s not in conectados]
        if faltan:
            raise InvalidBot(
                f"{', '.join(faltan)} no está conectado en el host. Conectalo en Conexiones antes de habilitarlo"
            )

    # --- lista y alta -------------------------------------------------------

    @router.get("/v1/bots")
    def list_bots(include_archived: bool = False) -> dict[str, Any]:
        return {
            "creator": store.creator_summary(),
            "bots": store.list_bots(include_archived=include_archived),
            "drafts": store.list_drafts(),
        }

    @router.post("/v1/bots", status_code=201)
    def create_bot(body: BotCreate) -> dict[str, Any]:
        try:
            datos = body.model_dump()
            if datos.get("mail_accounts") is None:
                datos.pop("mail_accounts", None)
            else:
                datos.pop("mail_account", None)
            _revisar_cuentas(datos)
            return store.create_bot(**datos)
        except InvalidBot as exc:
            raise _http_error(exc) from exc

    # --- ajustes ------------------------------------------------------------

    @router.get("/v1/bots/settings")
    def get_settings() -> dict[str, str]:
        return {"model": runner.model_ref(), "effort": runner.effort()}

    @router.put("/v1/bots/settings")
    def put_settings(body: BotSettings) -> dict[str, str]:
        try:
            check_model(body.model, body.effort)
        except InvalidBot as exc:
            raise _http_error(exc) from exc
        store.set_setting(BOTS_MODEL_SETTING, body.model)
        store.set_setting(BOTS_EFFORT_SETTING, body.effort)
        return {"model": runner.model_ref(), "effort": runner.effort()}

    partial_gate = threading.Lock()

    @router.post("/v1/bots/stt")
    def dictate(
        file: UploadFile | None = File(default=None),  # noqa: B008 - así declara FastAPI un archivo
        partial: bool = Form(default=False),  # noqa: B008
    ) -> dict[str, str]:
        """Lo grabado en el teléfono, en texto: el micrófono de la caja de la charla.

        Con `partial`, es el texto en vivo de un dictado que sigue grabando. Whisper procesa lo
        que recibe aunque el teléfono ya no espere la respuesta, y el 20/12 los parciales de un
        dictado de 33 minutos lo trabaron con 52 pedidos en cola: un parcial entra sólo si no
        hay otro en curso y si es corto. El texto final no pasa por esa guarda.
        """
        if file is None:
            raise HTTPException(status_code=400, detail="no llegó audio")
        audio = file.file.read()
        filename = file.filename or "audio.m4a"
        if not partial:
            return {"text": _transcribe(audio, filename)}
        if len(audio) > PARTIAL_MAX_BYTES:
            raise HTTPException(status_code=413, detail="el dictado ya es largo: el texto llega al terminar")
        if not partial_gate.acquire(blocking=False):
            raise HTTPException(status_code=429, detail="ya hay un parcial en curso")
        try:
            return {"text": _transcribe(audio, filename)}
        finally:
            partial_gate.release()

    def _transcribe(audio: bytes, filename: str) -> str:
        try:
            return transcribe_for_bots(audio, filename, connections=connections)
        except DictationError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @router.get("/v1/bots/{thread_id}/messages/{message_id}/speech")
    def message_speech(thread_id: str, message_id: str) -> Response:
        """Una respuesta del bot en voz alta (WAV): la charla por voz del teléfono.

        Se pide por id y no por texto: lo dicho no viaja en la dirección, y el
        reproductor del teléfono la toma tal cual. Con el bot en local, la dice la
        voz local; si no, la que eligió Stack.
        """
        message = store.get_message(thread_id, message_id)
        if message is None or message["role"] != "assistant" or message["status"] != "ok":
            raise HTTPException(status_code=404, detail="esa respuesta no existe")
        ref, _effort = runner.choice(thread_id)
        try:
            audio = speak_for_bots(message["content"], private=ref == "local", connections=connections)
        except SpeechError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return Response(audio, media_type="audio/wav", headers={"Cache-Control": "no-store"})

    @router.get("/v1/bots/models")
    def list_models() -> dict[str, Any]:
        """Lo que el selector de modelo de un bot ofrece: el local y los de cada conexión."""
        return model_catalog(connections)

    # --- fichas -------------------------------------------------------------

    @router.get("/v1/bots/drafts")
    def list_drafts() -> list[dict[str, Any]]:
        return store.list_drafts()

    @router.post("/v1/bots/drafts/{draft_id}/confirm", status_code=201)
    def confirm_draft(draft_id: str) -> dict[str, Any]:
        try:
            bot = store.confirm_draft(draft_id)
        except (BotNotFound, DraftNotPending) as exc:
            raise _http_error(exc) from exc
        # Queda escrito en la charla del creador: al releerla se ve cuándo nació cada bot.
        store.add_message(CREATOR_THREAD, role="event", content=f"Bot creado: {bot['name']}")
        return bot

    @router.post("/v1/bots/drafts/{draft_id}/discard")
    def discard_draft(draft_id: str) -> dict[str, Any]:
        try:
            return store.discard_draft(draft_id)
        except (BotNotFound, DraftNotPending) as exc:
            raise _http_error(exc) from exc

    # --- un bot -------------------------------------------------------------

    @router.get("/v1/bots/{bot_id}")
    def get_bot(bot_id: str) -> dict[str, Any]:
        bot = store.get_bot(bot_id)
        if bot is None:
            raise HTTPException(status_code=404, detail="no existe")
        return bot

    @router.patch("/v1/bots/{bot_id}")
    def update_bot(bot_id: str, body: BotUpdate) -> dict[str, Any]:
        try:
            changes = body.model_dump(exclude_none=True)
            if "mail_accounts" in changes:
                changes.pop("mail_account", None)
            _revisar_cuentas(changes)
            _revisar_servidores(changes.get("mcp_servers"))
            anterior = store.get_bot(bot_id)
            bot = store.update_bot(bot_id, **changes)
        except (BotNotFound, InvalidBot) as exc:
            raise _http_error(exc) from exc
        # Cada cuenta que se le quita: lo pendiente en ella ya no sale, se retira.
        if anterior and ("mail_account" in changes or "mail_accounts" in changes):
            for cuenta in set(anterior["mail_accounts"]) - set(bot["mail_accounts"]):
                _retirar_pendientes(cuenta, bot_id)
        # Un servicio que se le quita al bot: lo que tenía pendiente ahí ya no corre.
        if anterior and "mcp_servers" in changes and mcp_proposals is not None:
            quitados = set(anterior.get("mcp_servers") or []) - set(bot.get("mcp_servers") or [])
            if quitados:
                mcp_proposals.withdraw_for_thread(bot_id, quitados)
        return bot

    @router.delete("/v1/bots/{bot_id}")
    def archive_bot(bot_id: str) -> dict[str, Any]:
        """Borrar un bot lo archiva: su charla y su memoria no se pierden."""
        try:
            bot = store.set_archived(bot_id, True)
        except BotNotFound as exc:
            raise _http_error(exc) from exc
        # Un bot archivado no manda: lo que tenía esperando decisión se retira.
        if proposals is not None:
            proposals.withdraw_for_thread(bot_id)
        if mcp_proposals is not None:
            mcp_proposals.withdraw_for_thread(bot_id)
        return bot

    @router.delete("/v1/bots/{bot_id}/forever")
    def delete_bot(bot_id: str, request: Request, computer: bool = False) -> dict[str, Any]:
        """Borra un bot para siempre: su charla, sus programadas y lo que tenía
        esperando decisión. No tiene vuelta atrás; archivar es `DELETE /v1/bots/{bot_id}`.

        Con `computer=true` se lleva también su computadora, con sus archivos (el teléfono, 23/12)."""
        if store.get_bot(bot_id) is None:
            raise _http_error(BotNotFound(bot_id))
        if runner.is_busy(bot_id):
            raise HTTPException(status_code=409, detail="El bot está contestando: esperá a que termine.")
        # La computadora tiene un contenedor y un disco: sólo se borran si la persona lo aceptó.
        if not computer and computer_for is not None and computer_for(bot_id) is not None:
            raise HTTPException(status_code=409, detail="El bot tiene computadora: borrala primero desde su ficha.")
        if computer and not (_local_browser_or_tool(request) or phone_device(request)):
            raise HTTPException(status_code=403, detail="Esto sólo se hace desde Daimon o tu teléfono.")
        if delete_computer is not None:
            from ..bot_computers import ComputadoraError

            try:
                delete_computer(bot_id, computer)
            except ComputadoraError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from None
        if proposals is not None:
            proposals.withdraw_for_thread(bot_id)
        if mcp_proposals is not None:
            mcp_proposals.withdraw_for_thread(bot_id)
        schedules.remove_all(bot_id)
        store.delete_bot(bot_id)
        return {"deleted": bot_id}

    # --- propuestas de correo ------------------------------------------------

    def _retirar_pendientes(cuenta: str, bot_id: str) -> None:
        if proposals is not None and cuenta:
            proposals.withdraw_for_account(cuenta, thread_id=bot_id)

    def _propuesta_de_este_bot(thread_id: str, proposal_id: str) -> Any:
        """El gestor de la propuesta (correo o MCP), si es de este bot. KeyError si no lo es."""
        for gestor in (proposals, mcp_proposals):
            if gestor is None:
                continue
            try:
                dueño = gestor.bot_de(proposal_id)
            except KeyError:
                continue
            if dueño == thread_id:
                return gestor
        raise KeyError("approval not found")

    @router.get("/v1/bots/{thread_id}/proposals")
    def list_proposals(thread_id: str, mcp: bool = False) -> list[dict[str, Any]]:
        # El creador no lleva correo ni servicios: no tiene propuestas.
        if thread_id == CREATOR_THREAD:
            return []
        if store.get_bot(thread_id) is None:
            raise HTTPException(status_code=404, detail="no existe")
        lista = proposals.pending(thread_id) if proposals is not None else []
        if mcp and mcp_proposals is not None:
            lista = sorted(lista + mcp_proposals.pending(thread_id), key=lambda p: p.get("created_at") or "")
        return lista

    @router.post("/v1/bots/{thread_id}/proposals/{proposal_id}/approve")
    def approve_proposal(thread_id: str, proposal_id: str, body: ProposalApprove, request: Request) -> dict[str, Any]:
        # Sólo la ventana de Daimon tiene la clave: un agente o un proceso local no manda el correo.
        if not approval_header_ok(request.headers.get(APPROVAL_HEADER)):
            raise HTTPException(status_code=403, detail="Esto sólo se aprueba desde la ventana de Daimon.")
        try:
            return _propuesta_de_este_bot(thread_id, proposal_id).approve(proposal_id, body.payload_hash)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="no existe esa propuesta") from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post("/v1/bots/{thread_id}/proposals/{proposal_id}/discard")
    def discard_proposal(thread_id: str, proposal_id: str) -> dict[str, Any]:
        try:
            return _propuesta_de_este_bot(thread_id, proposal_id).discard(proposal_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="no existe esa propuesta") from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    # --- programadas (pieza 4) -----------------------------------------------

    @router.get("/v1/bots/{bot_id}/jobs")
    def list_jobs(bot_id: str) -> list[dict[str, Any]]:
        if store.get_bot(bot_id) is None:
            raise HTTPException(status_code=404, detail="no existe")
        return schedules.list(bot_id)

    @router.patch("/v1/bots/{bot_id}/jobs/{job_id}")
    def pause_job(bot_id: str, job_id: str, body: JobPause) -> dict[str, Any]:
        try:
            return schedules.set_paused(bot_id, job_id, body.paused, now=datetime.now(UTC))
        except BotNotFound as exc:
            raise _http_error(exc) from exc

    @router.delete("/v1/bots/{bot_id}/jobs/{job_id}", status_code=204)
    def remove_job(bot_id: str, job_id: str) -> None:
        try:
            schedules.remove(bot_id, job_id)
        except BotNotFound as exc:
            raise _http_error(exc) from exc

    @router.post("/v1/bots/{thread_id}/read")
    def mark_read(thread_id: str) -> dict[str, int]:
        """Abrir la charla la marca leída: lo nuevo deja de serlo en el teléfono y en el escritorio."""
        try:
            return {"last_read_seq": store.mark_read(thread_id)}
        except BotNotFound as exc:
            raise _http_error(exc) from exc

    @router.post("/v1/bots/{bot_id}/restore")
    def restore_bot(bot_id: str) -> dict[str, Any]:
        try:
            return store.set_archived(bot_id, False)
        except BotNotFound as exc:
            raise _http_error(exc) from exc

    # --- la charla ----------------------------------------------------------

    @router.get("/v1/bots/{thread_id}/messages")
    def list_messages(thread_id: str, limit: int = 50, before: int | None = None) -> dict[str, Any]:
        if not store.thread_exists(thread_id):
            raise HTTPException(status_code=404, detail="no existe")
        bounded = max(1, min(limit, 200))
        return {
            "messages": store.list_messages(thread_id, limit=bounded, before=before),
            "busy": runner.is_busy(thread_id),
        }

    def _start_turn(thread_id: str, text: str | None, *, retry: bool, image: str | None = None) -> StreamingResponse:
        try:
            # Lo que no puede empezar se rechaza acá, con su código HTTP, antes de
            # abrir la transmisión; de ahí en más las fallas viajan como evento.
            runner.reserve(thread_id, text=text, retry=retry, image=image)
        except (BotNotFound, BotArchived, ThreadBusy, InvalidTurn, NothingToRetry) as exc:
            raise _http_error(exc) from exc

        queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

        async def work() -> None:
            try:
                await runner.run(thread_id, text, queue.put, retry=retry, reserved=True, image=image)
            except Exception as exc:  # noqa: BLE001 - el que escucha tiene que enterarse
                logger.exception("turno de bot roto en %s", thread_id)
                await queue.put({"type": "error", "error": str(exc)[:500]})
            finally:
                await queue.put(None)

        task = asyncio.create_task(work())
        running.add(task)
        task.add_done_callback(running.discard)

        def finish(_task: asyncio.Task[None]) -> None:
            # `run` suelta el hilo y `work` cierra la cola en sus `finally`, pero una
            # tarea cancelada antes de dar su primer paso no entra a ninguno de los
            # dos: el hilo quedaría tomado (409 hasta reiniciar el host) y quien
            # escucha, esperando para siempre. Repetirlo acá no hace daño.
            runner.release(thread_id)
            queue.put_nowait(None)

        task.add_done_callback(finish)

        async def events() -> AsyncIterator[str]:
            while True:
                event = await queue.get()
                if event is None:
                    return
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"

        return StreamingResponse(
            events(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @router.post("/v1/bots/{thread_id}/messages")
    async def post_message(thread_id: str, body: MessageCreate) -> StreamingResponse:
        return _start_turn(thread_id, body.text, retry=False, image=body.image)

    @router.post("/v1/bots/{thread_id}/retry")
    async def retry_turn(thread_id: str) -> StreamingResponse:
        return _start_turn(thread_id, None, retry=True)

    return router
