"""Una tarea que sigue corriendo no se da por perdida porque el reloj haya saltado.

28/12: la tarea se toma por 90 s y se renueva cada 30. Con la notebook suspendida nadie renueva: al
volver, el plazo estaba vencido, el motor la daba por perdida y arrancaba otra igual desde cero, con
la primera todavía corriendo sobre la misma copia del repo. En ruta, eso es trabajar en bucle.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any

from daimon_host.agent_kernel import AgentKernelStore, LeaseRequest, RunCreate, SessionCreate, TaskCreate
from daimon_host.agent_runtime import AgentExecutionResult, AgentKernelWorker


class _Held:
    """Un ejecutor que cuenta los arranques y no termina hasta que se lo suelta."""

    def __init__(self) -> None:
        self.starts = 0
        self.release = asyncio.Event()

    async def execute(self, context: dict[str, Any]) -> AgentExecutionResult:
        self.starts += 1
        await self.release.wait()
        return AgentExecutionResult(output=f"respuesta {self.starts}", model_id="prueba")


def _ask(store: AgentKernelStore) -> str:
    session = store.create_session(SessionCreate(title="pedido", workspace="/repo"))
    run = store.create_run(
        RunCreate(
            session_id=session["id"],
            objective="¿qué hay?",
            mode="team",
            tasks=[TaskCreate(title="Responder", agent_id="claude-code-answer")],
        )
    )
    return store.start_run(run["id"])["id"]


def _overdue(store: AgentKernelStore) -> None:
    """Lo que deja una hora de suspensión: el plazo de lo que está en marcha quedó atrás."""
    past = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    with store._connect() as conn:
        changed = conn.execute(
            "UPDATE agent_task SET lease_expires_at=? WHERE status IN ('leased','running')", (past,)
        ).rowcount
    assert changed == 1


async def _until(ready, seconds: float = 3.0) -> None:
    for _ in range(int(seconds / 0.01)):
        if ready():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("no llegó a tiempo")


def test_al_volver_de_la_suspension_la_tarea_sigue_y_no_arranca_otra_igual(tmp_path):
    async def run() -> None:
        store, executor = AgentKernelStore(tmp_path / "kernel.db"), _Held()
        worker = AgentKernelWorker(store, executor, poll_interval=0.01)
        run_id = _ask(store)
        await worker.start()
        try:
            await _until(lambda: store.snapshot(run_id)["tasks"][0]["status"] == "running" and executor.starts)
            _overdue(store)
            await asyncio.sleep(0.3)
            assert executor.starts == 1
            assert store.snapshot(run_id)["tasks"][0]["status"] == "running"

            executor.release.set()
            await _until(lambda: store.snapshot(run_id)["status"] == "completed")
            assert store.snapshot(run_id)["tasks"][0]["result"]["output"] == "respuesta 1"
        finally:
            executor.release.set()
            await worker.stop()

    asyncio.run(run())


def test_la_que_ya_no_corre_nadie_se_retoma(tmp_path):
    async def run() -> None:
        store, executor = AgentKernelStore(tmp_path / "kernel.db"), _Held()
        run_id = _ask(store)
        # La había tomado un motor que se cerró de golpe.
        gone = store.lease_next(run_id, LeaseRequest(worker_id="motor-de-antes"))
        store.start_task(gone["id"], "motor-de-antes")
        _overdue(store)
        worker = AgentKernelWorker(store, executor, poll_interval=0.01)
        await worker.start()
        try:
            await _until(lambda: executor.starts == 1)
            executor.release.set()
            await _until(lambda: store.snapshot(run_id)["status"] == "completed")
        finally:
            executor.release.set()
            await worker.stop()

    asyncio.run(run())
