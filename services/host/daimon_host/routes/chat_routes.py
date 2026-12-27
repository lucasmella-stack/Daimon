"""OpenAI-compatible chat endpoint: la ruta y el encuadre SSE del turno.

Este módulo es la superficie HTTP y nada más: `build_chat_router` monta
`/v1/chat/completions` y `_stream_events` traduce los eventos que cede el turno a
chunks SSE compatibles con OpenAI (fases, deltas, cierre con `usage` y, si lo que
quedó no es lo que se streameó, `replacement`).

El turno en sí vive en `chat_turn.py` y el trato con el motor local en
`chat_local_model.py`. `/v1/chat/remember` es el 👍 de una respuesta: guarda el
intercambio en misMEM.
"""

from __future__ import annotations

import time
import uuid
from collections.abc import Iterator
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from ..app_state import AppState
from ..backends import ChatMessage
from ..chat_support import (
    ChatDeltaEvent,
    ChatPhaseEvent,
    ChatTurnComplete,
    _sse_chat_chunks,
    _sse_delta_chunk,
    _sse_final_chunk,
    _sse_phase_chunk,
    remember_exchange,
)
from ..chat_wire import completion_body
from ..escalation import _last_user_text
from ..local_model import active_model_id
from ..schemas import ChatRememberRequest, OAIChatRequest

# Re-exportados a propósito: `test_chat_routes_vision.py` y `test_local_vision.py`
# importan estos tres nombres DESDE ESTE MÓDULO desde antes de partir el archivo, y
# `chat_routes` sigue siendo la puerta pública del endpoint de chat. Su
# implementación está en chat_local_model.py.
from .chat_local_model import (  # noqa: F401
    _LOCAL_CANNOT_SEE_NOTE,
    _should_try_local_caption,
    _text_only_for_local,
)
from .chat_turn import _chat_turn


def build_chat_router(state: AppState) -> APIRouter:
    """Wire `/v1/chat/completions` and `/v1/chat/remember` over the shared app state."""
    router = APIRouter()

    @router.post("/v1/chat/remember")
    def chat_remember(req: ChatRememberRequest) -> dict:
        """Guarda en misMEM un intercambio que la persona aprobó con 👍.

        Antes vivía en `/v1/sensei/correct` con `rating: "up"`; el modo Sensei
        se retiró el 27/9/2026 y esto era lo único de esa ruta que no dependía
        del corrector. Sin misMEM configurado es un no-op, como todo recuerdo.

        Returns:
            ``{"remembered": bool}``: si misMEM está configurado para recibirlo.
            Siempre ``False`` para una respuesta armada con datos privados (``private``): ésa no se guarda.
        """
        if req.private:
            # Lo que se contestó con datos privados no sale de la máquina, ni con un 👍.
            return {"remembered": False}
        messages = [ChatMessage(role=m.role, content=m.content) for m in req.messages]
        return {"remembered": remember_exchange(_last_user_text(messages), req.content)}

    @router.post("/v1/chat/completions")
    def chat_completions(req: OAIChatRequest) -> Any:
        def iter_turn() -> Iterator[ChatPhaseEvent | ChatDeltaEvent | ChatTurnComplete]:
            yield from _chat_turn(state, req)

        if req.stream:
            return StreamingResponse(_stream_events(req, iter_turn()), media_type="text/event-stream")

        complete = next(
            (e for e in iter_turn() if isinstance(e, ChatTurnComplete)),
            None,
        )
        if complete is None:
            raise HTTPException(status_code=500, detail="chat turn did not complete")
        return completion_body(complete.resolved, complete.daimon)

    return router


def _stream_events(
    req: OAIChatRequest, events: Iterator[ChatPhaseEvent | ChatDeltaEvent | ChatTurnComplete]
) -> Iterator[str]:
    """Frame the turn's events as an OpenAI-compatible SSE stream."""
    cid = f"chatcmpl-{uuid.uuid4().hex[:24]}"
    created = int(time.time())
    phase_model = req.model or req.cloud_model or req.local_model or active_model_id()
    streamed = 0
    streamed_text = ""

    for event in events:
        if isinstance(event, ChatPhaseEvent):
            yield _sse_phase_chunk(
                phase=event.phase,
                model=phase_model,
                daimon=event.daimon,
                cid=cid,
                created=created,
            )
            continue
        if isinstance(event, ChatDeltaEvent):
            yield from _sse_delta_chunk(
                text=event.text,
                model=phase_model,
                cid=cid,
                created=created,
                first=streamed == 0,
            )
            streamed += 1
            streamed_text += event.text
            continue
        if streamed:
            # El texto ya salió delta a delta: sólo el cierre con la extensión
            # completa (timings incluidos) y el usage. Si lo que quedó no es lo
            # que se streameó (la nube ganó, o el turno terminó admitiendo la
            # duda), va `replacement` con el texto definitivo y la UI lo aplica
            # en lugar del borrador.
            r = event.resolved
            final_text = r.content or ""
            replacement = final_text if final_text != streamed_text else None
            yield from _sse_final_chunk(
                model=r.model_id,
                daimon=event.daimon,
                cid=cid,
                created=created,
                usage={
                    "prompt_tokens": r.prompt_tokens,
                    "completion_tokens": r.completion_tokens,
                    "total_tokens": r.prompt_tokens + r.completion_tokens,
                },
                replacement=replacement,
            )
            continue
        yield from _sse_chat_chunks(
            content=event.resolved.content,
            model=event.resolved.model_id,
            daimon=event.daimon,
            cid=cid,
            created=created,
        )
