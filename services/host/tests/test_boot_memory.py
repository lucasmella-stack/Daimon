"""El host arranca aunque la memoria no conteste (24/12/2026: sin internet, Daimon no abría)."""

from __future__ import annotations

import logging

import pytest

from daimon_host.server import check_memory_at_boot


class _Memory:
    def __init__(self, *, enabled: bool = True, reachable: bool = True) -> None:
        self.enabled, self.reachable, self.probes = enabled, reachable, 0

    def healthcheck(self, *, force: bool = False) -> bool:
        self.probes += 1
        return self.reachable

    def status(self) -> dict[str, object]:
        return {"last_error": None if self.reachable else "URLError: sin red"}


@pytest.fixture(autouse=True)
def _required(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_REQUIRE_MISMEM", "1")


def test_unreachable_memory_warns_and_lets_the_host_start(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING):
        check_memory_at_boot(_Memory(reachable=False))
    assert "sin red" in caplog.text


def test_required_but_not_configured_still_refuses() -> None:
    with pytest.raises(RuntimeError, match="DAIMON_MISMEM_URL"):
        check_memory_at_boot(_Memory(enabled=False))


def test_not_required_is_not_even_probed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_REQUIRE_MISMEM", "0")
    memory = _Memory(enabled=False)
    check_memory_at_boot(memory)
    assert memory.probes == 0
