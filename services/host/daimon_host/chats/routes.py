"""Rutas de las charlas guardadas en el host.

El turno es el mismo del chat del escritorio (`chat_turn._chat_turn`): módulos, enrutado
local/nube y privados. Acá sólo se le arma el historial guardado y se guarda lo que contesta.
Corre en una tarea aparte, como los turnos de bots: si el teléfono se corta a la mitad, la
respuesta se guarda igual y aparece al volver.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import threading
from collections.abc import AsyncIterator, Callable, Iterator
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field

from .. import listener
from ..bots.turn import PHOTO_MARK, InvalidTurn, check_image, with_image
from ..chat_support import ChatDeltaEvent, ChatPhaseEvent, ChatTurnComplete
from ..schemas import OAIChatRequest, OAIMessage
from .models import routing_for
from .store import ChatStore

logger = logging.getLogger(__name__)

TurnEvent = ChatPhaseEvent | ChatDeltaEvent | ChatTurnComplete
RunTurn = Callable[[OAIChatRequest], Iterator[TurnEvent]]
#: Una respuesta en voz alta (WAV).
Speak = Callable[[str], bytes]
#: El 👍 de una respuesta: guarda (pregunta, respuesta) en la memoria; dice si quedó guardado.
Remember = Callable[[str, str], bool]

# Lo mismo que manda el escritorio (`chatRequestBody`): el turno no se sale de lo de siempre.
_TEMPERATURE = 0.4
_MAX_TOKENS = 2048
# Lo que viaja de la charla guardada: los últimos mensajes. Una charla del teléfono vive para
# siempre en el host; sin tope, al pasar la ventana del modelo fallaría cada turno de ahí en más.
HISTORY_MESSAGES = 40


class ChatMessageCreate(BaseModel):
    text: str = Field(default="", max_length=8000)
    #: Una foto como data URL (png, jpeg o webp, hasta 8 MB), como en los bots. La ve el modelo
    #: en este turno y no se guarda: en la charla queda «📷 foto».
    image: str | None = Field(default=None, max_length=12_000_000)
    #: Con qué modelo contesta (`local` o `cloud:<modelo>`, de `GET /v1/chats/models`) y su esfuerzo.
    #: Sin modelo, lo que diga la política del host.
    model: str | None = Field(default=None, max_length=200)
    effort: str | None = Field(default=None, max_length=20)
    # El system lo arma quien pregunta (la identidad de Daimon vive en sus ajustes).
    system: str | None = Field(default=None, max_length=8000)
    #: Lo que tiene candado en la ficha: sólo entra si el turno se queda en la máquina (`chat_pipeline`).
    private_context: str | None = Field(default=None, max_length=2000)


class ChatRetry(BaseModel):
    """Volver a contestar el último pedido: con qué system y modelo, como un mensaje nuevo."""

    system: str | None = Field(default=None, max_length=8000)
    private_context: str | None = Field(default=None, max_length=2000)
    model: str | None = Field(default=None, max_length=200)
    effort: str | None = Field(default=None, max_length=20)


def _with_private(routing: dict[str, Any], private_context: str | None) -> dict[str, Any]:
    """El pedido lleva la ficha con candado; el host decide si entra (sólo en un turno local)."""
    return {**routing, "private_context": private_context} if private_context and private_context.strip() else routing


def _sse(event: dict[str, Any]) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n"


def _request(
    store: ChatStore,
    chat_id: str,
    system: str | None,
    photo: tuple[str, str] | None = None,
    routing: dict[str, Any] | None = None,
) -> OAIChatRequest:
    """El pedido del turno: el system y lo que quedó bien dicho de la charla, con su marca de privado.

    `photo` es (lo que se escribió, la foto) del mensaje que se está mandando: el último del usuario
    se reemplaza por el texto con la imagen, que el historial guardado no tiene.
    """
    history = [m for m in store.messages(chat_id) if m["status"] == "ok"][-HISTORY_MESSAGES:]
    # El recorte no puede dejarla empezando por una respuesta: hay proveedores que piden un pedido
    # primero después del system, y el turno fallaría siempre una vez pasado el tope.
    while history and history[0]["role"] != "user":
        history.pop(0)
    messages = [OAIMessage(role="system", content=system)] if system and system.strip() else []
    messages += [OAIMessage(role=m["role"], content=m["content"], private=m["private"]) for m in history]
    if photo is not None and messages and messages[-1].role == "user":
        said, image = photo
        messages[-1] = OAIMessage(role="user", content=with_image(said, image))
    return OAIChatRequest(
        messages=messages, stream=True, temperature=_TEMPERATURE, max_tokens=_MAX_TOKENS, **(routing or {})
    )


def build_chats_router(
    store: ChatStore,
    *,
    run_turn: RunTurn,
    catalog: Callable[[], dict[str, Any]] | None = None,
    speak: Speak | None = None,
    remember: Remember | None = None,
    routing: Callable[[str | None, str | None], dict[str, Any]] = routing_for,
) -> APIRouter:
    router = APIRouter()
    # Las charlas que están contestando, cada una con su aviso de «detené»: el turno corta ahí y guarda lo
    # que alcanzó a escribir (el detener del chat, en toda la app).
    busy: dict[str, listener.Notice] = {}
    busy_lock = threading.Lock()
    running: set[asyncio.Task[None]] = set()

    def _require(chat_id: str) -> dict[str, Any]:
        chat = store.get_chat(chat_id)
        if chat is None:
            raise HTTPException(status_code=404, detail="Esa charla no existe.")
        return chat

    @router.get("/v1/chats")
    def list_chats() -> dict[str, Any]:
        return {"chats": store.list_chats()}

    # Antes que `/v1/chats/{chat_id}`: si no, «models» se leería como el id de una charla.
    @router.get("/v1/chats/models")
    def list_models() -> dict[str, Any]:
        """Lo que ofrece el selector de modelo de la charla: el local y los de la nube del chat."""
        if catalog is None:
            raise HTTPException(status_code=404, detail="Este host no ofrece elegir modelo.")
        return catalog()

    @router.post("/v1/chats")
    def create_chat() -> dict[str, Any]:
        return store.create_chat()

    @router.get("/v1/chats/{chat_id}")
    def get_chat(chat_id: str) -> dict[str, Any]:
        chat = _require(chat_id)
        return {"chat": chat, "messages": store.messages(chat_id), "busy": chat_id in busy}

    @router.get("/v1/chats/{chat_id}/messages/{message_id}/speech")
    def message_speech(chat_id: str, message_id: str) -> Response:
        """Una respuesta en voz alta (WAV), para la charla por voz del teléfono. Se pide por id: lo
        dicho no viaja en la dirección. Siempre la voz local: la charla puede tener cosas privadas."""
        if speak is None:
            raise HTTPException(status_code=404, detail="Este host no habla.")
        _require(chat_id)
        message = next((m for m in store.messages(chat_id) if m["id"] == message_id), None)
        if message is None or message["role"] != "assistant" or message["status"] != "ok":
            raise HTTPException(status_code=404, detail="Esa respuesta no existe.")
        try:
            audio = speak(message["content"])
        except Exception as exc:  # noqa: BLE001 - el motor de voz falla de muchas formas; se dice cuál
            logger.warning("voz de charla fallida en %s: %s", chat_id, exc)
            raise HTTPException(status_code=502, detail=f"No se pudo decir en voz alta: {exc}") from exc
        return Response(audio, media_type="audio/wav", headers={"Cache-Control": "no-store"})

    @router.delete("/v1/chats/{chat_id}")
    def delete_chat(chat_id: str) -> dict[str, Any]:
        # Bajo el mismo candado que arranca un turno: no se borra una charla que justo empieza a contestar.
        with busy_lock:
            if chat_id in busy:
                raise HTTPException(status_code=409, detail="Está contestando: esperá a que termine.")
            if not store.delete_chat(chat_id):
                raise HTTPException(status_code=404, detail="Esa charla no existe.")
        return {"deleted": True}

    def _run(
        chat_id: str,
        system: str | None,
        photo: tuple[str, str] | None,
        routing: dict[str, Any],
        emit: Callable[[dict[str, Any]], None],
    ) -> None:
        """El turno entero, en un hilo: lo que cede el motor sale como evento y la respuesta se guarda."""
        stop_asked = busy[chat_id]
        # Un modelo que piensa no cede nada: quien lo lee mira el aviso en cada línea.
        listener.gone.set(stop_asked)
        try:
            complete: ChatTurnComplete | None = None
            written: list[str] = []
            private = False
            with contextlib.suppress(listener.NobodyListens):
                for event in run_turn(_request(store, chat_id, system, photo, routing)):
                    if stop_asked.is_set():
                        break
                    if isinstance(event, ChatPhaseEvent):
                        # Se sabe antes de la primera palabra: si la detienen, lo escrito también es privado.
                        private = private or bool(event.daimon.get("used_private"))
                    elif isinstance(event, ChatDeltaEvent):
                        written.append(event.text)
                        emit({"type": "delta", "text": event.text})
                    elif isinstance(event, ChatTurnComplete):
                        complete = event
            if stop_asked.is_set():
                # Detenida: queda lo que alcanzó a escribir, como en el escritorio. Sin nada escrito,
                # una respuesta vacía no sirve: queda la nota de que se detuvo.
                partial = "".join(written).strip()
                reply = store.add_message(
                    chat_id, "assistant", partial or "Se detuvo antes de contestar.", private=private
                )
                emit({"type": "done", "message": reply, "stopped": True})
                return
            if complete is None or not (complete.resolved.content or "").strip():
                raise RuntimeError("El modelo no devolvió respuesta.")
            reply = store.add_message(
                chat_id,
                "assistant",
                complete.resolved.content,
                private=bool(complete.daimon.get("used_private")),
            )
            emit({"type": "done", "message": reply})
        except Exception as exc:  # noqa: BLE001 - la falla queda escrita en la charla, no se pierde
            logger.warning("turno de charla fallido en %s: %s", chat_id, exc)
            failed = store.add_message(chat_id, "assistant", "", status="failed", error=str(exc)[:500])
            emit({"type": "error", "message": failed})

    def _reserve(chat_id: str, text: str) -> dict[str, Any]:
        """Toma la charla y guarda el pedido. Si guardar falla, la suelta: si no, quedaba en 409 para siempre."""
        with busy_lock:
            # Bajo el candado: una charla que se borró entre el pedido y acá no recibe el turno.
            _require(chat_id)
            if chat_id in busy:
                raise HTTPException(status_code=409, detail="Todavía está contestando el mensaje anterior.")
            busy[chat_id] = listener.Notice()
        try:
            return store.add_message(chat_id, "user", text)
        except BaseException:
            with busy_lock:
                busy.pop(chat_id, None)
            raise

    @router.post("/v1/chats/{chat_id}/messages")
    async def post_message(chat_id: str, body: ChatMessageCreate) -> StreamingResponse:
        text = body.text.strip()
        if not text and body.image is None:
            raise HTTPException(status_code=422, detail="El mensaje está vacío.")
        try:
            chosen = _with_private(routing(body.model, body.effort), body.private_context)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        photo: tuple[str, str] | None = None
        if body.image is not None:
            try:
                check_image(body.image)
            except InvalidTurn as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
            photo = (text, body.image)
            text = f"{text}\n{PHOTO_MARK}".strip()
        # Sin `await` entre tomar la charla y arrancar el turno: si se cancelara en el medio (el
        # teléfono se corta), nadie la soltaría y quedaba en 409 para siempre. Como los bots.
        user = _reserve(chat_id, text)
        return _stream(chat_id, body.system, photo, chosen, {"type": "user", "message": user})

    def _reserve_retry(chat_id: str) -> dict[str, Any]:
        """Toma la charla y borra lo que contestó después del último pedido; devuelve ese pedido."""
        with busy_lock:
            _require(chat_id)
            if chat_id in busy:
                raise HTTPException(status_code=409, detail="Todavía está contestando el mensaje anterior.")
            asked = next((m for m in reversed(store.messages(chat_id)) if m["role"] == "user"), None)
            if asked is None:
                raise HTTPException(status_code=409, detail="No hay un pedido para volver a contestar.")
            busy[chat_id] = listener.Notice()
        try:
            store.drop_after(chat_id, asked["seq"])
        except BaseException:
            with busy_lock:
                busy.pop(chat_id, None)
            raise
        return asked

    @router.post("/v1/chats/{chat_id}/stop")
    def stop(chat_id: str) -> dict[str, bool]:
        """Detiene la respuesta en curso y guarda lo escrito hasta ahí."""
        with busy_lock:
            _require(chat_id)
            if chat_id not in busy:
                return {"stopping": False}
            busy[chat_id].set()
        return {"stopping": True}

    @router.post("/v1/chats/{chat_id}/retry")
    async def retry(chat_id: str, body: ChatRetry) -> StreamingResponse:
        """Vuelve a contestar el último pedido: la respuesta (o la falla) de antes se borra.

        Una foto no vuelve a viajar: no se guardó, el pedido queda con la marca «📷 foto».
        """
        try:
            chosen = _with_private(routing(body.model, body.effort), body.private_context)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        asked = _reserve_retry(chat_id)
        # El primer evento dice desde qué pedido se rehace: lo que estaba después se va de la pantalla.
        return _stream(chat_id, body.system, None, chosen, {"type": "retry", "message": asked})

    @router.post("/v1/chats/{chat_id}/messages/{message_id}/remember")
    def remember_answer(chat_id: str, message_id: str) -> dict[str, Any]:
        """El 👍 de una respuesta: el intercambio se guarda en la memoria, como en el escritorio.

        Lo que se contestó con datos privados no sale de la máquina, ni con un 👍.
        """
        if remember is None:
            raise HTTPException(status_code=404, detail="Este host no guarda recuerdos.")
        _require(chat_id)
        messages = store.messages(chat_id)
        index = next((i for i, m in enumerate(messages) if m["id"] == message_id), None)
        answer = messages[index] if index is not None else None
        if answer is None or answer["role"] != "assistant" or answer["status"] != "ok":
            raise HTTPException(status_code=404, detail="Esa respuesta no existe.")
        if answer["private"]:
            return {"remembered": False}
        question = next((m["content"] for m in reversed(messages[:index]) if m["role"] == "user"), "")
        return {"remembered": remember(question, answer["content"])}

    def _stream(
        chat_id: str,
        system: str | None,
        photo: tuple[str, str] | None,
        routing: dict[str, Any],
        first: dict[str, Any],
    ) -> StreamingResponse:
        """El turno en un hilo aparte de la conexión, transmitido por SSE. La charla ya está tomada."""
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

        def emit(event: dict[str, Any]) -> None:
            loop.call_soon_threadsafe(queue.put_nowait, event)

        async def work() -> None:
            try:
                await asyncio.to_thread(_run, chat_id, system, photo, routing, emit)
            finally:
                with busy_lock:
                    busy.pop(chat_id, None)
                queue.put_nowait(None)

        task = asyncio.create_task(work())
        running.add(task)
        task.add_done_callback(running.discard)

        async def events() -> AsyncIterator[str]:
            yield _sse(first)
            while True:
                event = await queue.get()
                if event is None:
                    return
                yield _sse(event)

        return StreamingResponse(
            events(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    return router
