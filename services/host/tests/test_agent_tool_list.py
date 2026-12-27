"""Lo que puede hacer un agente nativo sale de una sola lista.

De `published_tools` salen las tres cosas: el menú que ve el modelo, el rechazo en la entrada y la
línea del pedido que se lo dice. Antes el revisor veía `file_write` y `file_edit` en su menú, se
enteraba de que no podía recién al intentarlo, y la seguridad dependía de que cada función que
escribe se acordara de chequear el permiso (11/12, a partir de la idea de efectos de Blood).
"""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from daimon_host.agents.workspace_tools import WRITE_TOOLS, WorkspaceTools, published_tools, tools_line


def test_a_read_only_agent_does_not_see_the_writing_tools(tmp_path: Path):
    tools = WorkspaceTools(root=tmp_path, allow_writes=False)

    assert not set(tools.names()) & WRITE_TOOLS
    assert not {schema["function"]["name"] for schema in tools.schemas()} & WRITE_TOOLS
    assert "run_command" in tools.names() and "file_read" in tools.names()


def test_a_writer_sees_everything(tmp_path: Path):
    tools = WorkspaceTools(root=tmp_path, allow_writes=True)

    assert set(tools.names()) >= WRITE_TOOLS
    assert tools.names() == published_tools(allow_writes=True)


@pytest.mark.parametrize("name", ["file_write", "file_edit", "file_move", "borrar_todo"])
def test_a_tool_outside_the_list_is_refused_at_the_door(tmp_path: Path, name: str):
    tools = WorkspaceTools(root=tmp_path, allow_writes=False)

    result = asyncio.run(tools.call(name, {"path": "a.txt", "content": "x", "old": "", "new": "x"}))

    assert result.startswith("error:") and "no está disponible" in result
    assert not (tmp_path / "a.txt").exists()


def test_the_door_refuses_before_asking_the_person(tmp_path: Path):
    """En modo Manual no se le pregunta a la persona por algo que el agente no puede hacer."""
    asked: list[str] = []

    async def gate(name, args):
        asked.append(name)
        return None

    tools = WorkspaceTools(root=tmp_path, allow_writes=False, step_gate=gate)
    asyncio.run(tools.call("file_write", {"path": "a.txt", "content": "x"}))

    assert asked == []


def test_the_line_says_the_same_as_the_menu():
    lectura = tools_line(allow_writes=False)
    escritura = tools_line(allow_writes=True)

    for name in published_tools(allow_writes=False):
        assert name in lectura
    assert not any(name in lectura for name in WRITE_TOOLS)
    assert "no podés modificar archivos" in lectura
    for name in published_tools(allow_writes=True):
        assert name in escritura
    assert "no podés modificar" not in escritura


@pytest.mark.parametrize(("allow_writes", "expected"), [(False, False), (True, True)])
def test_the_native_loop_tells_the_agent_its_list(monkeypatch, tmp_path: Path, allow_writes: bool, expected: bool):
    from daimon_host.agent_runtime.model_agents import _run_native_tool_loop
    from daimon_host.agents.endpoints import AgentEndpoint
    from daimon_host.agents.openai_agent import AgentOutcome

    seen: dict = {}

    async def fake_run_tool_agent(*, tools, prompt, system, **_):
        seen.update(names=tools.names(), prompt=prompt, system=system)
        return AgentOutcome(output="listo", model_id="m")

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent)

    asyncio.run(
        _run_native_tool_loop(
            endpoint=AgentEndpoint(base_url="http://x", model="m"),
            workspace=tmp_path,
            policy={},
            allow_writes=allow_writes,
            system="papel",
            prompt="la tarea",
            run_budget=30.0,
        )
    )

    assert seen["prompt"].startswith("la tarea")
    assert seen["prompt"].endswith(tools_line(allow_writes=allow_writes))
    # El system no cambia: el prefijo común del Equipo tiene que seguir siendo idéntico entre roles.
    assert seen["system"] == "papel"
    assert ("file_write" in seen["names"]) is expected
