import pytest

from daimon_host.local_evidence import validate_evidence


def test_quotes_must_be_literal_and_have_an_existing_source():
    sources = {"tool:readme": "Puerto 8180. El host arranca primero."}
    good = {"quotes": [{"source_id": "tool:readme", "quote": "Puerto 8180."}]}
    assert validate_evidence(good, sources) == good
    for bad in (
        {"quotes": [{"source_id": "invented", "quote": "Puerto 8180."}]},
        {"quotes": [{"source_id": "tool:readme", "quote": "Puerto 8080."}]},
        {"quotes": [{"source_id": "tool:readme", "quote": ""}]},
        {"quotes": [], "tool_call": "delete"},
    ):
        with pytest.raises(ValueError):
            validate_evidence(bad, sources)


def test_helper_intermediate_is_never_user_memory_even_as_terminal_node():
    from types import SimpleNamespace

    from daimon_host.agent_runtime import AgentExecutionResult, AgentTaskExecutor

    memories = []
    executor = AgentTaskExecutor(SimpleNamespace(), remember=lambda **item: memories.append(item))
    executor.remember_terminal_result(
        {"is_terminal_node": True}, AgentExecutionResult("draft", "daimon-helper", metadata={"intermediate": True})
    )
    assert memories == []


def test_failed_helper_passes_all_sources_to_coordinator(monkeypatch):
    import asyncio
    import json
    from types import SimpleNamespace

    from daimon_host.agent_runtime import AgentTaskExecutor

    def invalid(*args):
        raise ValueError("invented reference")

    monkeypatch.setattr("daimon_host.local_evidence.extract_evidence", invalid)
    executor = AgentTaskExecutor(
        SimpleNamespace(local=SimpleNamespace(helper=SimpleNamespace(model_id="daimon-helper")))
    )
    result = asyncio.run(
        executor._run_local_helper(
            {
                "task": {"title": "Extraer", "instructions": "Puerto 8180"},
                "dependencies": [{"id": "readme", "result": {"text": "Información adicional"}}],
            }
        )
    )
    data = json.loads(result.output)
    assert data["status"] == "fallback"
    assert data["sources"]["task"] == "Puerto 8180"
    assert "Información adicional" in data["sources"]["dependency:readme"]
    assert result.metadata["intermediate"]
    assert result.model_id == "deterministic-evidence-fallback"
