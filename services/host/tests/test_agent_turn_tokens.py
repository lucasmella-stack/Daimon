"""El tope de tokens por turno del agente nativo.

Con la nube es 8192: DeepSeek piensa antes de llamar una herramienta y con 4096 se quedaba sin
turno a mitad del pensamiento; tres cortes seguidos matan el intento. A/B del 11/12 en historia60
(120 pasos): 4096 resuelve 35/60 y 8192 41/60, IC95 [+0,033, +0,183]; intentos muertos por corte
8 → 0. Con el modelo local queda en 4096: en llama.cpp el tope también reserva ventana y no se midió.
"""

from __future__ import annotations

import pytest

from daimon_host.agent_runtime.model_agents import _max_tokens


@pytest.mark.parametrize("ref", ["cloud", "connection:pc_1", "connection:pc_1/meta-llama/llama-3.3-70b-instruct"])
def test_the_cloud_gets_room_to_think(ref: str):
    assert _max_tokens({"model_ref": ref}) == 8192


@pytest.mark.parametrize("ref", ["", "local", "local/mellum"])
def test_the_local_model_keeps_its_window(ref: str):
    assert _max_tokens({"model_ref": ref}) == 4096


def test_no_model_ref_means_local():
    assert _max_tokens({}) == 4096


def test_an_explicit_cap_wins_within_bounds():
    assert _max_tokens({"model_ref": "local", "max_tokens": 8192}) == 8192
    assert _max_tokens({"model_ref": "cloud", "max_tokens": 4096}) == 4096
    assert _max_tokens({"model_ref": "cloud", "max_tokens": 99_999}) == 16_384
    assert _max_tokens({"model_ref": "cloud", "max_tokens": 10}) == 256


@pytest.mark.parametrize(("ref", "expected"), [("cloud", 8192), ("local", 4096)])
def test_the_native_loop_passes_the_cap_to_the_agent(monkeypatch, tmp_path, ref: str, expected: int):
    import asyncio

    from daimon_host.agent_runtime.model_agents import _run_native_tool_loop
    from daimon_host.agents.endpoints import AgentEndpoint
    from daimon_host.agents.openai_agent import AgentOutcome

    seen: dict = {}

    async def fake_run_tool_agent(*, max_tokens, **_):
        seen["max_tokens"] = max_tokens
        return AgentOutcome(output="listo", model_id="m")

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent)

    asyncio.run(
        _run_native_tool_loop(
            endpoint=AgentEndpoint(base_url="http://x", model="m"),
            workspace=tmp_path,
            policy={"model_ref": ref},
            allow_writes=False,
            system="s",
            prompt="p",
            run_budget=30.0,
        )
    )

    assert seen["max_tokens"] == expected
