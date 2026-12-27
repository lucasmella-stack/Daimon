"""Wire format for a chat turn: the OpenAI body and the `daimon` extension.

Pure formatting — no I/O, no decisions. The control flow lives in
`routes/chat_routes.py`; this module only decides how a resolved turn *looks* on
the wire, so changing the shell's contract never means touching the routing.
"""

from __future__ import annotations

import time
import uuid
from typing import Any

from .app_state import AppState
from .backends import BackendResult
from .chat_pipeline import PromptContext
from .chat_support import _MISMEM
from .escalation import ResolvedReply
from .policy import EscalationAction, EscalationPolicy
from .schemas import OAIChatRequest


def phase_payload(
    state: AppState,
    req: OAIChatRequest,
    policy: EscalationPolicy,
    cloud_model: str | None,
    name: str,
    **extra: Any,
) -> dict:
    """The `daimon` metadata carried by an in-flight phase event.

    Args:
        state: Shared app state (for backend availability).
        req: The chat request, so the client sees its own picks echoed back.
        policy: The escalation policy in force for this turn.
        cloud_model: The model this turn would escalate to, if any.
        name: The phase being entered (e.g. "routing", "local_thinking").
        **extra: Phase-specific fields.

    Returns:
        The metadata dict for one SSE phase chunk.
    """
    return {
        "phase": name,
        "policy_mode": policy.mode.value,
        "requested_model": req.model,
        "requested_local_model": req.local_model,
        "requested_cloud_model": req.cloud_model,
        "requested_routing_mode": req.routing_mode,
        "local_model": req.local_model or state.local.model_id,
        "cloud_model": cloud_model,
        "cloud_available": state.cloud_backend is not None,
        **extra,
    }


def daimon_extension(
    *,
    state: AppState,
    req: OAIChatRequest,
    policy: EscalationPolicy,
    cloud_model: str | None,
    context: PromptContext,
    result: BackendResult,
    action: EscalationAction,
    resolved: ResolvedReply,
) -> dict:
    """The `daimon` extension on the final reply: how this turn was routed.

    This is what the shell reads to render the routing card (which spore fired,
    and whether it escalated).
    """
    return {
        "phase": "complete",
        "action": action.value,
        "source": resolved.source,
        "policy_mode": policy.mode.value,
        "requested_model": req.model,
        "requested_local_model": req.local_model,
        "requested_cloud_model": req.cloud_model,
        "requested_routing_mode": req.routing_mode,
        "resolved_model": resolved.model_id,
        # Solo distinto de None cuando el backend sirvió OTRO modelo del pedido
        # (ej. pediste daimon-r, llama-server solo tenía daimon-x cargado).
        # resolved_model arriba YA es el modelo real que contestó — esto es lo
        # que el usuario pidió, para poder mostrar "pediste X, te contestó Y"
        # en vez de que el mismatch quede invisible.
        "model_mismatch_requested": resolved.requested_model_id,
        "local_model": result.model_id,
        "local_confidence": result.confidence,
        "local_unsure": result.unsure,
        "cloud_model": cloud_model,
        "cloud_available": state.cloud_backend is not None,
        "finish_reason": resolved.finish_reason,
        "cloud_error": resolved.cloud_error,
        "spore_routing": context.spore_routing,
        # Qué módulo de conocimiento entró al turno (y si fue por KV: "git (kv)")
        # o None. Sin esto no había forma de saber desde afuera si el camino de
        # módulos estaba andando o apagado.
        "knowledge_spore": context.knowledge_spore,
        "tool_calls": context.tool_calls,
        "memory_configured": _MISMEM.enabled,
        "memory_recalled": len(context.recalled),
        "used_private": context.used_private,
        # Lo que midió el motor local en este turno (tok/s de prefill y decode,
        # conteos). None si el backend no lo reporta o si contestó la nube.
        "timings": _timings_summary(result.timings) if resolved.source == "local" else None,
    }


def _timings_summary(raw: dict | None) -> dict | None:
    """Normaliza los `timings` de llama-server a un dict chico y estable."""
    if not raw:
        return None

    def num(k):
        v = raw.get(k)
        return round(float(v), 2) if isinstance(v, (int, float)) else None

    return {
        "prompt_tokens": int(raw.get("prompt_n") or 0),
        "completion_tokens": int(raw.get("predicted_n") or 0),
        "prompt_tokens_per_second": num("prompt_per_second"),
        "decode_tokens_per_second": num("predicted_per_second"),
        "prompt_ms": num("prompt_ms"),
        "decode_ms": num("predicted_ms"),
        "cached_tokens": int(raw.get("cache_n") or 0),
    }


def completion_body(resolved: ResolvedReply, daimon: dict) -> dict:
    """The OpenAI-shaped non-streaming response body."""
    return {
        "id": f"chatcmpl-{uuid.uuid4().hex[:24]}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": resolved.model_id,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": resolved.content},
                "finish_reason": resolved.finish_reason,
            }
        ],
        "usage": {
            "prompt_tokens": resolved.prompt_tokens,
            "completion_tokens": resolved.completion_tokens,
            "total_tokens": resolved.prompt_tokens + resolved.completion_tokens,
        },
        "daimon": daimon,
    }
