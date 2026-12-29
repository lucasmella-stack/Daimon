"""Un turno de chat completo, como secuencia de eventos.

`_chat_turn` es la orquestación y nada más: arma el prompt, genera con el motor
local (bloqueante o en streaming), pasa por el quality gate, escala a la nube si
hace falta y cierra con la respuesta resuelta y su extensión `daimon`.

Está escrito como generador para que el camino de streaming pueda mostrar cada
fase ANTES de que arranque el trabajo lento (generación local, escalada a la
nube); el camino no-streaming simplemente lo drena hasta el `ChatTurnComplete`.

El trato con el motor local vive en `chat_local_model.py`, el armado del prompt
en `chat_pipeline.py` y la decisión de escalar en `escalation.py`. Acá está el
orden en que pasan las cosas.

Con `project_id`, el turno entero lo hace `chat_rag_turn.py` y nada de lo de
abajo corre.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from dataclasses import replace
from typing import Any

from ..app_state import AppState
from ..backends import Backend, BackendResult, ChatMessage, OpenAICompatBackend, has_image, message_text
from ..backends.subscription_cli import SubscriptionCliBackend, parse_program_ref
from ..chat_pipeline import build_prompt_context, remember_turn
from ..chat_support import (
    ChatDeltaEvent,
    ChatPhaseEvent,
    ChatTurnComplete,
)
from ..chat_wire import daimon_extension, phase_payload
from ..escalation import (
    ResolvedReply,
    _cloud_model_override,
    _last_user_text,
    _policy_for_request,
    _resolve_action,
    _stream_cloud,
)
from ..policy import EscalationAction, EscalationMode, decide
from ..provider_connections import free_relay
from ..said_first import WithoutRepeat, with_said_first
from ..schemas import OAIChatRequest
from ..senses import vision_route
from ..tools.calculator import answer_text
from .chat_local_model import _can_stream_live, _generate_local, _generate_local_stream
from .chat_rag_turn import _rag_turn


def _stays_local(cloud_backend: object | None, mode: EscalationMode) -> bool:
    """El prompt de este turno no puede terminar en un modelo de nube.

    En "preguntar" contesta primero el local, pero el mismo prompt es el que escala:
    cuenta como turno que puede salir.
    """
    return cloud_backend is None or mode is EscalationMode.LOCAL_ONLY


def _selected_cloud_model(state: AppState, req: OAIChatRequest) -> str | None:
    """The cloud model this turn would escalate to, honoring a per-request override."""
    cloud_cfg = state.config().cloud
    requested = req.cloud_model or req.model
    provider = cloud_cfg.provider if cloud_cfg else getattr(state.cloud_backend, "provider_id", None)
    override = _cloud_model_override(requested, provider, state.cloud_backend)
    if override:
        return override
    return state.cloud_backend.model_id if state.cloud_backend else None


logger = logging.getLogger(__name__)


def _vision_backend(state: AppState, messages: list[ChatMessage]) -> Backend | None:
    """El modelo de nube que tiene que ver este turno, si la persona lo eligió en Modelos.

    Sólo cuando el mensaje que se está mandando trae una imagen y la vista apunta
    a una conexión: una captura vieja del historial no desvía un turno de texto.
    Si la conexión ya no existe o no tiene credencial, devuelve None y el turno
    sigue por el camino de siempre (el modo que la persona tenga elegido); la
    vista nunca manda la imagen a otro proveedor por descarte.
    """
    last_user = next((m for m in reversed(messages) if m.role == "user"), None)
    if last_user is None or not has_image(last_user.content):
        return None
    route = vision_route()
    store = state.provider_connections
    if not route.is_cloud or store is None:
        return None
    connection = store.get(route.target)
    api_key = store.api_key(route.target) if connection else None
    if connection is None or not api_key:
        logger.warning("la vista apunta a una conexión que no está disponible: %s", route.target)
        return None
    return OpenAICompatBackend(
        connection.base_url,
        route.model or connection.default_model,
        api_key=api_key,
        max_tokens_param=connection.max_tokens_param,
        extra_body=connection.extra_body,
        provider_id=connection.provider,
    )


def _program_backend(req: OAIChatRequest) -> Backend | None:
    """Claude Code o Gemini con la suscripción de la persona, si los eligió en el desplegable (20/12)."""
    chosen = parse_program_ref(req.cloud_model or req.model)
    return SubscriptionCliBackend(*chosen) if chosen else None


def _free_backend(state: AppState, req: OAIChatRequest) -> Backend | None:
    """El modelo gratis que la persona eligió, si lo sirve otra conexión y no la nube del chat.

    Los gratis se ofrecen siempre en el selector, sea cual sea el proveedor activo
    (8/12/2026): pedir uno no obliga a cambiar la nube del chat. Sólo vale para un
    modelo que esa conexión publicó a precio cero; uno pago de otra conexión no
    desvía el turno.
    """
    requested = req.cloud_model or req.model
    store = state.provider_connections
    if not requested or store is None:
        return None
    chat_cloud = state.cloud_backend
    if _cloud_model_override(requested, getattr(chat_cloud, "provider_id", None), chat_cloud):
        return None
    connection = store.free_owner(requested)
    # Un tildado de otra API también contesta por su conexión (16/12); el relevo es sólo de gratis.
    relay = free_relay(connection, requested) if connection is not None else None
    connection = connection or store.chosen_owner(requested)
    api_key = store.api_key(connection.id) if connection else None
    if connection is None or not api_key:
        return None
    return OpenAICompatBackend(
        connection.base_url,
        requested,
        api_key=api_key,
        max_tokens_param=connection.max_tokens_param,
        extra_body={**(connection.extra_body or {}), **(relay or {})} or None,
        provider_id=connection.provider,
    )


_IMAGE_STAYED_HOME = "[Acá había una imagen o un archivo. Lo vio el modelo local y no se envía.]"


def _carries_media(content: Any) -> bool:
    """¿El contenido trae algo que no es texto (una imagen, un audio, un archivo)?

    No se pregunta "¿es `image_url`?": cada API le pone su nombre a la parte
    (`input_image`, `image`, `file`...), y lo que no se reconocía viajaba intacto
    a la nube del chat. Lo único que se sabe seguro es qué es texto.
    """
    if isinstance(content, str):
        return False
    return any(not (isinstance(part, dict) and part.get("type") == "text") for part in content)


def _is_image_turn(messages: list[ChatMessage]) -> bool:
    """¿El mensaje que se está mandando trae una imagen (o cualquier cosa que no sea texto)?"""
    last_user = next((m for m in reversed(messages) if m.role == "user"), None)
    return last_user is not None and _carries_media(last_user.content)


def _without_images(messages: list[ChatMessage]) -> list[ChatMessage]:
    """Los mismos mensajes sólo con su texto, para un modelo que no tiene que recibir nada más.

    El texto queda, con una marca donde estaba la imagen: quien lee no pierde el
    hilo de la charla ni cree que nunca hubo nada.
    """
    return [
        ChatMessage(role=m.role, content=f"{message_text(m.content)}\n{_IMAGE_STAYED_HOME}".strip())
        if _carries_media(m.content)
        else m
        for m in messages
    ]


_PRIVATE_STAYED_HOME = "[Esta respuesta usó datos privados y no sale de esta máquina.]"


def _without_private(messages: list[ChatMessage], private: list[bool]) -> list[ChatMessage]:
    """Los mismos mensajes, con una marca donde había una respuesta armada con datos privados.

    Como `_without_images`: quien lee no pierde el hilo ni cree que nunca hubo nada.
    """
    return [
        ChatMessage(role=message.role, content=_PRIVATE_STAYED_HOME) if is_private else message
        for message, is_private in zip(messages, private, strict=True)
    ]


def _solved_by_a_tool(tool_calls: list[dict] | None) -> str | None:
    """La respuesta ya escrita, si en este turno una herramienta la resolvió entera; si no, None.

    La calculadora, cuando resolvió la cuenta completa. Y el reloj, cuando el mensaje sólo afirma un
    día de la semana y le erra («Hoy es lunes, ¿no?»): el modelo local le da la razón a quien
    pregunta aunque tenga el dato adelante (medido el 29/11/2026).
    """
    for call in tool_calls or []:
        result = call.get("result")
        if not (call.get("ok") and isinstance(result, dict)):
            continue
        if call.get("tool") == "calcular":
            # Una cuenta leída a medias es un dato para el modelo, no la respuesta.
            return None if result.get("parcial") else answer_text(result)
        if call.get("tool") == "elegir_modelos" and isinstance(result.get("said"), str):
            # Elegir modelos: la frase de la herramienta, tal cual. Daimon-O, al reescribirla, contestó
            # «ya están agregados» a un pedido de sacarlos (probado en la app el 16/12).
            return result["said"].strip() or None
        written = result.get("respuesta")
        if call.get("tool") == "reloj" and isinstance(written, str) and written.strip():
            return written.strip()
    return None


def _said_first_by_a_tool(tool_calls: list[dict] | None) -> str | None:
    """Lo que el host le dice a la persona antes de que conteste el modelo; si no hay nada, None.

    Hoy es el aviso del reloj: el mensaje da por cierto un día equivocado y además pide otra cosa
    («Como hoy es lunes, arranco la dieta. ¿Qué desayuno?»). El resto lo contesta el modelo, pero
    la corrección no puede depender de él: le da la razón a quien escribe (ver `_solved_by_a_tool`).
    """
    for call in tool_calls or []:
        result = call.get("result")
        if not (call.get("ok") and isinstance(result, dict) and call.get("tool") == "reloj"):
            continue
        said = result.get("aviso")
        if isinstance(said, str) and said.strip():
            return said.strip()
    return None


def _without_repeat(said: str, stream: Iterator[ChatDeltaEvent]) -> Iterator[ChatDeltaEvent]:
    """El mismo stream del modelo, sin el aviso que el host ya escribió si el modelo lo repite."""
    skip = WithoutRepeat(said)
    while True:
        try:
            event = next(stream)
        except StopIteration as done:
            return done.value
        if text := skip.feed(event.text):
            yield ChatDeltaEvent(text)


def _chat_turn(state: AppState, req: OAIChatRequest) -> Iterator[ChatPhaseEvent | ChatDeltaEvent | ChatTurnComplete]:
    """One chat turn as a sequence of phase events ending in the resolved reply."""
    if req.project_id:
        yield from _rag_turn(state, req)
        return

    original = [ChatMessage(role=m.role, content=m.content) for m in req.messages]
    # La vista en nube manda sobre el modo del turno: con una imagen, contesta el
    # modelo que la persona eligió para ver (y el local queda de respaldo).
    vision = _vision_backend(state, original)
    # Con la vista en local, la imagen la ve el modelo local y NO sale de la máquina,
    # diga lo que diga el modo del chat. Antes un chat en "siempre nube" mandaba el
    # mensaje entero, imagen incluida, a la nube del chat (visto el 6/10/2026 contra el
    # host real: contestó deepseek-v4-pro, que además no la veía).
    seen_locally = vision is None and _is_image_turn(original)
    # Un gratis de otra conexión contesta él; con una imagen manda la vista, no el gratis.
    program = None if vision or seen_locally else _program_backend(req)
    free = program or (None if vision or seen_locally else _free_backend(state, req))
    cloud_backend = None if seen_locally else (vision or free or state.cloud_backend)
    # Elegir el programa es elegir quién contesta: no compite con el local.
    if vision or program:
        routing_mode: str | None = "cloud"
    elif seen_locally:
        routing_mode = "local"
    else:
        routing_mode = req.routing_mode
    policy = _policy_for_request(state.config().policy, routing_mode, cloud_connected=cloud_backend is not None)
    own_model = vision or free
    cloud_model = own_model.model_id if own_model else _selected_cloud_model(state, req)

    def phase(name: str, **extra: Any) -> dict:
        return phase_payload(state, req, policy, cloud_model, name, **extra)

    yield ChatPhaseEvent("routing", phase("routing"))

    stays_local = _stays_local(cloud_backend, policy.mode)
    # La marca significa «respuesta»: en una pregunta o en el system se ignora.
    private_replies = [m.private and m.role == "assistant" for m in req.messages]
    if not stays_local:
        # Lo que Daimon contestó con datos privados no vuelve a salir por el historial.
        original = _without_private(original, private_replies)
    context = build_prompt_context(
        state,
        original,
        knowledge=req.knowledge,
        stays_local=stays_local,
        private_context=req.private_context,
        # Un turno local lee esas respuestas enteras: lo que conteste también es privado.
        private_history=stays_local and any(private_replies),
    )
    messages = context.messages

    # En Nube la respuesta es de la nube: antes el local generaba una respuesta
    # ENTERA (sin mostrarla) y después se tiraba; en la GPU eso eran segundos o
    # minutos antes de siquiera preguntarle a DeepSeek. Ahora el local sólo
    # genera si la nube falla, como respaldo.
    # Lo que una herramienta ya resolvió entero no pasa por ningún modelo, tampoco en «siempre
    # nube»: es exacto, es instantáneo y no hay nada que la nube pueda mejorar. Antes, en ese modo,
    # la cuenta hecha viajaba como dato y el número lo volvía a escribir el modelo.
    solved = _solved_by_a_tool(context.tool_calls)
    said_first = None if solved is not None else _said_first_by_a_tool(context.tool_calls)
    cloud_first = solved is None and policy.mode is EscalationMode.CLOUD_ALWAYS and cloud_backend is not None
    local_fallback = None
    fallback_used: list[BackendResult] = []
    if cloud_first:
        result = BackendResult(content="", model_id=getattr(state.local, "model_id", "local"))
        captioned = False

        def local_fallback() -> BackendResult:
            generated = _generate_local(state, req, messages, policy)[0]
            fallback_used.append(generated)
            return generated
    else:
        yield ChatPhaseEvent(
            "local_thinking",
            phase(
                "local_thinking",
                spore_routing=context.spore_routing,
                tool_calls=context.tool_calls,
                knowledge_spore=context.knowledge_spore,
                # Antes de la primera palabra: la voz elige con qué motor decirla.
                used_private=context.used_private,
            ),
        )
        if solved is not None:
            # Ya está resuelto: el número lo escribe la calculadora, no el modelo (que lo copia mal
            # una de cada cinco veces; ver `calculator.answer_text`), y el día lo dice el reloj.
            result = BackendResult(content=solved, confidence=1.0, model_id=getattr(state.local, "model_id", "local"))
            captioned = False
        elif _can_stream_live(state, req, policy):
            stream = _generate_local_stream(state, req, messages, policy)
            if said_first:
                # Va antes de la primera palabra del modelo, como parte de la misma respuesta.
                yield ChatDeltaEvent(f"{said_first}\n\n")
                stream = _without_repeat(said_first, stream)
            result, captioned = yield from stream
        else:
            result, captioned = _generate_local(state, req, messages, policy)
    domain_backed = bool(context.spore_routing and context.spore_routing.get("action") == "inject")

    action = (
        EscalationAction.USE_LOCAL
        if solved is not None
        else decide(
            policy,
            error_count=req.error_count,
            confidence=result.confidence,
            model_unsure=result.unsure,
            domain_backed=domain_backed,
        )
    )
    yield ChatPhaseEvent(
        "quality_gate",
        phase(
            "quality_gate",
            action=action.value,
            local_model=result.model_id,
            local_confidence=result.confidence,
            local_unsure=result.unsure,
        ),
    )

    if action is EscalationAction.USE_CLOUD:
        yield ChatPhaseEvent(
            "cloud_escalating",
            phase(
                "cloud_escalating",
                action=action.value,
                local_model=result.model_id,
            ),
        )
        if cloud_backend is not None:
            yield ChatPhaseEvent(
                "cloud_thinking",
                phase(
                    "cloud_thinking",
                    action=action.value,
                    local_model=result.model_id,
                ),
            )

    # Un turno que llevó datos privados no tiene nube, pase lo que pase más abajo.
    turn_cloud = None if context.used_private else cloud_backend
    cloud_messages = None if vision else _without_images(messages)
    streamed = None
    if (
        req.stream
        and action is EscalationAction.USE_CLOUD
        and turn_cloud is not None
        and callable(getattr(turn_cloud, "generate_stream", None))
    ):
        streamed = yield from _cloud_live(
            turn_cloud,
            messages if cloud_messages is None else cloud_messages,
            None if own_model else cloud_model,
            req,
            said_first,
        )
    if streamed is not None:
        resolved = ResolvedReply(
            streamed.content,
            "stop",
            "cloud",
            streamed.model_id,
            streamed.prompt_tokens,
            streamed.completion_tokens,
            requested_model_id=streamed.requested_model_id,
        )
    else:
        resolved = _resolve_action(
            action,
            result,
            turn_cloud,
            messages,
            # El backend de la vista (o el del gratis) ya nace con su modelo: no hay pedido que validar.
            None if own_model else cloud_model,
            max_tokens=req.max_tokens,
            temperature=req.temperature,
            captioned=captioned,
            reasoning_variant=req.reasoning_variant,
            local_fallback=local_fallback,
            # A la nube del chat no viajan imágenes: sólo a la que la persona eligió para ver.
            # Una captura de turnos anteriores tampoco.
            cloud_messages=cloud_messages,
        )
    if said_first and resolved.content:
        # Conteste quien conteste (el local, la nube o su respaldo), el aviso va adelante.
        resolved = replace(resolved, content=with_said_first(said_first, resolved.content))
    # Si respondió el respaldo local, los metadatos del turno hablan de él.
    if fallback_used:
        result = fallback_used[0]

    daimon = daimon_extension(
        state=state,
        req=req,
        policy=policy,
        cloud_model=cloud_model,
        context=context,
        result=result,
        action=action,
        resolved=resolved,
    )
    # Lo que se contestó con datos privados no se guarda en misMEM: es un servidor, y
    # un turno posterior en nube lo recordaría. Los bots hacen lo mismo (`bots/turn.py`).
    # Tampoco el que pide no recordar: una pregunta sobre la app (la ayuda, el resumen de
    # la ficha) quedaba en su memoria como un dato de la persona.
    if not context.used_private and req.remember:
        # La pregunta como la escribió la persona: la armada lleva delante el conocimiento y la memoria.
        remember_turn(_last_user_text(original), resolved.content or "")
    yield ChatTurnComplete(resolved=resolved, daimon=daimon)


def _cloud_live(
    cloud: Backend,
    messages: list[ChatMessage],
    requested_model: str | None,
    req: OAIChatRequest,
    said_first: str | None,
) -> Iterator[ChatDeltaEvent | BackendResult | None]:
    """La nube del turno, pedazo a pedazo (18/12): la persona ve la respuesta mientras se escribe.

    Devuelve el resultado entero, o None si la nube falló o llegó vacía: entonces el turno sigue
    por el camino de siempre (reintento por razonamiento, respaldo local, aviso de error) y, si ya
    se había visto un pedazo, el cierre lo reemplaza por el texto definitivo.
    """
    stream = _stream_cloud(
        cloud,
        messages,
        requested_model,
        max_tokens=req.max_tokens,
        temperature=req.temperature,
        reasoning_variant=req.reasoning_variant,
    )
    started = False
    try:
        while True:
            try:
                delta = next(stream)
            except StopIteration as done:
                result = done.value
                break
            if not started and said_first:
                # El aviso de la herramienta va antes de la primera palabra, como en local.
                yield ChatDeltaEvent(f"{said_first}\n\n")
            started = True
            yield ChatDeltaEvent(delta)
    except Exception:  # noqa: BLE001 -- el camino de siempre sabe degradar; acá sólo se avisa
        logger.warning("la nube en vivo se cortó; se pide entera", exc_info=True)
        return None
    if result is None or not (result.content or "").strip():
        return None
    return result
