"""Backend/store doubles shared across the host service tests.

These are the seams `create_app` takes, so every test runs against an in-memory
host: no GPU, no host-rs, no network, no real config file.
"""

from __future__ import annotations

from daimon_host.backends import BackendResult, ChatMessage


class _CloudStub:
    """Marker cloud backend so escalation routing is observable in tests."""

    name = "cloud-stub"
    model_id = "cloud-big"

    def generate(self, messages: list[ChatMessage]) -> BackendResult:
        return BackendResult(content="[cloud] respuesta grande", model_id=self.model_id)
