"""Tests for the configurable escalation (honesty) policy."""

from __future__ import annotations

from daimon_host.policy import (
    EscalationAction,
    EscalationMode,
    EscalationPolicy,
    decide,
    parse_mode,
)


def test_not_stuck_stays_local():
    """Happy path: confident, no errors → answer locally regardless of mode."""
    policy = EscalationPolicy(mode=EscalationMode.ASK)
    assert decide(policy, error_count=0, confidence=0.9) is EscalationAction.USE_LOCAL


def test_cloud_always_ignores_signals():
    """cloud_always short-circuits to cloud even when not stuck."""
    policy = EscalationPolicy(mode=EscalationMode.CLOUD_ALWAYS)
    assert decide(policy, error_count=0, confidence=1.0) is EscalationAction.USE_CLOUD


def test_errors_past_the_threshold_count_as_stuck():
    """3 errores seguidos = trabado: en ask, se le pregunta al usuario."""
    policy = EscalationPolicy(mode=EscalationMode.ASK, error_threshold=3)
    assert decide(policy, error_count=2) is EscalationAction.USE_LOCAL
    assert decide(policy, error_count=3) is EscalationAction.ASK_USER


def test_ask_mode_asks_user_when_unsure():
    """ask mode + model says 'I don't know' → ask the user what to do."""
    policy = EscalationPolicy(mode=EscalationMode.ASK)
    assert decide(policy, model_unsure=True) is EscalationAction.ASK_USER


def test_local_only_admits_uncertainty_never_cloud():
    """Edge: local_only must stay honest and never reach for cloud."""
    policy = EscalationPolicy(mode=EscalationMode.LOCAL_ONLY)
    assert decide(policy, error_count=5, confidence=0.1) is EscalationAction.ADMIT_UNSURE


def test_low_confidence_triggers_escalation_when_enabled():
    """Confidence below threshold counts as stuck."""
    policy = EscalationPolicy(mode=EscalationMode.ASK, confidence_threshold=0.5)
    assert decide(policy, confidence=0.3) is EscalationAction.ASK_USER


def test_low_confidence_ignored_when_disabled():
    """Edge: with low-confidence escalation off, a low score stays local."""
    policy = EscalationPolicy(mode=EscalationMode.ASK, escalate_on_low_confidence=False)
    assert decide(policy, confidence=0.1) is EscalationAction.USE_LOCAL


def test_domain_backed_raises_the_low_confidence_bar() -> None:
    policy = EscalationPolicy(
        mode=EscalationMode.ASK,
        confidence_threshold=0.6,
        escalate_on_low_confidence=True,
    )
    # 0.4 is under the 0.6 threshold -> stuck without a spore...
    assert decide(policy, confidence=0.4) is EscalationAction.ASK_USER
    # ...but with an injected spore the effective bar halves (0.3) -> local wins.
    assert decide(policy, confidence=0.4, domain_backed=True) is EscalationAction.USE_LOCAL


def test_model_unsure_outranks_the_spore() -> None:
    policy = EscalationPolicy(mode=EscalationMode.ASK)
    # An explicit "I don't know" counts as stuck even when a spore was injected.
    assert decide(policy, model_unsure=True, domain_backed=True) is EscalationAction.ASK_USER


def test_default_is_local_only_no_surprise_cloud() -> None:
    """Sin modo elegido, el turno se queda en la máquina: nada sale a la nube."""
    assert EscalationPolicy().mode is EscalationMode.LOCAL_ONLY


def test_the_retired_hybrid_mode_reads_as_local() -> None:
    """Un host.json o un cliente viejo con "hybrid" se atiende en local."""
    assert parse_mode("hybrid", EscalationMode.ASK) is EscalationMode.LOCAL_ONLY
    assert parse_mode("cloud_always", EscalationMode.ASK) is EscalationMode.CLOUD_ALWAYS
    assert parse_mode("turbo", EscalationMode.ASK) is EscalationMode.ASK
    assert "hybrid" not in {m.value for m in EscalationMode}
