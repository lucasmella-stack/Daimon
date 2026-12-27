"""Tests del doctor: auth saliente, exit code y salida JSON.

El doctor no tenia NINGUN test y mandaba sus healthchecks sin Authorization:
contra un endpoint detras de auth reportaba FAIL (401) aunque el stack estuviera
sano. Estos tests clavan que el doctor use el mismo auth que el runtime.
"""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
import respx

from daimon_core import doctor
from daimon_core.doctor import CheckResult, run_doctor


@pytest.fixture
def isolated_dirs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_CONFIG_DIR", str(tmp_path / "cfg"))
    monkeypatch.setenv("DAIMON_DATA_DIR", str(tmp_path / "data"))


@respx.mock
def test_run_checks_sends_auth_to_llm_and_memory(
    isolated_dirs: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DAIMON_LLM_URL", "http://fake:8000/v1")
    monkeypatch.setenv("DAIMON_LLM_API_KEY", "sk-doctor")
    monkeypatch.setenv("DAIMON_MEMORY_URL", "http://fake:3200")
    monkeypatch.setenv("DAIMON_MEMORY_AUTH", "Basic abc123")

    llm_route = respx.get("http://fake:8000/v1/models").mock(
        return_value=httpx.Response(200, json={"data": []})
    )
    mem_route = respx.get("http://fake:3200/").mock(return_value=httpx.Response(200))

    doctor.run_checks()

    assert llm_route.called
    assert llm_route.calls.last.request.headers["authorization"] == "Bearer sk-doctor"
    assert mem_route.called
    assert mem_route.calls.last.request.headers["authorization"] == "Basic abc123"


@respx.mock
def test_run_checks_omits_auth_header_when_keyless(
    isolated_dirs: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DAIMON_LLM_URL", "http://fake:8000/v1")
    monkeypatch.delenv("DAIMON_LLM_API_KEY", raising=False)
    monkeypatch.setenv("DAIMON_MEMORY_URL", "http://fake:3200")
    monkeypatch.delenv("DAIMON_MEMORY_AUTH", raising=False)
    monkeypatch.delenv("DAIMON_MISMEM_AUTH", raising=False)

    llm_route = respx.get("http://fake:8000/v1/models").mock(
        return_value=httpx.Response(200, json={"data": []})
    )
    respx.get("http://fake:3200/").mock(return_value=httpx.Response(200))

    doctor.run_checks()

    assert "authorization" not in llm_route.calls.last.request.headers


def test_run_doctor_returns_nonzero_when_a_check_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        doctor,
        "run_checks",
        lambda: [
            CheckResult("ok-one", True, ""),
            CheckResult("broken", False, "HTTP 500"),
        ],
    )
    assert run_doctor() == 1


def test_run_doctor_returns_zero_when_all_pass(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(doctor, "run_checks", lambda: [CheckResult("ok-one", True, "")])
    assert run_doctor() == 0


def test_run_doctor_json_output_is_machine_readable(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(
        doctor,
        "run_checks",
        lambda: [CheckResult("LLM", False, "HTTP 401")],
    )

    rc = run_doctor(json_out=True)

    payload = json.loads(capsys.readouterr().out.strip())
    assert rc == 1
    assert payload["ok"] is False
    assert payload["results"] == [{"name": "LLM", "ok": False, "detail": "HTTP 401"}]
