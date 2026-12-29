"""Escalation resolution: map policy decisions to the final routed reply.

Everything here is pure routing logic over already-generated local results —
no FastAPI, no app state — so the chat flow and tests can exercise it
directly. `decide()` (the formal policy) lives in `policy.py`; this module
covers the surrounding heuristics: cloud model overrides and honest
degradation when the cloud is unreachable.
"""

from __future__ import annotations

import inspect
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass

from .backends import Backend, BackendResult, ChatMessage, has_image, message_text
from .chat_window import TOO_LONG
from .cloud_models import is_listed
from .local_model import GET_A_MODEL, NO_MODEL
from .policy import LEGACY_MODES, EscalationAction, EscalationMode, EscalationPolicy
from .presets import (
    _CLOUD_PROVIDER_MODEL_ALIASES,
    _CLOUD_PROVIDER_MODEL_IDS,
    _CLOUD_SELECTABLE_MODEL_IDS,
)
from .reasoning_variants import variant_params

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ResolvedReply:
    """Final answer after policy routing has been applied."""

    content: str
    finish_reason: str
    source: str
    model_id: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    # Why an escalation attempt ended up served by local (silent degradation);
    # surfaced in the turn metadata so the UI can show it instead of hiding it.
    cloud_error: str | None = None
    # Set only when the backend served a DIFFERENT model than the one requested
    # (e.g. asked for daimon-r, llama-server only had daimon-x loaded). model_id
    # above is already the honest, actually-served model — this is what to show
    # the user so "pediste X, contestó Y" is visible instead of silent.
    requested_model_id: str | None = None


_CREATION_VERBS = (
    "crea",
    "creá",
    "hace",
    "hacé",
    "haz",
    "genera",
    "generá",
    "armá",
    "arma",
    "construí",
    "construi",
    "diseñá",
    "diseña",
    "disena",
    "prototip",
    "mostrame",
    "mostrá",
    "mostra",
    "build",
    "make",
    "create",
    "design",
)
_RENDERABLE_NOUNS = (
    "web",
    "app",
    "landing",
    "sitio",
    "página",
    "pagina",
    "tienda",
    "ecommerce",
    "e-commerce",
    "canvas",
    "dashboard",
    "tablero",
    "juego",
    "game",
    "componente",
    "interfaz",
    "formulario",
    "calculadora",
    "html",
)


_LOW_VALUE_MEMORY = re.compile(
    r"no puedo mostrar|solo genero|copiá el bloque|pegalo en|request failed|"
    r"quise escalar|\[código\]|```",
    re.IGNORECASE,
)


# Residuos de la consolidación de misMEM: "[pareto:l0] 24 episodios filtrados por
# baja importancia" son notas del clasificador, no recuerdos. Salían como top-hit
# de casi cualquier pregunta y el modelo los usaba como si fueran hechos: medido
# el 2026-08-21, preguntado por su sistema de memoria, contestó "Pareto".
_CONSOLIDATION_NOISE = re.compile(
    r"^\s*\[pareto:l\d\]|episodios filtrados por baja importancia",
    re.IGNORECASE,
)


def _looks_like_low_value_memory(text: str) -> bool:
    """Refusals, errors, artifact echoes or consolidation residue — never worth
    recalling (echo-loop guard)."""
    return bool(_LOW_VALUE_MEMORY.search(text) or _CONSOLIDATION_NOISE.search(text))


def _wants_renderable_artifact(text: str) -> bool:
    """The user asked to build something the canvas could render (web/app/store…).

    El pipeline del chat lo usa para decidir si la respuesta tiene que traer un
    artefacto (código que el canvas pueda dibujar).
    """
    lowered = text.lower()
    return any(v in lowered for v in _CREATION_VERBS) and any(n in lowered for n in _RENDERABLE_NOUNS)


def _last_user_text(messages: list[ChatMessage]) -> str:
    last_user = next((m for m in reversed(messages) if m.role == "user"), None)
    return message_text(last_user.content) if last_user else ""


def _cloud_error_summary(exc: Exception) -> str:
    """Human-readable, key-safe cloud failure summary."""
    text = str(exc)
    if "402 Payment Required" in text:
        return "el proveedor respondió 402 Payment Required (saldo, plan o crédito insuficiente)"
    if "401 Unauthorized" in text:
        return "el proveedor respondió 401 Unauthorized (key inválida o vencida)"
    if "403 Forbidden" in text:
        return "el proveedor respondió 403 Forbidden (sin permiso para ese modelo)"
    first_line = text.splitlines()[0].strip()
    return first_line[:140] if first_line else "no pude conectar con el proveedor"


def _cloud_model_override(
    requested_model: str | None, provider: str | None = None, backend: Backend | None = None
) -> str | None:
    """Return a safe cloud model override for explicit cloud selections only."""
    if provider and requested_model:
        requested_model = _CLOUD_PROVIDER_MODEL_ALIASES.get(provider, {}).get(requested_model, requested_model)
    if requested_model not in _CLOUD_SELECTABLE_MODEL_IDS:
        # Un modelo que el proveedor ofrece en su API vale aunque la tabla no lo conozca.
        if (
            backend is not None
            and getattr(backend, "provider_id", None) == provider
            and is_listed(backend, requested_model)
        ):
            return requested_model
        return None
    if provider:
        provider_models = _CLOUD_PROVIDER_MODEL_IDS.get(provider)
        if provider_models is not None and requested_model not in provider_models:
            return None
        # Un proveedor sin tabla («custom», p. ej. SubQ) no ofrece los modelos de los otros: si su
        # API no lo lista, va su modelo. 18/12: «deepseek-flash» salía a SubQ y respondía 404.
        if provider_models is None and backend is not None and not is_listed(backend, requested_model):
            return None
    return requested_model


def _accepts_extra_body(method) -> bool:
    """Sólo el backend OpenAI-compatible sabe sumar campos al pedido."""
    try:
        return "extra_body" in inspect.signature(method).parameters
    except (TypeError, ValueError):
        return False


def _generate_cloud(
    cloud_backend: Backend,
    messages: list[ChatMessage],
    requested_model: str | None,
    max_tokens: int | None = None,
    temperature: float | None = None,
    reasoning_variant: str | None = None,
):
    provider = getattr(cloud_backend, "provider_id", None)
    override = _cloud_model_override(requested_model, provider, cloud_backend)
    generate_for_model = getattr(cloud_backend, "generate_for_model", None)

    generate_kwargs: dict = {}
    if max_tokens is not None:
        generate_kwargs["max_tokens"] = max_tokens
    if temperature is not None:
        generate_kwargs["temperature"] = temperature
    # La variante sólo sale si ese modelo la tiene (reasoning_variants).
    reasoning = variant_params(provider, override or getattr(cloud_backend, "model_id", None), reasoning_variant)
    if reasoning and _accepts_extra_body(generate_for_model or cloud_backend.generate):
        generate_kwargs["extra_body"] = reasoning

    if override and callable(generate_for_model):
        return generate_for_model(messages, override, **generate_kwargs)
    return cloud_backend.generate(messages, **generate_kwargs)


def _stream_cloud(
    cloud_backend: Backend,
    messages: list[ChatMessage],
    requested_model: str | None,
    max_tokens: int | None = None,
    temperature: float | None = None,
    reasoning_variant: str | None = None,
):
    """Lo mismo que `_generate_cloud`, pero cede cada pedazo a medida que llega y devuelve el
    resultado entero (``result = yield from _stream_cloud(...)``). 18/12: la nube contestaba entera
    al final y la persona miraba 3 s sin nada. Sólo para backends con `generate_stream`."""
    provider = getattr(cloud_backend, "provider_id", None)
    override = _cloud_model_override(requested_model, provider, cloud_backend)
    kwargs: dict = {}
    if max_tokens is not None:
        kwargs["max_tokens"] = max_tokens
    if temperature is not None:
        kwargs["temperature"] = temperature
    reasoning = variant_params(provider, override or getattr(cloud_backend, "model_id", None), reasoning_variant)
    stream = cloud_backend.generate_stream  # type: ignore[attr-defined]
    if reasoning and _accepts_extra_body(stream):
        kwargs["extra_body"] = reasoning
    return (yield from stream(messages, model=override, **kwargs))


def _policy_for_request(
    policy: EscalationPolicy, routing_mode: str | None, *, cloud_connected: bool = True
) -> EscalationPolicy:
    """Apply the per-turn model selector without mutating persisted policy.

    «Nube» elegida y ninguna conectada todavía: contesta el de esta PC, que es lo que muestra el
    desplegable. Pedir la nube en el mensaje (`routing_mode`) sí falla a la vista."""
    if routing_mode == "cloud":
        mode = EscalationMode.CLOUD_ALWAYS
    elif routing_mode == "local":
        mode = EscalationMode.LOCAL_ONLY
    elif routing_mode in LEGACY_MODES:
        # Un modo retirado ("hybrid") que todavía manda un cliente viejo.
        mode = LEGACY_MODES[routing_mode]
    elif policy.mode is EscalationMode.CLOUD_ALWAYS and not cloud_connected:
        mode = EscalationMode.LOCAL_ONLY
    else:
        return policy
    return EscalationPolicy(
        mode=mode,
        error_threshold=policy.error_threshold,
        confidence_threshold=policy.confidence_threshold,
        escalate_on_low_confidence=policy.escalate_on_low_confidence,
    )


def _nobody_answers(
    local_result: BackendResult, messages: list[ChatMessage], *, cloud_connected: bool
) -> ResolvedReply:
    """Sin modelo en la PC y sin una nube elegida: dice cómo seguir."""
    asked = next((m for m in reversed(messages) if m.role == "user"), None)
    cannot, how = "todavía no puedo contestarte", GET_A_MODEL
    if asked is not None and has_image(asked.content):
        # Una imagen no va a la nube del chat: sólo a la que se elige para ver.
        cannot, how = "no puedo ver la imagen", "En Cerebro → Modelos → Visión podés elegir uno de la nube que la vea."
    elif cloud_connected:
        how = "Tenés una nube conectada: elegila en el desplegable de modelos."
    return ResolvedReply(
        f"{NO_MODEL}, así que {cannot}. {how}",
        "admit_unsure",
        "local",
        local_result.model_id,
        requested_model_id=local_result.requested_model_id,
    )


def _resolve_action(
    action: EscalationAction,
    local_result,
    cloud_backend: Backend | None,
    messages: list[ChatMessage],
    requested_model: str | None,
    max_tokens: int | None = None,
    temperature: float | None = None,
    captioned: bool = False,
    reasoning_variant: str | None = None,
    local_fallback: Callable[[], BackendResult] | None = None,
    cloud_messages: list[ChatMessage] | None = None,
) -> ResolvedReply:
    """Map a policy action to the final routed reply.

    `cloud_messages` es lo que viaja a la nube cuando no es lo mismo que vio el
    local: el chat le saca las imágenes que no tienen que salir de la máquina.
    """
    if action is EscalationAction.USE_LOCAL:
        content = local_result.content
        # _text_only_for_local() embeds an honest "I can't see this" instruction
        # INSIDE the prompt and hopes the local model repeats it -- there is no
        # structural guarantee a small model actually complies (it may just answer
        # something unrelated instead of admitting it can't see the image). This is
        # the deterministic backstop: the app itself, not the model, guarantees the
        # user is told, appended unconditionally rather than trying to detect
        # whether the model "already said it" (a heuristic that can silently miss).
        # SKIPPED when `captioned` is True: a local vision-captioner (see
        # vision_captioner.py) already gave a real description of the image this
        # turn -- appending "I can't see it" then would be flatly false, not honest.
        if any(has_image(m.content) for m in messages) and content is not None and not captioned:
            content = f"{content}\n\n(No puedo ver la imagen que adjuntaste — este modelo local es solo texto. Cambiá a modo nube si necesitás que la vea.)"
        return ResolvedReply(
            content,
            "stop",
            "local",
            local_result.model_id,
            local_result.prompt_tokens,
            local_result.completion_tokens,
            requested_model_id=local_result.requested_model_id,
        )

    if action is EscalationAction.USE_CLOUD:
        if cloud_backend is not None:
            try:
                cloud = _generate_cloud(
                    cloud_backend,
                    messages if cloud_messages is None else cloud_messages,
                    requested_model,
                    max_tokens=max_tokens,
                    temperature=temperature,
                    reasoning_variant=reasoning_variant,
                )
                return ResolvedReply(
                    cloud.content,
                    "stop",
                    "cloud",
                    cloud.model_id,
                    cloud.prompt_tokens,
                    cloud.completion_tokens,
                    requested_model_id=cloud.requested_model_id,
                )
            except Exception as exc:  # noqa: BLE001 -- any provider failure degrades safely
                # Cloud unreachable: degrade gracefully to the local draft — a real
                # answer beats an error, especially with a capable local model. The
                # failure is still recorded in the turn metadata (cloud_error). Only
                # surface it when there's no usable local content to fall back to.
                reason = _cloud_error_summary(exc)
                # En Nube no hubo borrador local: se genera recién ahora, como respaldo.
                if local_fallback is not None and not (local_result.content or "").strip():
                    try:
                        local_result = local_fallback()
                    except Exception:  # noqa: BLE001 -- sin respaldo, cae al aviso de abajo
                        logger.warning("el respaldo local tampoco respondió", exc_info=True)
                if (local_result.content or "").strip():
                    return ResolvedReply(
                        local_result.content,
                        "cloud_unavailable",
                        "local",
                        local_result.model_id,
                        local_result.prompt_tokens,
                        local_result.completion_tokens,
                        cloud_error=reason,
                        requested_model_id=local_result.requested_model_id,
                    )
                return ResolvedReply(
                    f"Quise escalar a un modelo en la nube pero falló: {reason}. ¿Reintentamos, o seguimos en local?",
                    "cloud_error",
                    "local",
                    local_result.model_id,
                    cloud_error=reason,
                    requested_model_id=local_result.requested_model_id,
                )
        if local_result.offline:
            return _nobody_answers(local_result, messages, cloud_connected=False)
        # Honest about the misconfiguration instead of pretending.
        return ResolvedReply(
            local_result.content or "Necesitaría escalar a un modelo en la nube, pero no hay uno configurado.",
            "escalate_unavailable",
            "local",
            local_result.model_id,
            cloud_error="no hay modelo cloud configurado",
            requested_model_id=local_result.requested_model_id,
        )

    if local_result.offline:
        return _nobody_answers(local_result, messages, cloud_connected=cloud_backend is not None)

    if local_result.too_long:
        return ResolvedReply(
            TOO_LONG,
            "admit_unsure",
            "local",
            local_result.model_id,
            requested_model_id=local_result.requested_model_id,
        )

    if action is EscalationAction.ASK_USER:
        return ResolvedReply(
            "No estoy seguro de esto. ¿Querés que lo intente con un modelo más grande "
            "en la nube, que reintente localmente, o lo dejamos acá?",
            "ask_user",
            "local",
            local_result.model_id,
            requested_model_id=local_result.requested_model_id,
        )

    return ResolvedReply(
        "No lo sé con certeza y prefiero no inventarte una respuesta. "
        "Puedo reformular o buscar más contexto si querés.",
        "admit_unsure",
        "local",
        local_result.model_id,
        requested_model_id=local_result.requested_model_id,
    )
