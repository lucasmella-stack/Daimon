"""Que la charla entre en la ventana del modelo de la PC.

El historial viaja entero en cada mensaje. Cuando deja de entrar, llama-server rechaza el pedido con un 400 y
desde ahí Daimon contestaba «no lo sé con certeza» a todo. Se dejan los mensajes más nuevos que entren y se pide
de nuevo; si el último solo ya no entra, se dice.
"""

from __future__ import annotations

import logging
import re
from collections import OrderedDict
from typing import NamedTuple

import httpx

from . import reading_speed
from .agents.context_budget import estimate_tokens, overflow_window
from .backends import ChatMessage, message_text

logger = logging.getLogger(__name__)

TOO_LONG = (
    "Ese mensaje es demasiado largo para el modelo de tu PC. Mandalo en partes, o elegí uno de la nube en el "
    "desplegable de modelos."
)
#: Lo que queda libre para la respuesta y para lo que la cuenta no ve (las marcas de cada mensaje).
_FREE = 1 / 8
#: Lo que puede tardar en releer después de un corte.
_REREAD_SECONDS = 60
_N_PROMPT = re.compile(r'"n_prompt_tokens"\s*:\s*(\d+)')


class Overflow(NamedTuple):
    """Lo que dijo el motor al rechazar el pedido: su ventana y lo que ocupaba. Cero, si no lo dijo."""

    window: int
    prompt: int


class _Cut(NamedTuple):
    """Desde qué mensaje va una charla, cuánto entra en la ventana y cuánto relee el motor en `_REREAD_SECONDS`."""

    start: int
    window: float
    readable: float


#: Las charlas que ya no entran, mientras el host está prendido.
_outgrown: OrderedDict[int, _Cut] = OrderedDict()
_REMEMBERED = 64


def overflow(exc: BaseException) -> Overflow | None:
    """El rechazo por no entrar en la ventana, o None si falló por otra cosa."""
    cause: BaseException | None = exc
    while cause is not None and not isinstance(cause, httpx.HTTPStatusError):
        cause = cause.__cause__
    if cause is None:
        return None
    body = cause.response.text
    window = overflow_window(cause.response.status_code, body)
    if window is None:
        return None
    prompt = _N_PROMPT.search(body)
    return Overflow(window, int(prompt.group(1)) if prompt else 0)


class ChatWindow:
    """Los mensajes de un turno, sin los más viejos si la charla ya no entra en la ventana de `model`.

    Cambiar el comienzo obliga al motor a releer todo lo que sigue. Por eso no se corre en cada mensaje: se corta
    de una vez, hasta dejar lo que relee en un rato, y ahí queda hasta que la charla vuelve a llenar la ventana.

    El corte queda anotado. Si cada turno mandara la charla entera primero, el motor la cargaría en el lugar de la
    recortada y a veces releía todo: 103 s sin placa, medido con Gemma.
    """

    def __init__(self, messages: list[ChatMessage], model: str) -> None:
        self.messages = messages
        self._all = messages
        self._model = model
        self._costs = [estimate_tokens([{"content": message.content}]) for message in messages]
        self._head = self._start = next((i for i, message in enumerate(messages) if message.role != "system"), 0)
        said = [(message.role, message_text(message.content)) for message in messages if message.role != "system"]
        # La misma charla turno tras turno: su primer mensaje y su primera respuesta no cambian.
        self._chat = hash((model, *said[:2]))
        cut = _outgrown.get(self._chat)
        if cut and sum(self._costs) > cut.window:
            self._cut(cut)

    def shrink(self, seen: Overflow) -> bool:
        """Saca los más viejos después de un rechazo. False si el último mensaje solo ya no entra."""
        cost = sum(self._costs[: self._head]) + sum(self._costs[self._start :])
        # La cuenta es a ojo; el motor dijo cuántos tokens eran, y con eso vale para cualquier idioma.
        real = max(seen.prompt, seen.window, 1) / cost
        window = seen.window / real if seen.window else cost / 2
        return self._cut(_Cut(self._start, window, reading_speed.tps(self._model) * _REREAD_SECONDS / real))

    def _cut(self, cut: _Cut) -> bool:
        room = cut.window * (1 - _FREE) - sum(self._costs[: self._head])
        last = len(self._all) - 1
        if self._costs[last] > room:
            return False
        start = cut.start
        if start > last or self._all[start].role != "user" or sum(self._costs[start:]) > room:
            start, keep = last, min(room / 2, cut.readable) - self._costs[last]
            while start > self._head and self._costs[start - 1] <= keep:
                start -= 1
                keep -= self._costs[start]
            while self._all[start].role != "user" and start < last:
                start += 1
            logger.warning("la charla no entra en «%s»: van %d mensajes de %d", self._model, last + 1 - start, last + 1)
        _outgrown[self._chat] = cut._replace(start=start)
        while len(_outgrown) > _REMEMBERED:
            _outgrown.popitem(last=False)
        self._start = start
        self.messages = [*self._all[: self._head], *self._all[start:]]
        return True
