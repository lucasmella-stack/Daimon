"""El techo de pasos del agente nativo.

En el uso diario es 60: un modelo local que se traba no gasta la tarde entera. Los arreglos reales
del banco de la historia (10/11) le piden más a cualquier modelo (DeepSeek agotó los 60 en tareas
de un archivo de 600 líneas), así que quien mide puede subirlo con `DAIMON_AGENT_MAX_STEPS_CAP`.
"""

from __future__ import annotations

import pytest

from daimon_host.agent_runtime.model_agents import _max_steps


def test_the_default_cap_is_sixty(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("DAIMON_AGENT_MAX_STEPS_CAP", raising=False)

    assert _max_steps({"max_steps": 150}) == 60
    assert _max_steps({"max_steps": 30}) == 30
    assert _max_steps({}) == 24


def test_the_cap_can_be_raised_for_a_measurement(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("DAIMON_AGENT_MAX_STEPS_CAP", "150")

    assert _max_steps({"max_steps": 150}) == 150
    assert _max_steps({"max_steps": 400}) == 150


@pytest.mark.parametrize("raw", ["", "nada", "-5", "2"])
def test_a_bad_cap_falls_back_to_sixty_and_never_below_four(monkeypatch: pytest.MonkeyPatch, raw: str):
    monkeypatch.setenv("DAIMON_AGENT_MAX_STEPS_CAP", raw)

    assert _max_steps({"max_steps": 100}) == (60 if raw in ("", "nada", "-5") else 4)
    assert _max_steps({"max_steps": 1}) == 4


def test_a_bad_cap_is_logged_not_swallowed(monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture):
    monkeypatch.setenv("DAIMON_AGENT_MAX_STEPS_CAP", "cien")

    with caplog.at_level("WARNING"):
        assert _max_steps({"max_steps": 100}) == 60

    assert "DAIMON_AGENT_MAX_STEPS_CAP" in caplog.text


def test_the_api_lets_a_raised_cap_through_and_only_stops_absurd_values():
    from pydantic import ValidationError

    from daimon_host.coding_workflow import CodingRunCreate

    base = {
        "objective": "Arreglar",
        "workspace": "repos/demo",
        "writer_agent": "native-coder",
        "idempotency_key": "tope-pasos-0001",
    }
    assert CodingRunCreate(**base, max_steps=120).max_steps == 120
    with pytest.raises(ValidationError):
        CodingRunCreate(**base, max_steps=201)
    with pytest.raises(ValidationError):
        CodingRunCreate(**base, max_steps=3)
