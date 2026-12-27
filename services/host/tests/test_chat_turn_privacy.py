"""Cuándo un turno de chat puede llevar recuerdos personales en el prompt."""

from __future__ import annotations

from daimon_host.policy import EscalationMode
from daimon_host.routes.chat_turn import _stays_local


def test_a_turn_stays_local_only_when_no_cloud_can_answer_it():
    cloud = object()
    assert _stays_local(None, EscalationMode.CLOUD_ALWAYS)
    assert _stays_local(cloud, EscalationMode.LOCAL_ONLY)
    assert not _stays_local(cloud, EscalationMode.CLOUD_ALWAYS)
    # En "preguntar" el local contesta primero, pero el mismo prompt puede escalar.
    assert not _stays_local(cloud, EscalationMode.ASK)
