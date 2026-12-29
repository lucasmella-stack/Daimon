"""Todo lo que le habla al motor local durante un turno de chat.

Junta las decisiones que dependen del backend local y de nada más: qué mensajes
puede digerir (describir una imagen cuando el modelo no ve, o pasársela tal cual
cuando sí), cómo se genera —bloqueante o cediendo deltas— y qué se hace cuando
falla o se pasa de tiempo. `chat_turn.py` orquesta el turno; acá está el trato
con la máquina.

Los helpers siguen con guión bajo aunque ahora crucen de archivo: en este paquete
es la marca de "interno del host", y ya se importan así entre módulos (ver cómo
`chat_support._fetch_tool_knowledge` o `escalation._resolve_action` viajan hoy). Mantener
el nombre además deja intactos los imports de los tests y de `chat_routes.py`.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from typing import Any

import httpx

from ..app_state import AppState
from ..backends import (
    BackendResult,
    ChatMessage,
    first_image_url,
    has_image,
    message_text,
)
from ..chat_support import ChatDeltaEvent
from ..chat_window import ChatWindow, overflow
from ..policy import EscalationMode, EscalationPolicy
from ..schemas import OAIChatRequest
from ..vision_captioner import VisionCaptioner, VisionCaptionerError

logger = logging.getLogger(__name__)


# El backend local (llama-server) sirve Qwen2.5-Coder/Qwen3 puro texto — no tiene
# --mmproj cargado. Reenviarle un content multimodal tal cual arriesga un 400 o una
# respuesta rota contra un modelo sin visión. Se lo decimos derecho en vez de
# perder la imagen en silencio: el usuario entiende por qué "no la vio" y puede
# escalar a cloud si hace falta. Este es el fallback cuando NO hay captioner
# disponible (ver vision_captioner.py) o el captioner falló.
_LOCAL_CANNOT_SEE_NOTE = (
    "\n\n[El usuario adjuntó una imagen. Este modelo local no puede verla — "
    "decíselo y sugerí compartir pantalla con un modelo en la nube si hace falta.]"
)


def _should_try_local_caption(policy: EscalationPolicy, state: AppState) -> bool:
    """En modo nube con la nube configurada, la imagen la ve la nube: no tiene
    sentido gastar unos segundos de CPU en el captioner local para un borrador
    que no se va a usar -- cloud ve mejor que un VLM de 2B de cualquier forma."""
    goes_to_cloud = policy.mode is EscalationMode.CLOUD_ALWAYS and state.cloud_backend is not None
    return not goes_to_cloud


def _text_only_for_local(
    messages: list[ChatMessage],
    vision_captioner: VisionCaptioner | None,
    local_sees: bool = False,
) -> tuple[list[ChatMessage], bool]:
    """Prepara los mensajes para el backend local.

    Con `local_sees=True` los mensajes pasan TAL CUAL, imagen incluida: el
    modelo que sirve llama-server es multimodal (mmproj cargado) y la ve por sí
    mismo. Este camino existe porque el pipeline se escribió cuando el local era
    un 1.5B de texto puro; con Qwen3-VL sacarle la imagen y describírsela con un
    modelo más chico aparte era perder calidad y mentirle al usuario.

    Con `vision_captioner` disponible, una imagen adjunta se describe de
    verdad (un VLM chico local, CPU-only, corriendo aparte -- ver
    vision_captioner.py) en vez de solo avisar que no se puede ver. Si el
    captioner no está configurado o falla, cae al aviso honesto de siempre.
    La lista devuelta es una copia: el `messages` original (con la imagen)
    sigue intacto para la escalada a cloud que puede pasar más abajo.

    El segundo valor devuelto (`captioned`) le avisa a escalation._resolve_action
    que YA se describió la imagen de verdad, para que su backstop determinista
    (agregar "no puedo verla" cuando hay imagen y la respuesta vino de local) no
    contradiga una descripción real que sí funcionó.
    """
    if local_sees and any(has_image(m.content) for m in messages):
        # Nada que reescribir: el modelo recibe la imagen y la responde él.
        return list(messages), True

    out: list[ChatMessage] = []
    captioned = False
    for m in messages:
        text = message_text(m.content)
        if has_image(m.content):
            caption = None
            image_url = first_image_url(m.content)
            if vision_captioner is not None and image_url:
                try:
                    caption = vision_captioner.caption(image_url)
                except VisionCaptionerError:
                    logger.warning(
                        "vision captioner failed, falling back to honest note",
                        exc_info=True,
                    )
            if caption:
                captioned = True
                text = (
                    f"{text}\n\n[Descripción de la imagen adjunta (generada por un modelo de visión local): {caption}]"
                )
            else:
                text = f"{text}{_LOCAL_CANNOT_SEE_NOTE}"
        out.append(ChatMessage(role=m.role, content=text))
    return out, captioned


def _nobody_listens(exc: BaseException) -> bool:
    """True si el motor local no está encendido (conexión rechazada), no si está ocupado o falló."""
    seen: set[int] = set()
    cur: BaseException | None = exc
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        if isinstance(cur, ConnectionRefusedError | httpx.ConnectError) and not _is_timeout(cur):
            return True
        cur = cur.__cause__ or cur.__context__
    return False


def _is_timeout(exc: BaseException) -> bool:
    """True si la excepción (o su causa) es un timeout de red."""
    seen: set[int] = set()
    cur: BaseException | None = exc
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        if isinstance(cur, TimeoutError) or "timeout" in type(cur).__name__.lower():
            return True
        cur = cur.__cause__ or cur.__context__
    return False


def _worth_another_try(exc: BaseException, chat: ChatWindow, *, retried: bool) -> bool:
    """Si sirve volver a pedirle al motor.

    Si la charla no entraba en su ventana, ya va más corta (cada vez son menos mensajes, así que termina). Si
    falló por otra cosa, una sola vez. Un timeout no se reintenta: llama-server sigue generando el pedido
    abandonado y el segundo compite con él (medido: 120 s + 120 s para terminar en «no sé»).
    """
    seen = overflow(exc)
    if seen is not None:
        return chat.shrink(seen)
    return not retried and not _is_timeout(exc)


def _generate_local(
    state: AppState,
    req: OAIChatRequest,
    messages: list[ChatMessage],
    policy: EscalationPolicy,
) -> tuple[BackendResult, bool]:
    """Generate with the local backend, retrying once, then degrading to `unsure`.

    A GPU-constrained llama-server occasionally 400s a single request under load;
    a bare retry clears most of these (observed: an identical payload succeeds
    immediately after). Nothing downstream catches exceptions, so without this the
    turn 500s with no reply at all instead of degrading through the existing
    unsure path.

    Returns (result, captioned) -- see _text_only_for_local for what `captioned`
    means and why the caller needs it.
    """
    kwargs: dict[str, Any] = {}
    if req.max_tokens is not None:
        kwargs["max_tokens"] = req.max_tokens
    if req.temperature is not None:
        kwargs["temperature"] = req.temperature

    # Si el propio modelo del chat ve, no hace falta captioner ni aviso: se le
    # manda la imagen y listo. El captioner queda para backends ciegos.
    local_sees = bool(getattr(state.local, "supports_vision", False))
    captioner = None if local_sees else (state.vision_captioner if _should_try_local_caption(policy, state) else None)
    local_messages, captioned = _text_only_for_local(messages, captioner, local_sees)
    chat = ChatWindow(local_messages, req.local_model or state.local.model_id)

    # Honor the user's local model pick (e.g. daimon-r), not the backend default.
    generate_for_model = getattr(state.local, "generate_for_model", None)

    def call() -> BackendResult:
        if callable(generate_for_model) and req.local_model:
            return generate_for_model(chat.messages, req.local_model, **kwargs)
        return state.local.generate(chat.messages, **kwargs)

    retried = False
    while True:
        try:
            return call(), captioned
        except Exception as exc:
            if not _worth_another_try(exc, chat, retried=retried):
                if _is_timeout(exc):
                    logger.warning(
                        "local backend timed out after %ss; NOT retrying (raise "
                        "DAIMON_LLM_TIMEOUT_SECS if this is a slow CPU box)",
                        getattr(state.local, "timeout", "?"),
                    )
                else:
                    logger.exception("local backend generate failed, treating as unsure")
                return (
                    BackendResult(
                        content="",
                        unsure=True,
                        offline=_nobody_listens(exc),
                        too_long=overflow(exc) is not None,
                        model_id=req.local_model or state.local.name,
                    ),
                    captioned,
                )
            retried = retried or overflow(exc) is None
            logger.warning("local backend generate failed, trying again", exc_info=True)


def _can_stream_live(state: AppState, req: OAIChatRequest, policy: EscalationPolicy) -> bool:
    """Streaming real siempre que el motor local genere y el cliente lo pida.

    En local (el modo de todos los días) la respuesta local puede terminar
    reemplazada por la admisión de la duda. Se streamea igual: el usuario ve el borrador escribirse, y si otra cosa gana, el cierre
    trae `replacement` con el texto definitivo y la UI lo aplica. Es más
    honesto que mirar un spinner 40 segundos, y el reemplazo queda marcado.
    """
    if not req.stream:
        return False
    if not callable(getattr(state.local, "generate_stream", None)):
        return False
    return policy.mode is not EscalationMode.CLOUD_ALWAYS


def _generate_local_stream(
    state: AppState,
    req: OAIChatRequest,
    messages: list[ChatMessage],
    policy: EscalationPolicy,
) -> Iterator[ChatDeltaEvent]:
    """Como `_generate_local`, pero cediendo los deltas del motor a medida que
    llegan. Devuelve (result, captioned) como valor del generador.

    Un fallo ANTES del primer delta se reintenta una vez (400 transitorio bajo
    carga, como en el camino normal); un timeout o un fallo con texto ya
    emitido no se reintentan — no se puede des-mostrar — y el turno cierra con
    lo que hay marcado como `unsure`.
    """
    kwargs: dict[str, Any] = {}
    if req.max_tokens is not None:
        kwargs["max_tokens"] = req.max_tokens
    if req.temperature is not None:
        kwargs["temperature"] = req.temperature
    local_sees = bool(getattr(state.local, "supports_vision", False))
    captioner = None if local_sees else (state.vision_captioner if _should_try_local_caption(policy, state) else None)
    local_messages, captioned = _text_only_for_local(messages, captioner, local_sees)
    chat = ChatWindow(local_messages, req.local_model or state.local.model_id)

    def run() -> Iterator[str]:
        return state.local.generate_stream(chat.messages, req.local_model, **kwargs)

    emitted: list[str] = []
    retried = False
    while True:
        try:
            gen = run()
            while True:
                try:
                    delta = next(gen)
                except StopIteration as done:
                    return done.value, captioned
                emitted.append(delta)
                yield ChatDeltaEvent(delta)
        except Exception as exc:
            if emitted or not _worth_another_try(exc, chat, retried=retried):
                logger.warning("local stream failed (%s); closing with what arrived", exc)
                return (
                    BackendResult(
                        content="".join(emitted),
                        unsure=True,
                        offline=not emitted and _nobody_listens(exc),
                        too_long=not emitted and overflow(exc) is not None,
                        model_id=req.local_model or state.local.name,
                    ),
                    captioned,
                )
            retried = retried or overflow(exc) is None
            logger.warning("local stream failed before any delta, trying again", exc_info=True)
