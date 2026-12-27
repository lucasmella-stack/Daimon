"""Modos de la corrida de código: Auto, Manual y Plan (como los de Claude Code)."""

from __future__ import annotations

import asyncio
import contextlib
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from test_coding_workflow import _repo

from daimon_host.agent_kernel import (
    AgentKernelStore,
    ApprovalCreate,
    ApprovalResolve,
    RunCreate,
    SessionCreate,
)
from daimon_host.agent_runtime import (
    AgentExecutionResult,
    AgentKernelWorker,
    AgentTaskExecutor,
    model_agents,
)
from daimon_host.agents.workspace_tools import WorkspaceTools
from daimon_host.app_state import AppState
from daimon_host.coding_workflow import CodingRunCreate, CodingWorkflowService

_AGENTS = (
    "researcher",
    "builder",
    "native-researcher",
    "native-planner",
    "native-coder",
    "native-reviewer",
    "coordinator",
)


def _executor(handlers: dict[str, Any]) -> AgentTaskExecutor:
    executor = AgentTaskExecutor(cast(AppState, SimpleNamespace(local=None, cloud_backend=None)), handlers=handlers)
    # Sin worktree real no hay diff que materializar.
    executor.workspace_diff_artifact = lambda _context: None  # type: ignore[method-assign]
    return executor


def _echo(calls: list[str], output: str | None = None):
    async def handler(context: dict[str, Any]) -> AgentExecutionResult:
        calls.append(context["task"]["agent_id"])
        return AgentExecutionResult(
            output=f"hecho por {context['task']['agent_id']}" if output is None else output,
            model_id="test",
        )

    return handler


def _coding_run(store: AgentKernelStore, run_mode: str | None) -> dict[str, Any]:
    session = store.create_session(SessionCreate(title="Equipo", workspace="/repo"))
    run = store.create_run(
        RunCreate(
            session_id=session["id"],
            objective="Cambiar la respuesta",
            mode="team",
            policy={"team_preset": "coding", "writer_agent": "native-coder", "run_mode": run_mode},
        )
    )
    return store.start_run(run["id"])


def test_auto_implements_without_asking(tmp_path):
    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        calls: list[str] = []
        worker = AgentKernelWorker(store, _executor({a: _echo(calls) for a in _AGENTS}), poll_interval=0.01)
        created = _coding_run(store, "auto")

        done = await worker.run_until_blocked(created["id"], timeout=5)

        assert done["status"] == "completed"
        assert done["approvals"] == []
        assert "native-coder" in calls

    asyncio.run(run())


def test_without_a_mode_the_old_write_permission_is_still_asked(tmp_path):
    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        worker = AgentKernelWorker(store, _executor({a: _echo([]) for a in _AGENTS}), poll_interval=0.01)
        created = _coding_run(store, None)

        waiting = await worker.run_until_blocked(created["id"], timeout=5)

        assert waiting["status"] == "waiting_approval"
        assert waiting["approvals"][0]["action_type"] == "workspace:write"

    asyncio.run(run())


def test_plan_shows_the_plan_and_nothing_is_written_until_it_is_approved(tmp_path):
    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        calls: list[str] = []
        handlers = {a: _echo(calls) for a in _AGENTS}
        handlers["native-planner"] = _echo(calls, "1. Editar app.py\n2. Correr pytest")
        worker = AgentKernelWorker(store, _executor(handlers), poll_interval=0.01)
        created = _coding_run(store, "plan")
        assert "builder" not in [task["agent_id"] for task in created["tasks"]]

        waiting = await worker.run_until_blocked(created["id"], timeout=5)

        assert waiting["status"] == "waiting_approval"
        approval = waiting["approvals"][0]
        assert approval["action_type"] == "plan:approve"
        assert approval["payload"]["plan"] == "1. Editar app.py\n2. Correr pytest"
        assert "native-coder" not in calls

        store.resolve_approval(approval["id"], ApprovalResolve(decision="approved"))
        done = await worker.run_until_blocked(created["id"], timeout=5)

        assert done["status"] == "completed"
        assert "native-coder" in calls
        assert len(done["approvals"]) == 1

    asyncio.run(run())


async def _wait_for_step(store: AgentKernelStore, run_id: str) -> dict[str, Any]:
    for _ in range(300):
        snapshot = store.snapshot(run_id)
        pending = [a for a in snapshot["approvals"] if a["status"] == "pending"]
        if pending:
            return {"snapshot": snapshot, "approval": pending[0]}
        await asyncio.sleep(0.01)
    raise AssertionError("el agente nunca pidió permiso para el paso")


@pytest.mark.parametrize("decision", ["approved", "rejected"])
def test_manual_asks_each_step_without_releasing_the_task(tmp_path, decision):
    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        answers: list[str | None] = []

        async def coder(context: dict[str, Any]) -> AgentExecutionResult:
            answers.append(await context["step_gate"]("file_write", {"path": "app.py", "content": "answer = 42\n"}))
            return AgentExecutionResult(output="listo", model_id="test")

        handlers = {a: _echo([]) for a in _AGENTS}
        handlers["native-coder"] = coder
        worker = AgentKernelWorker(store, _executor(handlers), poll_interval=0.01)
        created = _coding_run(store, "manual")
        await worker.start()
        try:
            await _answer_the_file_write_step(store, created["id"], decision)
        finally:
            await worker.stop()

        # Un no no tumba la corrida: vuelve al agente como error del paso.
        assert store.snapshot(created["id"])["status"] == "completed"
        if decision == "approved":
            assert answers == [None]
        else:
            assert answers[0] is not None and "rechazó" in answers[0]

    asyncio.run(run())


async def _answer_the_file_write_step(store: AgentKernelStore, run_id: str, decision: str) -> None:
    step = await _wait_for_step(store, run_id)

    approval = step["approval"]
    assert approval["action_type"] == "step:file_write"
    assert approval["rationale"] == "Escribir app.py (12 caracteres)"
    assert approval["payload"]["args"]["content"] == "answer = 42\n"
    assert step["snapshot"]["status"] == "waiting_approval"
    coder_task = next(t for t in step["snapshot"]["tasks"] if t["agent_id"] == "native-coder")
    assert coder_task["status"] == "running"

    store.resolve_approval(approval["id"], ApprovalResolve(decision=decision))
    for _ in range(300):
        if store.snapshot(run_id)["status"] in {"completed", "failed"}:
            return
        await asyncio.sleep(0.01)


def test_cancelling_while_a_step_waits_withdraws_the_request(tmp_path):
    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")

        async def coder(context: dict[str, Any]) -> AgentExecutionResult:
            await context["step_gate"]("run_command", {"command": "pytest"})
            return AgentExecutionResult(output="listo", model_id="test")

        handlers = {a: _echo([]) for a in _AGENTS}
        handlers["native-coder"] = coder
        worker = AgentKernelWorker(store, _executor(handlers), poll_interval=0.01)
        created = _coding_run(store, "manual")
        await worker.start()
        try:
            step = await _wait_for_step(store, created["id"])
            await worker.cancel_run(created["id"])
        finally:
            await worker.stop()

        assert store.approval_status(step["approval"]["id"]) == "withdrawn"

    asyncio.run(run())


def test_a_denied_step_writes_nothing(tmp_path):
    async def run() -> None:
        async def deny(_tool: str, _args: dict[str, Any]) -> str | None:
            return "la persona rechazó este paso"

        tools = WorkspaceTools(root=tmp_path, step_gate=deny)

        result = await tools.call("file_write", {"path": "x.txt", "content": "hola"})

        assert result == "error: la persona rechazó este paso"
        assert not (tmp_path / "x.txt").exists()
        assert "hola" not in await tools.call("list_dir", {"path": "."})

    asyncio.run(run())


def test_waiting_for_the_person_does_not_spend_the_run_budget(monkeypatch, tmp_path):
    async def fake_agent(*, tools: WorkspaceTools, **_kwargs: Any):
        await tools.call("file_write", {"path": "a.txt", "content": "x"})
        return "terminado"

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_agent)

    async def slow_person(_tool: str, _args: dict[str, Any]) -> str | None:
        await asyncio.sleep(1.5)
        return None

    outcome = asyncio.run(
        model_agents._run_native_tool_loop(
            endpoint=cast(Any, SimpleNamespace()),
            workspace=tmp_path,
            policy={},
            allow_writes=True,
            system="",
            prompt="",
            run_budget=1.0,
            step_gate=slow_person,
        )
    )

    assert outcome == "terminado"
    assert (tmp_path / "a.txt").read_text() == "x"


def test_the_budget_still_cuts_an_agent_that_works_too_long(monkeypatch, tmp_path):
    async def endless(**_kwargs: Any):
        await asyncio.sleep(10)

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", endless)

    with pytest.raises(RuntimeError, match="presupuesto de tiempo"):
        asyncio.run(
            model_agents._run_native_tool_loop(
                endpoint=cast(Any, SimpleNamespace()),
                workspace=tmp_path,
                policy={},
                allow_writes=True,
                system="",
                prompt="",
                run_budget=0.3,
            )
        )


def _service(tmp_path: Path) -> CodingWorkflowService:
    _repo(tmp_path)
    return CodingWorkflowService(
        AgentKernelStore(tmp_path / "kernel.db"),
        workspace_root=tmp_path,
        runtime_root=tmp_path / ".runtime" / "worktrees",
    )


def test_manual_uses_the_native_agent_and_says_which_one_was_asked_for(tmp_path):
    started = _service(tmp_path).start(
        CodingRunCreate(
            objective="Cambiar la respuesta",
            workspace="repos/demo",
            writer_agent="claude-code",
            run_mode="manual",
            model_ref="local",
            idempotency_key="run-mode-manual-0001",
        )
    )

    policy = started["run"]["policy"]
    assert policy["run_mode"] == "manual"
    assert policy["writer_agent"] == "native-coder"
    assert policy["writer_agent_requested"] == "claude-code"
    implementation = next(t for t in started["run"]["tasks"] if t["title"] == "Implementar y probar")
    assert implementation["agent_id"] == "native-coder"


def test_plan_keeps_the_chosen_writer(tmp_path):
    started = _service(tmp_path).start(
        CodingRunCreate(
            objective="Cambiar la respuesta",
            workspace="repos/demo",
            writer_agent="claude-code",
            run_mode="plan",
            model_ref="local",
            idempotency_key="run-mode-plan-0001",
        )
    )

    policy = started["run"]["policy"]
    assert policy["writer_agent"] == "claude-code"
    assert policy["writer_agent_requested"] is None
    design = next(t for t in started["run"]["tasks"] if t["title"] == "Armar el plan")
    # 1/12: con Claude elegido el plan lo arma él, sin poder escribir; antes lo armaba el
    # planificador de Daimon con otro modelo.
    assert design["agent_id"] == "claude-code-answer"
    # Dos tareas y nada más (el orden en que las lista la corrida no es el de ejecución).
    assert sorted(t["agent_id"] for t in started["run"]["tasks"]) == ["claude-code", "claude-code-answer"]


def test_plan_with_another_console_writer_keeps_the_native_planner(tmp_path):
    started = _service(tmp_path).start(
        CodingRunCreate(
            objective="Cambiar la respuesta",
            workspace="repos/demo",
            writer_agent="codex",
            run_mode="plan",
            model_ref="local",
            idempotency_key="run-mode-plan-0002",
        )
    )

    design = next(t for t in started["run"]["tasks"] if t["title"] == "Armar el plan")
    assert design["agent_id"] == "native-planner"


def test_a_task_level_request_cannot_pose_as_a_step(tmp_path):
    """Si un pedido de tarea pasara por paso, aprobarlo no la devolvería a la cola."""
    store = AgentKernelStore(tmp_path / "kernel.db")
    created = _coding_run(store, None)
    task = created["tasks"][0]
    approval = store.request_approval(task["id"], ApprovalCreate(action_type="workspace:write", payload={"step": True}))

    store.resolve_approval(approval["id"], ApprovalResolve(decision="approved"))

    snapshot = store.snapshot(created["id"])
    assert next(t for t in snapshot["tasks"] if t["id"] == task["id"])["status"] == "ready"


def test_a_gate_that_fails_does_not_run_the_step(tmp_path):
    async def run() -> None:
        async def broken(_tool: str, _args: dict[str, Any]) -> str | None:
            raise RuntimeError("base de datos bloqueada")

        result = await WorkspaceTools(root=tmp_path, step_gate=broken).call(
            "file_write", {"path": "x.txt", "content": "hola"}
        )

        assert result.startswith("error: no se pudo pedir permiso")
        assert not (tmp_path / "x.txt").exists()

    asyncio.run(run())


def test_withdrawing_only_touches_step_requests(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    created = _coding_run(store, None)
    approval = store.request_approval(created["tasks"][0]["id"], ApprovalCreate(action_type="workspace:write"))

    store.withdraw_step_approval(approval["id"])

    assert store.approval_status(approval["id"]) == "pending"


def test_cancelling_while_the_request_is_saved_still_withdraws_it(tmp_path):
    """El INSERT termina en su hilo aunque se cancele la espera: no puede quedar aprobable."""

    class SlowStore(AgentKernelStore):
        def request_step_approval(self, task_id, request):
            time.sleep(0.3)
            return super().request_step_approval(task_id, request)

    async def run() -> None:
        store = SlowStore(tmp_path / "kernel.db")
        created = _coding_run(store, "manual")
        gate = AgentKernelWorker(store, _executor({}))._step_gate(created["tasks"][0])
        asking = asyncio.create_task(gate("run_command", {"command": "pytest"}))
        await asyncio.sleep(0.05)

        asking.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await asking

        approvals = store.snapshot(created["id"])["approvals"]
        assert [a["status"] for a in approvals] == ["withdrawn"]
        assert store.snapshot(created["id"])["status"] == "running"

    asyncio.run(run())


def test_asking_starts_one_reader_and_no_one_writes(tmp_path):
    started = _service(tmp_path).start(
        CodingRunCreate(
            objective="¿Qué hace este repo?",
            workspace="repos/demo",
            run_mode="ask",
            model_ref="local",
            idempotency_key="run-mode-ask-0001",
        )
    )

    assert started["run"]["policy"]["run_mode"] == "ask"
    assert [task["agent_id"] for task in started["run"]["tasks"]] == ["native-researcher"]


def test_an_answer_needs_no_approval(tmp_path):
    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        calls: list[str] = []
        worker = AgentKernelWorker(store, _executor({a: _echo(calls) for a in _AGENTS}), poll_interval=0.01)
        created = _coding_run(store, "ask")

        done = await worker.run_until_blocked(created["id"], timeout=5)

        assert done["status"] == "completed"
        assert done["approvals"] == []
        assert calls == ["native-researcher"]

    asyncio.run(run())
