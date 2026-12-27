"""Chat-turn support: memory, knowledge injection, and SSE framing.

Best-effort side channels around the chat flow (misMEM recall, host-rs
knowledge spores) plus the OpenAI-compatible SSE chunk builders. None of this may ever block or break a chat turn.
"""

from __future__ import annotations

import json
import logging
import time
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

from .api_key import outbound_headers
from .backends import Backend, SporeBackend
from .escalation import ResolvedReply
from .http_client import host_rs_url
from .kernel_modules import disabled_modules
from .mismem_client import MisMemClient
from .paths import _knowledge_spore_dir

logger = logging.getLogger(__name__)

# Persistent memory (misMEM). Disabled until DAIMON_MISMEM_URL/AUTH are set, so
# this is a no-op when memory isn't configured. Best-effort everywhere.
_MISMEM = MisMemClient()


@dataclass(frozen=True)
class ChatPhaseEvent:
    """A visible chat-turn phase emitted before long blocking work starts."""

    phase: str
    daimon: dict


@dataclass(frozen=True)
class ChatDeltaEvent:
    """Un pedazo de la respuesta local, tal como lo cedió el motor (stream real)."""

    text: str


@dataclass(frozen=True)
class ChatTurnComplete:
    """Final routed reply plus its Daimon metadata."""

    resolved: ResolvedReply
    daimon: dict


# Causas de fallo ya avisadas: se loguea una vez cada una, no una por turno.
_KNOWLEDGE_FAILURE: set[str] = set()


def _fetch_tool_knowledge(text: str) -> tuple[str | None, str | None]:
    """Ask host-rs for the knowledge spore matching `text`.

    Los módulos que la persona apagó o borró viajan en `exclude`: host-rs los saca antes de
    elegir, así el que sigue en puntaje toma el turno en vez de quedar sin ninguno.

    Returns ``(content, spore_name)`` to inject into the prompt, or ``(None,
    None)`` on any failure — the chat must never block or break on routing.
    """
    host_rs = host_rs_url()
    try:
        import urllib.request

        payload = json.dumps({"input": text, "exclude": sorted(disabled_modules())}).encode("utf-8")
        request = urllib.request.Request(
            f"{host_rs}/v1/spore/knowledge",
            data=payload,
            # Sin X-Daimon-Key host-rs devuelve 401 y el `except` de abajo lo come:
            # la inyección de conocimiento se apagaba sola, sin un solo log.
            headers=outbound_headers({"Content-Type": "application/json"}),
        )
        with urllib.request.urlopen(request, timeout=3) as resp:
            data = json.loads(resp.read())
        _KNOWLEDGE_FAILURE.clear()
        return data.get("content"), data.get("spore")
    except Exception as exc:  # noqa: BLE001 — el chat nunca se rompe por el ruteo
        # Tragarse esto sin decir nada apaga TODO el camino de módulos sin dejar
        # rastro: el chat sigue contestando, sólo que peor y sin conocimiento.
        # Ya pasó con un 401 por falta de X-Daimon-Key. Se loguea una vez por
        # causa (no por turno) para que se note sin inundar el log.
        key = f"{type(exc).__name__}:{exc}"
        if key not in _KNOWLEDGE_FAILURE:
            _KNOWLEDGE_FAILURE.add(key)
            logger.warning(
                "inyección de conocimiento APAGADA: host-rs en %s no respondió (%s). "
                "Revisá que host-rs esté arriba y que DAIMON_HOST_RS_URL apunte a su "
                "puerto real (DAIMON_HOST_PORT).",
                host_rs,
                exc,
            )
        return None, None


def _build_auto_router(local: Backend) -> Any:
    """Wire cre-allucination over a spore-swappable backend, or return None.

    Only a `SporeBackend` can load spores, so anything else (stub, llama-server,
    a test double) disables auto-routing and the chat answers as before.
    """
    if not isinstance(local, SporeBackend):
        return None
    from .creallucination import CreAllucinationClient, SporeRouter

    return SporeRouter(CreAllucinationClient(host_rs_url()), local, _knowledge_spore_dir())


def _sse_chat_chunks(
    *,
    content: str,
    model: str,
    daimon: dict,
    chunk_size: int = 24,
    cid: str | None = None,
    created: int | None = None,
) -> Iterator[str]:
    """Yield OpenAI-compatible SSE chunks for `content`.

    The first chunk carries the assistant role and the `daimon` extension (which
    spore was routed); the rest stream the text in pieces so the shell's TTS can
    start speaking before the whole reply lands.
    """
    cid = cid or f"chatcmpl-{uuid.uuid4().hex[:24]}"
    created = created or int(time.time())

    def frame(delta: dict, *, finish: str | None = None, extra: dict | None = None) -> str:
        obj: dict = {
            "id": cid,
            "object": "chat.completion.chunk",
            "created": created,
            "model": model,
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
        }
        if extra:
            obj.update(extra)
        return f"data: {json.dumps(obj)}\n\n"

    yield frame({"role": "assistant"}, extra={"daimon": daimon})
    for i in range(0, len(content), chunk_size):
        yield frame({"content": content[i : i + chunk_size]})
    yield frame({}, finish="stop")
    yield "data: [DONE]\n\n"


def _sse_frame(
    *, model: str, cid: str, created: int, delta: dict, finish: str | None = None, extra: dict | None = None
) -> str:
    obj: dict = {
        "id": cid,
        "object": "chat.completion.chunk",
        "created": created,
        "model": model,
        "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
    }
    if extra:
        obj.update(extra)
    return f"data: {json.dumps(obj)}\n\n"


def _sse_delta_chunk(*, text: str, model: str, cid: str, created: int, first: bool) -> Iterator[str]:
    """Un delta del stream real. El primero lleva además el rol del asistente."""
    if first:
        yield _sse_frame(model=model, cid=cid, created=created, delta={"role": "assistant"})
    yield _sse_frame(model=model, cid=cid, created=created, delta={"content": text})


def _sse_final_chunk(
    *, model: str, daimon: dict, usage: dict, cid: str, created: int, replacement: str | None = None
) -> Iterator[str]:
    """Cierre de un turno ya streameado: la extensión daimon completa (con
    `timings`), el `usage`, el finish y [DONE]. El texto NO se repite, salvo
    que el definitivo difiera de lo streameado: entonces va entero en
    `replacement` y el cliente lo pone en lugar del borrador."""
    extra: dict = {"daimon": daimon, "usage": usage}
    if replacement is not None:
        extra["replacement"] = replacement
    yield _sse_frame(model=model, cid=cid, created=created, delta={}, finish="stop", extra=extra)
    yield "data: [DONE]\n\n"


def _sse_phase_chunk(*, phase: str, model: str, daimon: dict, cid: str, created: int) -> str:
    """Emit an OpenAI-compatible empty delta carrying Daimon's phase metadata."""
    payload = dict(daimon)
    payload["phase"] = phase
    obj = {
        "id": cid,
        "object": "chat.completion.chunk",
        "created": created,
        "model": model,
        "choices": [{"index": 0, "delta": {}, "finish_reason": None}],
        "daimon": payload,
    }
    return f"data: {json.dumps(obj)}\n\n"


def remember_exchange(question: str, answer: str) -> bool:
    """El 👍 de una respuesta: guarda el intercambio en misMEM (en segundo plano).

    Lo usan el chat del escritorio (`/v1/chat/remember`) y las charlas del teléfono. Quien llama ya
    descartó lo privado. Devuelve si misMEM está configurado para recibirlo.
    """
    _MISMEM.remember_async(title=(question or answer)[:80], content=f"Usuario: {question}\nDaimon: {answer}")
    return _MISMEM.enabled
