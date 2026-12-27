"""Lo que el agente va pensando, dicho en castellano y mientras lo piensa.

El razonamiento llega letra por letra y casi siempre en inglés: Mellum piensa en inglés aunque se
le pida otra cosa (medido el 21/11: la consigna «razoná en castellano» no le cambia una palabra).
Mostrarlo crudo no le sirve a quien mira, así
que el modelo local de charla lo va diciendo en una oración, de a un pedido por vez, sobre
lo último que se pensó. Si ese modelo no contesta, se muestra el razonamiento tal cual: algo en
inglés es mejor que nada.
"""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import Awaitable, Callable

import httpx

from .endpoints import resolve_agent_endpoint

logger = logging.getLogger(__name__)

#: Dice en castellano lo que recibe; devuelve vacío si no pudo.
Say = Callable[[str], Awaitable[str]]

#: Con `0` no se traduce nada: se muestra el razonamiento como llega (los tests lo apagan).
VOICE_ENV = "DAIMON_THOUGHT_VOICE"

#: Cuánto razonamiento nuevo justifica volver a decirlo, y cuánto del final se le pasa al modelo.
MIN_NEW_CHARS = 160
TAIL_CHARS = 700
#: Lo mínimo entre un pedido y el siguiente. El modelo de charla corre en los mismos núcleos que el
#: de código: diciéndolo sin pausa, la primera vuelta de Mellum pasó de segundos a minutos (21/11).
MIN_GAP_S = 8.0
#: Dos pedidos seguidos sin respuesta y se deja de intentar en esta tarea.
MAX_FAILURES = 2
SAY_TIMEOUT_S = 20.0
SAY_MAX_TOKENS = 70

_SYSTEM = (
    "Lo que sigue es el razonamiento interno de un agente de código, a medio escribir. Decí en "
    "castellano rioplatense, en primera persona y en una sola oración corta, qué está pensando "
    "ahora (lo último). No agregues nada que no esté ahí. Los nombres de archivos, funciones y "
    "comandos quedan igual. Devolvé sólo eso, sin comillas."
)


class ThoughtVoice:
    """Recibe el razonamiento de una tarea y va mostrando qué piensa.

    `feed` recibe cada trozo mientras el modelo piensa y `turn` el pensamiento entero al cerrar la
    vuelta (lo único que hay cuando el modelo no transmite su razonamiento). Hay un solo pedido al
    traductor a la vez: mientras contesta se junta lo nuevo, y lo que se dice es siempre lo último.
    """

    def __init__(self, show: Callable[[str], None], say: Say | None, gap_s: float = MIN_GAP_S) -> None:
        self._show = show
        self._say = say
        self._gap_s = gap_s
        self._raw = ""
        self._said = 0  # cuánto del razonamiento de esta vuelta ya se mandó a decir
        self._closed = False  # la vuelta cerró: el próximo trozo es de otra
        self._failures = 0
        self._task: asyncio.Task[None] | None = None
        self._dirty = False

    def feed(self, piece: str) -> None:
        if self._closed:
            self._raw, self._said, self._closed = "", 0, False
        self._raw += piece
        if len(self._raw) - self._said >= MIN_NEW_CHARS:
            self._speak()

    def turn(self, thought: str) -> None:
        if thought.strip():
            self._raw = thought
            self._speak()
        self._closed = True

    def _speak(self) -> None:
        self._said = len(self._raw)
        if self._say is None or self._failures >= MAX_FAILURES:
            self._show(self._raw)
            return
        self._dirty = True
        if self._task is None or self._task.done():
            try:
                self._task = asyncio.get_running_loop().create_task(self._run())
            except RuntimeError:  # sin bucle andando no hay cómo pedirlo: va crudo
                self._dirty = False
                self._show(self._raw)

    async def _run(self) -> None:
        while self._dirty and self._say is not None and self._failures < MAX_FAILURES:
            self._dirty = False
            raw = self._raw
            try:
                said = (await asyncio.wait_for(self._say(raw[-TAIL_CHARS:]), SAY_TIMEOUT_S)).strip()
            except Exception:
                logger.info("no se pudo decir el pensamiento en castellano: se muestra como llegó", exc_info=True)
                said = ""
            self._failures = 0 if said else self._failures + 1
            self._show(said or raw)
            if self._gap_s > 0:
                await asyncio.sleep(self._gap_s)


def local_say() -> Say | None:
    """El traductor: el modelo local de charla. None si está apagado o no hay modelo local."""
    if os.environ.get(VOICE_ENV, "").strip() == "0":
        return None
    try:
        endpoint = resolve_agent_endpoint("local")
    except Exception:
        logger.info("sin modelo local para decir el pensamiento en castellano", exc_info=True)
        return None
    url = f"{endpoint.base_url.rstrip('/')}/chat/completions"
    headers = {"Content-Type": "application/json", **endpoint.auth_headers()}
    extra = dict(endpoint.extra_body or {})

    async def say(text: str) -> str:
        payload = {
            **extra,
            "model": endpoint.model,
            "messages": [{"role": "system", "content": _SYSTEM}, {"role": "user", "content": text}],
            "temperature": 0,
            endpoint.max_tokens_param: SAY_MAX_TOKENS,
        }
        async with httpx.AsyncClient(timeout=SAY_TIMEOUT_S) as client:
            response = await client.post(url, json=payload, headers=headers)
        response.raise_for_status()
        return str(response.json()["choices"][0]["message"].get("content") or "")

    return say
