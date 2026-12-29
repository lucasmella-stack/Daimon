"""Backend/store doubles shared across the host service tests.

These are the seams `create_app` takes, so every test runs against an in-memory
host: no GPU, no host-rs, no network, no real config file.
"""

from __future__ import annotations

import shutil
import sys

import pytest

from daimon_host.agents import sandbox
from daimon_host.backends import BackendResult, ChatMessage


def _encloses(*, home_layer: bool = False) -> bool:
    bwrap = shutil.which("bwrap") if sys.platform == "linux" else None
    if bwrap is None or not sandbox._can_enclose(bwrap):
        return False
    return not home_layer or sandbox._supports_tmp_overlay(bwrap)


#: Ubuntu 24.04 trae bubblewrap y no lo deja encerrar hasta que se habilita: ahí tampoco hay encierro que probar.
ENCLOSES = _encloses()
needs_bwrap = pytest.mark.skipif(not ENCLOSES, reason="hace falta bubblewrap, y que el sistema lo deje encerrar")
needs_home_layer = pytest.mark.skipif(
    not _encloses(home_layer=True), reason="la capa sobre la carpeta personal pide bubblewrap 0.11 o más nuevo"
)


class _CloudStub:
    """Marker cloud backend so escalation routing is observable in tests."""

    name = "cloud-stub"
    model_id = "cloud-big"

    def generate(self, messages: list[ChatMessage]) -> BackendResult:
        return BackendResult(content="[cloud] respuesta grande", model_id=self.model_id)
