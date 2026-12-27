"""Configurable escalation policy — Daimon's honesty contract.

Decides whether to answer locally, escalate to a cloud model, ask the user, or
honestly admit uncertainty. The decision is driven by the user's chosen mode and
runtime signals: consecutive errors, model confidence, and an explicit
"I don't know" from the model. The guiding principle is honesty — Daimon should
surface uncertainty rather than hallucinate.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum


class EscalationMode(StrEnum):
    """How Daimon handles getting stuck.

    Members:
        LOCAL_ONLY: Never use cloud; admit uncertainty when stuck.
        CLOUD_ALWAYS: Always route to the cloud model.
        ASK: Local first, ask the user what to do when stuck.

    El modo "hybrid" (local primero, escalar solo a la nube) se quitó el
    26/9/2026: el Equipo (Arquitecto y Peón) cubre lo mismo. Un valor
    guardado o enviado como "hybrid" se lee como LOCAL_ONLY (`parse_mode`).
    """

    LOCAL_ONLY = "local_only"
    CLOUD_ALWAYS = "cloud_always"
    ASK = "ask"


#: Modos que ya no existen y a qué se leen: host.json viejos y clientes viejos.
LEGACY_MODES: dict[str, EscalationMode] = {"hybrid": EscalationMode.LOCAL_ONLY}


def parse_mode(value: object, default: EscalationMode) -> EscalationMode:
    """Lee un modo guardado o enviado; lo retirado se mapea y lo inválido cae al default."""
    if isinstance(value, str) and value in LEGACY_MODES:
        return LEGACY_MODES[value]
    try:
        return EscalationMode(value)
    except ValueError:
        return default


class EscalationAction(StrEnum):
    """The action the runtime should take for the current turn."""

    USE_LOCAL = "use_local"
    USE_CLOUD = "use_cloud"
    ASK_USER = "ask_user"
    ADMIT_UNSURE = "admit_unsure"


@dataclass(frozen=True)
class EscalationPolicy:
    """User-configurable policy governing local/cloud/ask behavior.

    Attributes:
        mode: The high-level strategy (see EscalationMode).
        error_threshold: Consecutive errors before treating the turn as stuck.
        confidence_threshold: Confidence below which the turn is considered stuck.
        escalate_on_low_confidence: Whether low confidence counts as stuck.
    """

    mode: EscalationMode = EscalationMode.LOCAL_ONLY
    error_threshold: int = 3
    confidence_threshold: float = 0.5
    escalate_on_low_confidence: bool = True


def _is_stuck(
    policy: EscalationPolicy,
    error_count: int,
    confidence: float | None,
    model_unsure: bool,
    domain_backed: bool = False,
) -> bool:
    """Whether the current turn should be treated as stuck under `policy`.

    `domain_backed` halves the low-confidence trip-wire: when cre-allucination
    injected a knowledge spore for this turn, the local model IS the domain
    expert and a soft confidence wobble should not bounce to the cloud. An
    explicit "I don't know" (`model_unsure`) still wins regardless — honesty
    outranks the spore.
    """
    if model_unsure:
        return True
    if error_count >= policy.error_threshold:
        return True
    threshold = policy.confidence_threshold * (0.5 if domain_backed else 1.0)
    return policy.escalate_on_low_confidence and confidence is not None and confidence < threshold


def decide(
    policy: EscalationPolicy,
    *,
    error_count: int = 0,
    confidence: float | None = None,
    model_unsure: bool = False,
    domain_backed: bool = False,
) -> EscalationAction:
    """Choose the action for the current turn given the policy and signals.

    Args:
        policy: The active escalation policy.
        error_count: Consecutive errors so far on this task.
        confidence: Model self-reported confidence in [0, 1], or None if unknown.
        model_unsure: True when the model explicitly signals it does not know.
        domain_backed: True when a knowledge spore was injected for this turn
            (raises the bar for low-confidence escalation; see `_is_stuck`).

    Returns:
        The EscalationAction the runtime should take.
    """
    if policy.mode is EscalationMode.CLOUD_ALWAYS:
        return EscalationAction.USE_CLOUD

    if not _is_stuck(policy, error_count, confidence, model_unsure, domain_backed):
        return EscalationAction.USE_LOCAL

    if policy.mode is EscalationMode.LOCAL_ONLY:
        # Honest by design: never reach for cloud, own the uncertainty.
        return EscalationAction.ADMIT_UNSURE
    return EscalationAction.ASK_USER
