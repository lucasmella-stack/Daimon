"""Tests for _resolve_action — especially the silent cloud-degradation path.

A failed escalation used to be invisible: the host fell back to the local
draft and the UI showed a normal "local" reply. These tests pin that the
failure reason now travels in ResolvedReply.cloud_error so the UI can badge it.
"""

from __future__ import annotations

from daimon_host.backends.base import BackendResult, ChatMessage
from daimon_host.policy import EscalationAction
from daimon_host.server import ResolvedReply, _resolve_action


class _BoomBackend:
    """Cloud backend whose generate always raises (simulates 401/timeout)."""

    name = "boom"
    model_id = "boom-cloud"

    def generate(self, messages, **_kwargs):  # noqa: ANN001, ANN003
        raise RuntimeError("401 Authentication Fails")


class _OkCloudBackend:
    name = "ok-cloud"
    model_id = "deepseek-chat"

    def generate(self, messages, **_kwargs):  # noqa: ANN001, ANN003
        return BackendResult(content="respuesta cloud", model_id=self.model_id)


def _local(content: str = "borrador local") -> BackendResult:
    return BackendResult(content=content, confidence=0.9, model_id="daimon-r")


def _messages() -> list[ChatMessage]:
    return [ChatMessage(role="user", content="hola")]


def test_use_local_has_no_cloud_error() -> None:
    resolved = _resolve_action(EscalationAction.USE_LOCAL, _local(), None, _messages(), None)
    assert resolved.source == "local"
    assert resolved.cloud_error is None


def test_cloud_success_serves_cloud() -> None:
    resolved = _resolve_action(EscalationAction.USE_CLOUD, _local(), _OkCloudBackend(), _messages(), None)
    assert resolved.source == "cloud"
    assert resolved.content == "respuesta cloud"
    assert resolved.cloud_error is None


def test_cloud_failure_degrades_to_local_but_records_error() -> None:
    resolved = _resolve_action(EscalationAction.USE_CLOUD, _local(), _BoomBackend(), _messages(), None)
    assert resolved.source == "local"
    assert resolved.finish_reason == "cloud_unavailable"
    assert resolved.content == "borrador local"
    assert resolved.cloud_error  # the reason must not be swallowed
    assert "401" in resolved.cloud_error


def test_cloud_failure_without_local_draft_surfaces_error_message() -> None:
    resolved = _resolve_action(EscalationAction.USE_CLOUD, _local(""), _BoomBackend(), _messages(), None)
    assert resolved.finish_reason == "cloud_error"
    assert resolved.cloud_error
    assert "escalar" in resolved.content


def test_escalate_without_cloud_backend_records_misconfiguration() -> None:
    resolved = _resolve_action(EscalationAction.USE_CLOUD, _local(), None, _messages(), None)
    assert resolved.finish_reason == "escalate_unavailable"
    assert resolved.cloud_error == "no hay modelo cloud configurado"


def test_resolved_reply_defaults_keep_cloud_error_none() -> None:
    reply = ResolvedReply("hola", "stop", "local", "daimon-r")
    assert reply.cloud_error is None
