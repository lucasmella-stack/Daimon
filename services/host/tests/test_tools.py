"""Tests for the tool registry and the iDott locate tool."""

from __future__ import annotations

import pytest

from daimon_host.tools.idott import build_idott_tool
from daimon_host.tools.registry import Tool, ToolError, ToolRegistry


def _echo_tool() -> Tool:
    return Tool(
        name="echo",
        description="echoes",
        parameters={"properties": {"text": {"type": "string"}}, "required": ["text"]},
        executor=lambda p: {"echoed": p["text"]},
    )


def test_registry_executes_a_valid_call() -> None:
    reg = ToolRegistry()
    reg.register(_echo_tool())
    assert reg.execute("echo", {"text": "hola"}) == {"echoed": "hola"}
    assert reg.cards()[0]["name"] == "echo"


def test_registry_rejects_bad_params_and_unknown_tools() -> None:
    reg = ToolRegistry()
    reg.register(_echo_tool())
    with pytest.raises(ToolError, match="missing required"):
        reg.execute("echo", {})
    with pytest.raises(ToolError, match="must be string"):
        reg.execute("echo", {"text": 42})
    with pytest.raises(ToolError, match="unexpected param"):
        reg.execute("echo", {"text": "x", "extra": 1})
    with pytest.raises(ToolError, match="unknown tool"):
        reg.execute("nope", {})


_TAGS = {
    "itags": [
        {"name": "Llaves", "latitude": -34.6, "longitude": -58.4, "battery": 80},
        {"name": "Mochila", "latitude": -34.7, "longitude": -58.5, "battery": 45},
    ]
}


def test_idott_locate_matches_by_name() -> None:
    tool = build_idott_tool(fetch_fn=lambda _u, _t: _TAGS)
    assert tool is not None
    result = tool.executor({"query": "llaves"})
    assert len(result["itags"]) == 1
    assert result["itags"][0]["battery"] == 80


def test_idott_locate_lists_all_and_handles_no_match() -> None:
    tool = build_idott_tool(fetch_fn=lambda _u, _t: _TAGS)
    assert len(tool.executor({})["itags"]) == 2
    missing = tool.executor({"query": "bicicleta"})
    assert missing["itags"] == [] and "bicicleta" in missing["message"]


def test_idott_unconfigured_yields_no_tool(monkeypatch) -> None:
    monkeypatch.delenv("DAIMON_IDOTT_API_URL", raising=False)
    monkeypatch.delenv("DAIMON_IDOTT_TOKEN", raising=False)
    assert build_idott_tool() is None


def test_idott_upstream_failure_is_a_tool_error() -> None:
    def boom(_u: str, _t: str) -> dict:
        raise OSError("connection refused")

    tool = build_idott_tool(fetch_fn=boom)
    with pytest.raises(ToolError, match="unreachable"):
        tool.executor({"query": "llaves"})


def test_match_fires_on_whole_word_only() -> None:
    reg = ToolRegistry()
    reg.register(
        Tool(
            name="idott_locate",
            description="d",
            parameters={"properties": {}, "required": []},
            executor=lambda p: {},
            keywords=("idott", "itag"),
        )
    )
    assert reg.match("donde esta mi itag llaves?").name == "idott_locate"
    assert reg.match("revisa el iDott de la mochila").name == "idott_locate"
    # Substring must not fire (digital/itags-as-part-of-word).
    assert reg.match("habilita el digital twin") is None
    assert reg.match("what is the weather?") is None
