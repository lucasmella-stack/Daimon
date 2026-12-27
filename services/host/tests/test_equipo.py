"""El Equipo: el Arquitecto escribe la spec y revisa, el Peón hace las micro-tareas.

Se prueban las dos formas que juzga `agent_kernel/equipo.py` (la spec y el
veredicto, con todo lo que se rechaza) y una corrida entera en el worker: una
sola aprobación, cada micro-tarea revisada, la corrección que vuelve al Peón y
el Peón que agota sus correcciones.
"""

from __future__ import annotations

import ast
import asyncio
import json
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from daimon_host.agent_kernel import AgentKernelStore, ApprovalResolve, RunCreate, SessionCreate, equipo
from daimon_host.agent_runtime import AgentExecutionResult, AgentKernelWorker, AgentTaskExecutor
from daimon_host.app_state import AppState

_SPEC = {
    "spec": "Que `answer()` devuelva 42 y quede probado.",
    "tasks": [
        {"title": "Cambiar answer", "instructions": "En app.py, answer() devuelve 42."},
        {"title": "Probar", "instructions": "Correr pytest test_app.py."},
    ],
}


# ---- la spec ----


def test_a_spec_is_read_from_plain_json_or_from_a_fenced_block():
    plain = equipo.parse_spec(json.dumps(_SPEC))
    fenced = equipo.parse_spec(f"Listo, esta es la spec:\n```json\n{json.dumps(_SPEC)}\n```\nSaludos")

    assert plain == fenced
    assert [task.title for task in plain.tasks] == ["Cambiar answer", "Probar"]


@pytest.mark.parametrize(
    ("output", "reason"),
    [
        ("Hice un plan en prosa, sin JSON.", "no trae un objeto JSON"),
        (json.dumps({"tasks": _SPEC["tasks"]}), "spec"),
        (json.dumps({"spec": "x", "tasks": []}), "tasks"),
        (json.dumps({"spec": "x"}), "tasks"),
        (json.dumps({"spec": "x", "tasks": [{"title": "sin instrucciones"}]}), "instructions"),
        (
            json.dumps({"spec": "x", "tasks": [{"title": "t", "instructions": "i"}] * (equipo.MAX_MICRO_TASKS + 1)}),
            "tasks",
        ),
    ],
)
def test_an_invalid_spec_is_an_error_with_its_reason(output: str, reason: str):
    with pytest.raises(equipo.EquipoError, match=reason):
        equipo.parse_spec(output)


_APPROVED_TASKS = "1. Cambiar answer\n   En app.py, answer() devuelve 42.\n2. Probar\n   Correr pytest test_app.py."


def test_what_the_person_approves_is_the_spec_and_every_micro_task_with_its_instructions():
    """El Peón ejecuta las `instructions`, no el título: la persona aprueba eso."""
    text = equipo.spec_as_text(equipo.parse_spec(json.dumps(_SPEC)))

    assert text.startswith("Que `answer()` devuelva 42")
    assert _APPROVED_TASKS in text


# ---- el veredicto ----


def test_a_verdict_approves_or_returns_with_a_correction():
    assert equipo.parse_verdict('{"approved": true}').approved is True
    back = equipo.parse_verdict('{"approved": false, "correction": "Falta el test."}')
    assert (back.approved, back.correction) == (False, "Falta el test.")


@pytest.mark.parametrize(
    "output",
    ['{"approved": false}', '{"approved": false, "correction": "   "}', "Está bien", '{"ok": true}'],
)
def test_a_verdict_without_its_shape_or_without_a_correction_is_rejected(output: str):
    with pytest.raises(equipo.EquipoError):
        equipo.parse_verdict(output)


# ---- una corrida entera ----


def _executor(handlers: dict[str, Any]) -> AgentTaskExecutor:
    executor = AgentTaskExecutor(cast(AppState, SimpleNamespace(local=None, cloud_backend=None)), handlers=handlers)
    executor.workspace_diff_artifact = lambda _context: None  # type: ignore[method-assign]
    return executor


def _replies(calls: list[str], agent: str, outputs: Iterator[str]):
    async def handler(context: dict[str, Any]) -> AgentExecutionResult:
        calls.append(f"{agent}:{context['task']['title']}")
        return AgentExecutionResult(output=next(outputs), model_id=f"{agent}-model")

    return handler


def _team(verdicts: list[str], calls: list[str]) -> dict[str, Any]:
    return {
        equipo.ARQUITECTO: _replies(calls, "arquitecto", iter([json.dumps(_SPEC)])),
        equipo.PEON: _replies(calls, "peon", iter(["hice lo pedido"] * 10)),
        equipo.REVIEW: _replies(calls, "revision", iter(verdicts)),
        equipo.CLOSER: _replies(calls, "cierre", iter(["cerrado"])),
    }


def _equipo_run(store: AgentKernelStore) -> dict[str, Any]:
    session = store.create_session(SessionCreate(title="Equipo", workspace="/repo"))
    run = store.create_run(
        RunCreate(
            session_id=session["id"],
            objective="Que answer() devuelva 42",
            mode="team",
            tasks=[equipo.spec_task("Que answer() devuelva 42")],
            policy={
                "team_preset": "coding",
                "writer_agent": "native-coder",
                "run_mode": "plan",
                "team": equipo.TEAM,
                "model_ref": "connection:pc_1/deepseek-v4-pro",
                "peon_ref": "local",
            },
        )
    )
    return store.start_run(run["id"])


async def _approve_spec(store: AgentKernelStore, worker: AgentKernelWorker, run_id: str) -> dict[str, Any]:
    waiting = await worker.run_until_blocked(run_id, timeout=5)
    assert waiting["status"] == "waiting_approval"
    [approval] = waiting["approvals"]
    store.resolve_approval(approval["id"], ApprovalResolve(decision="approved"))
    return approval


def test_the_team_asks_once_and_every_micro_task_is_reviewed(tmp_path):
    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        calls: list[str] = []
        verdicts = ['{"approved": true}', '{"approved": true}']
        worker = AgentKernelWorker(store, _executor(_team(verdicts, calls)), poll_interval=0.01)
        created = _equipo_run(store)
        assert [task["agent_id"] for task in created["tasks"]] == [equipo.ARQUITECTO]

        approval = await _approve_spec(store, worker, created["id"])
        # La persona aprueba la spec legible, antes de que el Peón escriba nada.
        assert approval["action_type"] == "plan:approve"
        assert _APPROVED_TASKS in approval["payload"]["plan"]
        assert not [call for call in calls if call.startswith("peon")]

        done = await worker.run_until_blocked(created["id"], timeout=5)

        assert done["status"] == "completed"
        assert len(done["approvals"]) == 1
        assert calls == [
            "arquitecto:Spec del Arquitecto",
            "peon:Micro-tarea 1/2: Cambiar answer",
            "revision:Revisión: Micro-tarea 1/2: Cambiar answer",
            "peon:Micro-tarea 2/2: Probar",
            "revision:Revisión: Micro-tarea 2/2: Probar",
            "cierre:Cerrar la corrida",
        ]

    asyncio.run(run())


def test_a_returned_micro_task_goes_back_to_the_peon_with_the_correction(tmp_path):
    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        calls: list[str] = []
        verdicts = [
            '{"approved": false, "correction": "answer() sigue devolviendo 41."}',
            '{"approved": true}',
            '{"approved": true}',
        ]
        worker = AgentKernelWorker(store, _executor(_team(verdicts, calls)), poll_interval=0.01)
        created = _equipo_run(store)
        await _approve_spec(store, worker, created["id"])

        done = await worker.run_until_blocked(created["id"], timeout=5)

        assert done["status"] == "completed"
        assert calls[1:5] == [
            "peon:Micro-tarea 1/2: Cambiar answer",
            "revision:Revisión: Micro-tarea 1/2: Cambiar answer",
            "peon:Micro-tarea 1/2: Cambiar answer · corrección 1",
            "revision:Revisión: Micro-tarea 1/2: Cambiar answer · corrección 1",
        ]
        retry = next(
            task for task in done["tasks"] if task["title"].endswith("corrección 1") and task["agent_id"] == equipo.PEON
        )
        assert "answer() sigue devolviendo 41." in retry["instructions"]
        # La corrección no pide aprobar la spec otra vez.
        assert len(done["approvals"]) == 1

    asyncio.run(run())


def test_the_peon_that_runs_out_of_corrections_fails_the_run_with_the_reason(tmp_path):
    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        calls: list[str] = []
        rejected = '{"approved": false, "correction": "Sigue mal."}'
        verdicts = [rejected] * (equipo.MAX_CORRECTIONS + 1)
        worker = AgentKernelWorker(store, _executor(_team(verdicts, calls)), poll_interval=0.01)
        created = _equipo_run(store)
        await _approve_spec(store, worker, created["id"])

        done = await worker.run_until_blocked(created["id"], timeout=5)

        assert done["status"] == "failed"
        peon_attempts = [call for call in calls if call.startswith("peon:")]
        assert len(peon_attempts) == equipo.MAX_CORRECTIONS + 1
        failed = [task for task in done["tasks"] if task["status"] == "failed"]
        assert "no logró la micro-tarea 1" in failed[0]["error"]
        assert "Sigue mal." in failed[0]["error"]

    asyncio.run(run())


def test_a_spec_without_its_shape_fails_before_anyone_writes(tmp_path):
    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        calls: list[str] = []
        handlers = _team([], calls)
        handlers[equipo.ARQUITECTO] = _replies(calls, "arquitecto", iter(["Un plan en prosa."]))
        worker = AgentKernelWorker(store, _executor(handlers), poll_interval=0.01)
        created = _equipo_run(store)

        done = await worker.run_until_blocked(created["id"], timeout=5)

        assert done["status"] == "failed"
        assert done["approvals"] == []
        assert "no trae un objeto JSON" in done["tasks"][0]["error"]
        assert calls == ["arquitecto:Spec del Arquitecto"]

    asyncio.run(run())


def test_a_finished_task_that_runs_again_does_not_create_a_second_peon(tmp_path):
    """El worker agrega lo que sigue y completa la tarea en dos transacciones.
    Si entre las dos se pierde el lease, la tarea vuelve a correr: lo que sigue
    no se crea otra vez (un segundo Peón haría la micro-tarea dos veces y
    gastaría una corrección)."""
    store = AgentKernelStore(tmp_path / "kernel.db")
    worker = AgentKernelWorker(store, _executor(_team([], [])), poll_interval=0.01)
    created = _equipo_run(store)
    [spec] = created["tasks"]
    context = {"run": created}

    assert worker._equipo_follow_up(context, spec, json.dumps(_SPEC)) is True
    assert worker._equipo_follow_up(context, spec, json.dumps(_SPEC)) is True

    tasks = store.snapshot(created["id"])["tasks"]
    assert [task["agent_id"] for task in tasks if task["id"] != spec["id"]] == [equipo.PEON, equipo.REVIEW]


def test_a_peon_with_its_review_waiting_is_not_a_repeated_follow_up(tmp_path):
    """La revisión cuelga del Peón siempre: eso no es un reintento."""
    store = AgentKernelStore(tmp_path / "kernel.db")
    worker = AgentKernelWorker(store, _executor(_team([], [])), poll_interval=0.01)
    created = _equipo_run(store)
    worker._equipo_follow_up({"run": created}, created["tasks"][0], json.dumps(_SPEC))
    tasks = store.snapshot(created["id"])["tasks"]
    peon = next(task for task in tasks if task["agent_id"] == equipo.PEON)

    assert equipo.already_followed(tasks, peon) is False


@pytest.mark.parametrize("layer", ["_base", "sessions", "tasks", "approvals", "store"])
def test_the_durable_store_does_not_know_the_team(layer: str):
    """El store guarda corridas; qué tareas trae una corrida del Equipo lo decide
    `coding_workflow` (le pasa la spec en `RunCreate.tasks`). Si una capa del
    store importara `equipo`, la regla del Equipo tendría dos dueños."""
    source = (Path(equipo.__file__).parent / f"{layer}.py").read_text(encoding="utf-8")
    imported: set[str] = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.ImportFrom):
            imported.add(node.module or "")
            imported.update(alias.name for alias in node.names)
        elif isinstance(node, ast.Import):
            imported.update(alias.name for alias in node.names)
    assert not {name for name in imported if name.split(".")[-1] == "equipo"}
