"""La Ayuda del teléfono.

La persona mantiene apretado algo en la app del teléfono y Daimon le explica para qué sirve, con el
mismo motor que la ayuda del escritorio (el turno del chat, `_chat_turn`). Por una ruta angosta y no
por `/v1/chat/completions` (que la puerta no deja pasar): acá sólo entran la consigna y la pregunta,
con tope de tamaño, sin elegir modelo, sin módulos de conocimiento y sin guardar nada.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ..chat_support import ChatTurnComplete
from ..schemas import OAIChatRequest


class PhoneHelpRequest(BaseModel):
    #: La consigna de la ayuda con el mapa de la app (`helpSystemPrompt` del core).
    system: str = Field(min_length=1, max_length=12_000)
    #: Qué señaló la persona, ya armado (`helpQuestion` del core).
    question: str = Field(min_length=1, max_length=1_500)


def build_phone_help_router(run_turn: Callable[[OAIChatRequest], Iterator[Any]]) -> APIRouter:
    router = APIRouter()

    @router.post("/v1/phone/help")
    def phone_help(body: PhoneHelpRequest) -> dict[str, str | None]:
        """La explicación, o `None` si el modelo no contestó."""
        # Lo mismo que pide el escritorio (`useOneShotPrompts.askHelp`): sin módulos, la pregunta es
        # sobre la app; con ellos tardaba 35 s en la nube y 72 s en local (medido el 30/9).
        req = OAIChatRequest(
            messages=[{"role": "system", "content": body.system}, {"role": "user", "content": body.question}],
            stream=False,
            temperature=0.3,
            max_tokens=1200,
            knowledge=False,
            remember=False,
        )
        complete = next((event for event in run_turn(req) if isinstance(event, ChatTurnComplete)), None)
        answer = complete.resolved.content.strip() if complete is not None else ""
        return {"answer": answer or None}

    return router
