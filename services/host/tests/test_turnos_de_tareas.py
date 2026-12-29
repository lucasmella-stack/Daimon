"""Cuántas tareas corren a la vez y qué se le dice a la que espera su turno.

28/12: con dos pedidos en marcha, el tercero decía «preparando…» hasta que terminaba otro, que con
Claude son minutos: parecía colgado. El tope de dos cuida al modelo de esta computadora; Claude,
Gemini y Codex piensan en la nube y ocupan unos 80 MB cada uno.
"""

from __future__ import annotations

import asyncio
from collections import Counter
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.agent_kernel import AgentKernelStore, RunCreate, SessionCreate, TaskCreate
from daimon_host.agent_kernel.routes import build_agent_kernel_router
from daimon_host.agent_runtime import AgentExecutionResult, AgentKernelWorker


class _Held:
    """Un ejecutor que anota quién entró y no termina hasta que se lo suelta."""

    def __init__(self) -> None:
        self.running: Counter[str] = Counter()
        self.release = asyncio.Event()

    async def execute(self, context: dict[str, Any]) -> AgentExecutionResult:
        agent = context["task"]["agent_id"]
        self.running[agent] += 1
        try:
            await self.release.wait()
        finally:
            self.running[agent] -= 1
        return AgentExecutionResult(output="listo", model_id="prueba")


def _ask(store: AgentKernelStore, agent: str) -> str:
    """Un pedido suelto, en su propia sesión, que contesta `agent`."""
    session = store.create_session(SessionCreate(title=agent, workspace="/repo"))
    run = store.create_run(
        RunCreate(
            session_id=session["id"],
            objective="¿qué hay?",
            mode="team",
            tasks=[TaskCreate(title="Responder", agent_id=agent)],
        )
    )
    return store.start_run(run["id"])["id"]


def _live_text(store: AgentKernelStore, worker: AgentKernelWorker, run_id: str) -> str | None:
    app = FastAPI()
    app.include_router(build_agent_kernel_router(store, queue_ahead=worker.queue_ahead))
    task = TestClient(app).get(f"/v1/agent-kernel/runs/{run_id}").json()["tasks"][0]
    return (task["progress"] or {}).get("text")


async def _settle(executor: _Held, expected: dict[str, int]) -> None:
    """Espera a que corran `expected` y se queda un rato más, por si entraba alguna de más."""
    for _ in range(300):
        if +executor.running == Counter(expected):
            break
        await asyncio.sleep(0.01)
    await asyncio.sleep(0.15)
    assert +executor.running == Counter(expected)


@pytest.mark.parametrize("agent", ["claude-code-answer", "antigravity-answer", "codex-review"])
def test_una_suscripcion_no_espera_detras_de_dos(tmp_path, agent):
    async def run() -> None:
        store, executor = AgentKernelStore(tmp_path / "kernel.db"), _Held()
        worker = AgentKernelWorker(store, executor, concurrency=2, poll_interval=0.01)
        runs = [_ask(store, agent) for _ in range(5)]
        await worker.start()
        try:
            await _settle(executor, {agent: 4})
            assert _live_text(store, worker, runs[4]) == "En la cola: hay 4 tareas en marcha"
            assert _live_text(store, worker, runs[0]) is None  # la que ya corre no espera a nadie
            executor.release.set()
            for _ in range(1000):  # el ejecutor termina antes de que quede anotado: en un disco lento se nota
                status = {store.snapshot(run_id)["status"] for run_id in runs}
                if status == {"completed"}:
                    break
                await asyncio.sleep(0.01)
            assert status == {"completed"}
        finally:
            await worker.stop()

    asyncio.run(run())


def test_el_modelo_de_esta_computadora_sigue_de_a_dos_y_no_frena_a_claude(tmp_path):
    async def run() -> None:
        store, executor = AgentKernelStore(tmp_path / "kernel.db"), _Held()
        worker = AgentKernelWorker(store, executor, concurrency=2, poll_interval=0.01)
        local = [_ask(store, "researcher") for _ in range(3)]
        claude = _ask(store, "claude-code-answer")
        await worker.start()
        try:
            await _settle(executor, {"researcher": 2, "claude-code-answer": 1})
            assert _live_text(store, worker, local[2]) == "En la cola: hay 2 tareas en marcha"
            assert _live_text(store, worker, claude) is None
        finally:
            executor.release.set()
            await worker.stop()

    asyncio.run(run())


def test_con_lugar_no_se_dice_que_espera(tmp_path):
    """La que recién entró y todavía nadie tomó no está en la cola de nadie."""

    async def run() -> None:
        store, executor = AgentKernelStore(tmp_path / "kernel.db"), _Held()
        worker = AgentKernelWorker(store, executor, concurrency=2, poll_interval=0.01)
        assert _live_text(store, worker, _ask(store, "claude-code-answer")) is None

    asyncio.run(run())


def test_en_pausa_no_se_dice_que_espera_su_turno(tmp_path):
    async def run() -> None:
        store, executor = AgentKernelStore(tmp_path / "kernel.db"), _Held()
        worker = AgentKernelWorker(store, executor, concurrency=1, poll_interval=0.01)
        _ask(store, "researcher")
        await worker.start()
        try:
            await _settle(executor, {"researcher": 1})
            waiting = _ask(store, "researcher")
            assert _live_text(store, worker, waiting) == "En la cola: hay 1 tarea en marcha"
            store.pause_run(waiting)
            assert _live_text(store, worker, waiting) is None
        finally:
            executor.release.set()
            await worker.stop()

    asyncio.run(run())


def test_cancelar_una_le_deja_el_lugar_a_la_que_esperaba(tmp_path):
    async def run() -> None:
        store, executor = AgentKernelStore(tmp_path / "kernel.db"), _Held()
        worker = AgentKernelWorker(store, executor, concurrency=1, poll_interval=0.01)
        first, second = _ask(store, "researcher"), _ask(store, "local-helper")
        await worker.start()
        try:
            await _settle(executor, {"researcher": 1})
            await worker.cancel_run(first)
            await _settle(executor, {"local-helper": 1})
            await worker.cancel_run(second)
            assert worker.queue_ahead("researcher") == 0
        finally:
            await worker.stop()

    asyncio.run(run())


def test_la_app_de_verdad_dice_que_espera(client):
    """El host entero, con sus rutas: el aviso sale del mismo motor que toma las tareas."""
    worker = client.app.state.agent_worker
    session = client.post("/v1/agent-kernel/sessions", json={"title": "x", "surface": "editor"}).json()
    run = client.post(
        "/v1/agent-kernel/runs",
        json={
            "session_id": session["id"],
            "objective": "x",
            "mode": "team",
            "tasks": [{"title": "Responder", "agent_id": "claude-code-answer"}],
        },
    ).json()
    client.post(f"/v1/agent-kernel/runs/{run['id']}/start")
    seen = lambda: client.get(f"/v1/agent-kernel/runs/{run['id']}").json()["tasks"][0]["progress"]  # noqa: E731
    assert seen() is None
    held = {"id": "task_x", "agent_id": "claude-code"}
    worker._inflight_leased.update({object(): held for _ in range(worker.subscription_concurrency)})
    assert seen()["text"] == "En la cola: hay 4 tareas en marcha"
