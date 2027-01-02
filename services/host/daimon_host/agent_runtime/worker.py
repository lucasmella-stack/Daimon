"""Worker de leases: toma tareas del kernel, las ejecuta y commitea el resultado.

El kernel es dueño del estado y del scheduling; esto es sólo un worker. Reclama
tareas por el mismo lease que usará un worker remoto, las mantiene vivas con
heartbeats, pide aprobación para las acciones privilegiadas y commitea
artefactos y resultados por el store. Acá vive también el flag de entorno que
habilita el worker embebido dentro del host.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
import os
import uuid
from collections.abc import Callable
from typing import Any

from ..agent_kernel import (
    AgentKernelStore,
    ApprovalCreate,
    ArtifactCreate,
    LeaseRequest,
    TaskFailure,
    TaskResult,
    equipo,
)
from ..agent_kernel.presets import ANSWER_AGENTS, SUBSCRIPTION_AGENTS
from ..agents.workspace_tools import StepGate
from .executor import AgentTaskExecutor

logger = logging.getLogger(__name__)


_PRIVILEGED_ACTIONS = {
    "code": "workspace:write",
    "browser": "browser:control",
    "computer": "computer:control",
    "claude-code": "workspace:write",
    "antigravity": "workspace:write",
    "codex": "workspace:write",
    "opencode-qwen": "workspace:write",
    "native-coder": "workspace:write",
    equipo.PEON: "workspace:write",
}

# Los que escriben en el worktree: después de cada uno se guarda el diff. Sale de
# la tabla de arriba para que un escritor nuevo no quede sin su diff.
_WRITERS = {agent for agent, action in _PRIVILEGED_ACTIONS.items() if action == "workspace:write"}


# Cada cuánto mira el agente, parado en un paso, si la persona ya contestó.
_STEP_POLL_S = 0.5
_STEP_ARG_CHARS = 4_000


def _plan_from(dependencies: list[dict[str, Any]]) -> str:
    """El plan del planificador (o del programa elegido) o la spec del Arquitecto: lo que la persona aprueba."""
    for dependency in dependencies:
        output = str((dependency.get("result") or {}).get("output") or "")
        # El planificador de Daimon, o el programa elegido armando su propio plan (`presets`).
        if dependency.get("agent_id") == "native-planner" or dependency.get("agent_id") in ANSWER_AGENTS:
            return output
        if dependency.get("agent_id") == equipo.ARQUITECTO:
            # Ya se validó al terminar la spec; acá sólo se vuelve legible.
            return equipo.spec_as_text(equipo.parse_spec(output))
    return ""


def _clip_args(args: dict[str, Any]) -> dict[str, Any]:
    return {key: value[:_STEP_ARG_CHARS] if isinstance(value, str) else value for key, value in args.items()}


def _step_summary(tool: str, args: dict[str, Any]) -> str:
    if tool == "run_command":
        return f"Ejecutar: {args.get('command', '')}"
    if tool == "file_write":
        return f"Escribir {args.get('path', '')} ({len(str(args.get('content', '')))} caracteres)"
    return f"Editar {args.get('path', '')}"


def embedded_worker_enabled() -> bool:
    return os.environ.get("DAIMON_AGENT_WORKER_ENABLED", "").lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


class AgentKernelWorker:
    """Concurrent lease worker shared by local Workbench and future cloud workers."""

    def __init__(
        self,
        store: AgentKernelStore,
        executor: AgentTaskExecutor,
        *,
        concurrency: int = 2,
        subscription_concurrency: int = 4,
        lease_seconds: int = 90,
        poll_interval: float = 0.25,
        worker_name: str = "embedded",
    ) -> None:
        self.store = store
        self.executor = executor
        self.concurrency = max(1, min(concurrency, 16))
        #: Aparte del tope de arriba, que cuida al modelo de esta computadora: con dos pedidos a Claude en
        #: marcha, el tercero esperaba minutos sin necesidad (28/12).
        self.subscription_concurrency = max(1, min(subscription_concurrency, 16))
        self.lease_seconds = max(5, min(lease_seconds, 3600))
        self.poll_interval = max(0.05, poll_interval)
        self.worker_name = worker_name
        self._stop = asyncio.Event()
        self._supervisor: asyncio.Task[None] | None = None
        self._inflight: set[asyncio.Task[None]] = set()
        self._inflight_runs: dict[asyncio.Task[None], str] = {}
        self._inflight_leased: dict[asyncio.Task[None], dict[str, Any]] = {}
        #: Aviso de que una tarea de esa corrida terminó (el flujo de programar suelta la copia intacta).
        self.on_task_settled: Callable[[str], Any] | None = None

    async def start(self) -> None:
        if self._supervisor is None or self._supervisor.done():
            self._stop.clear()
            self._supervisor = asyncio.create_task(self.run_forever(), name="daimon-agent-worker")

    async def stop(self) -> None:
        self._stop.set()
        if self._supervisor is not None:
            await self._supervisor
        for task in self._inflight:
            task.cancel()
        if self._inflight:
            await asyncio.gather(*self._inflight, return_exceptions=True)
        self._inflight.clear()
        self._inflight_runs.clear()
        self._inflight_leased.clear()

    @property
    def busy(self) -> bool:
        """Hay alguna tarea corriendo ahora."""
        return any(not task.done() for task in self._inflight_runs)

    def queue_ahead(self, agent_id: str) -> int:
        """Cuántas tareas en marcha ocupan todos los lugares de `agent_id`; 0 si hay lugar para él."""
        subscription = agent_id in SUBSCRIPTION_AGENTS
        # Se pregunta también desde otros hilos (las rutas): la copia se saca de una vez.
        inflight = list(self._inflight_leased.values())
        running = sum((leased["agent_id"] in SUBSCRIPTION_AGENTS) == subscription for leased in inflight)
        return running if running >= (self.subscription_concurrency if subscription else self.concurrency) else 0

    def is_run_inflight(self, run_id: str) -> bool:
        return any(assigned == run_id and not task.done() for task, assigned in self._inflight_runs.items())

    async def cancel_run(self, run_id: str) -> dict[str, Any]:
        snapshot = await asyncio.to_thread(self.store.cancel_run, run_id)
        tasks = [task for task, assigned in self._inflight_runs.items() if assigned == run_id and not task.done()]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        for task in tasks:
            self._inflight.discard(task)
            self._inflight_runs.pop(task, None)
            self._inflight_leased.pop(task, None)
        return snapshot

    async def run_forever(self) -> None:
        while not self._stop.is_set():
            run_ids = await asyncio.to_thread(self.store.active_run_ids)
            progressed = await self._tick(run_ids)
            if not progressed:
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(self._stop.wait(), timeout=self.poll_interval)

    async def run_until_blocked(self, run_id: str, *, timeout: float = 10.0) -> dict[str, Any]:
        """Test/CLI seam: process one run until terminal or human input is needed."""

        async def drain() -> dict[str, Any]:
            while True:
                snapshot = await asyncio.to_thread(self.store.snapshot, run_id)
                if snapshot["status"] in {
                    "completed",
                    "failed",
                    "cancelled",
                    "paused",
                    "waiting_approval",
                }:
                    return snapshot
                progressed = await self._tick([run_id])
                if not progressed:
                    await asyncio.sleep(self.poll_interval)

        return await asyncio.wait_for(drain(), timeout=timeout)

    async def _tick(self, run_ids: list[str]) -> bool:
        progressed = False
        done = {task for task in self._inflight if task.done()}
        if done:
            self._inflight.difference_update(done)
            settled = {self._inflight_runs.pop(task, None) for task in done}
            for task in done:
                self._inflight_leased.pop(task, None)
            await asyncio.gather(*done, return_exceptions=True)
            if self.on_task_settled is not None:
                for run_id in settled - {None}:
                    try:
                        await asyncio.to_thread(self.on_task_settled, run_id)
                    except Exception:  # noqa: BLE001 — un aviso roto no frena al worker
                        logging.getLogger(__name__).exception("on_task_settled falló para %s", run_id)
            progressed = True

        while run_ids and len(self._inflight) < self.concurrency + self.subscription_concurrency:
            leased = None
            worker_id = f"{self.worker_name}-{uuid.uuid4().hex[:12]}"
            alive = {inflight["id"] for inflight in self._inflight_leased.values()}
            for run_id in run_ids:
                try:
                    leased = await asyncio.to_thread(
                        self.store.lease_next,
                        run_id,
                        LeaseRequest(
                            worker_id=worker_id,
                            lease_seconds=self.lease_seconds,
                        ),
                        lambda agent_id: not self.queue_ahead(agent_id),
                        alive,
                    )
                except ValueError:
                    leased = None
                if leased is not None:
                    break
            if leased is None:
                break
            task = asyncio.create_task(
                self._execute_leased(leased, worker_id),
                name=f"agent-task-{leased['id']}",
            )
            self._inflight.add(task)
            self._inflight_runs[task] = leased["run_id"]
            self._inflight_leased[task] = leased
            progressed = True
        return progressed

    def _pending_gate(self, task: dict[str, Any]) -> ApprovalCreate | None:
        """El permiso que falta antes de ejecutar la tarea, según el modo de la corrida."""
        action_type = _PRIVILEGED_ACTIONS.get(task["agent_id"])
        if action_type is None:
            return None
        context = self.store.task_execution_context(task["id"])
        run_mode = (context["run"].get("policy") or {}).get("run_mode")
        payload: dict[str, Any] = {"task_id": task["id"], "agent_id": task["agent_id"]}
        rationale = f"El agente {task['agent_id']} necesita {action_type} para ejecutar la tarea {task['title']!r}."
        if action_type == "workspace:write":
            if run_mode in {"auto", "manual"}:
                # Auto no pregunta; Manual pregunta paso a paso dentro de la tarea.
                return None
            if run_mode == "plan":
                action_type = "plan:approve"
                team = (context["run"].get("policy") or {}).get("team")
                # En el Equipo, la spec se aprueba una vez y cubre todas las micro-tareas.
                if team == equipo.TEAM and self.store.approved_in_run(task["run_id"], action_type):
                    return None
                payload["plan"] = _plan_from(context["dependencies"])
                rationale = "Revisá el plan antes de que el equipo toque el repositorio."
        if self.store.approved_for_task(task["id"], action_type):
            return None
        return ApprovalCreate(action_type=action_type, rationale=rationale, payload=payload)

    def _step_gate(self, task: dict[str, Any]) -> StepGate:
        """Modo Manual: cada escritura o comando espera a que la persona diga que sí."""

        async def ask(tool: str, args: dict[str, Any]) -> str | None:
            # El INSERT corre en otro hilo y termina aunque cancelen la espera:
            # por eso se guarda la tarea, para retirar el pedido igual.
            requested = asyncio.ensure_future(
                asyncio.to_thread(
                    self.store.request_step_approval,
                    task["id"],
                    ApprovalCreate(
                        action_type=f"step:{tool}",
                        rationale=_step_summary(tool, args),
                        payload={"task_id": task["id"], "tool": tool, "args": _clip_args(args)},
                    ),
                )
            )
            try:
                approval = await asyncio.shield(requested)
                while True:
                    status = await asyncio.to_thread(self.store.approval_status, approval["id"])
                    if status == "approved":
                        return None
                    if status != "pending":
                        return (
                            "la persona rechazó este paso. No lo repitas igual: proponé "
                            "otra forma o cerrá explicando qué quedó sin hacer."
                        )
                    await asyncio.sleep(_STEP_POLL_S)
            except asyncio.CancelledError:
                # Cancelada la corrida, el pedido no puede quedar aprobable.
                approval = await requested
                await asyncio.to_thread(self.store.withdraw_step_approval, approval["id"])
                raise

        return ask

    async def _execute_leased(self, task: dict[str, Any], worker_id: str) -> None:
        gate = await asyncio.to_thread(self._pending_gate, task)
        if gate is not None:
            await asyncio.to_thread(self.store.request_approval, task["id"], gate)
            return

        done = asyncio.Event()
        lease_lost = asyncio.Event()
        heartbeat: asyncio.Task[None] | None = None
        try:
            await asyncio.to_thread(self.store.start_task, task["id"], worker_id)
            context = await asyncio.to_thread(self.store.task_execution_context, task["id"])
            if (context["run"].get("policy") or {}).get("run_mode") == "manual":
                context["step_gate"] = self._step_gate(task)
            heartbeat = asyncio.create_task(self._heartbeat(task["id"], worker_id, done, lease_lost))
            result = await self.executor.execute(context)
            done.set()
            if heartbeat is not None:
                await heartbeat
            if lease_lost.is_set():
                return
            # A sibling failure, pause or cancellation may have revoked this
            # lease while the model was returning. Revalidate immediately so a
            # stale worker cannot publish into a terminal run.
            try:
                await asyncio.to_thread(
                    self.store.heartbeat_task,
                    task["id"],
                    LeaseRequest(worker_id=worker_id, lease_seconds=self.lease_seconds),
                )
            except (KeyError, ValueError):
                return
            checksum = hashlib.sha256(result.output.encode()).hexdigest()
            await asyncio.to_thread(
                self.store.create_artifact,
                task["run_id"],
                ArtifactCreate(
                    task_id=task["id"],
                    agent_id=task["agent_id"],
                    kind="agent-output",
                    name=task["title"],
                    checksum=checksum,
                    metadata={
                        "model": result.model_id,
                        "prompt_tokens": result.prompt_tokens,
                        "completion_tokens": result.completion_tokens,
                        # Los pasos van una sola vez, con el resultado de la tarea: acá viajarían dos veces.
                        **{key: value for key, value in result.metadata.items() if key != "steps"},
                    },
                ),
            )
            if task["agent_id"] in _WRITERS:
                diff_artifact = await asyncio.to_thread(self.executor.workspace_diff_artifact, context)
                if diff_artifact is not None:
                    await asyncio.to_thread(
                        self.store.create_artifact,
                        task["run_id"],
                        diff_artifact,
                    )
            # El Equipo agrega lo que sigue ANTES de completar: si no, la corrida
            # se quedaría sin tareas pendientes y se cerraría sola.
            if await asyncio.to_thread(self._equipo_follow_up, context, task, result.output):
                context["is_terminal_node"] = False
            await asyncio.to_thread(
                self.store.complete_task,
                task["id"],
                TaskResult(
                    worker_id=worker_id,
                    result={
                        "output": result.output,
                        "model": result.model_id,
                        "usage": {
                            "prompt_tokens": result.prompt_tokens,
                            "completion_tokens": result.completion_tokens,
                        },
                        **result.metadata,
                    },
                ),
            )
            self.executor.remember_terminal_result(context, result)
        except asyncio.CancelledError as exc:
            done.set()
            self._keep_steps(task["id"], exc)
            raise
        except Exception as exc:  # noqa: BLE001 - failure must become durable
            done.set()
            if heartbeat is not None:
                await heartbeat
            try:
                await asyncio.to_thread(
                    self.store.fail_task,
                    task["id"],
                    TaskFailure(worker_id=worker_id, error=str(exc)[:10000]),
                )
            except (KeyError, ValueError):
                # Pause/cancel/recovery can revoke a lease while execution ends.
                logger.debug("task lease was revoked before failure commit")
            self._keep_steps(task["id"], exc)

    def _keep_steps(self, task_id: str, exc: BaseException) -> None:
        """Lo que la tarea alcanzó a hacer antes de fallar o de que la cortaran, para el hilo.

        Es donde más hace falta verlo. Si no se puede guardar, la tarea queda como estaba.
        """
        steps = getattr(exc, "daimon_steps", None)
        if not steps:
            return
        try:
            self.store.keep_task_steps(task_id, steps)
        except Exception:  # noqa: BLE001 - es para la pantalla, no para el trabajo
            logger.warning("no se pudieron guardar los pasos de la tarea %s", task_id, exc_info=True)

    def _equipo_follow_up(self, context: dict[str, Any], task: dict[str, Any], output: str) -> bool:
        """Crea la micro-tarea siguiente, el reintento o el cierre del Equipo.

        Returns:
            True si la tarea tiene lo que sigue: recién agregado, o ya creado
            por una ejecución anterior de la misma tarea (ver
            `equipo.already_followed`), que no se duplica.

        Raises:
            equipo.EquipoError: Spec o veredicto inválidos, o el Peón agotó las
                correcciones. La tarea que terminó falla con ese motivo.
        """
        if (context["run"].get("policy") or {}).get("team") != equipo.TEAM:
            return False
        tasks = self.store.snapshot(task["run_id"])["tasks"]
        if equipo.already_followed(tasks, task):
            logger.warning("equipo: la tarea %s ya tenía lo que sigue; no se crea otra vez", task["id"])
            return True
        step = equipo.next_step(tasks, task, output)
        if step is None:
            return False
        peon_id: str | None = None
        created_any = False
        for follow in equipo.follow_up(step, task["id"]):
            if equipo.PEON_PLACEHOLDER in follow.depends_on:
                if peon_id is None:
                    raise equipo.EquipoError("la revisión no tiene un Peón al que revisar")
                follow = follow.model_copy(update={"depends_on": [peon_id]})
            created = self.store.add_task(task["run_id"], follow)
            created_any = True
            if follow.agent_id == equipo.PEON:
                peon_id = created["id"]
        return created_any

    async def _heartbeat(
        self,
        task_id: str,
        worker_id: str,
        done: asyncio.Event,
        lease_lost: asyncio.Event,
    ) -> None:
        interval = max(1.0, self.lease_seconds / 3)
        while not done.is_set():
            try:
                await asyncio.wait_for(done.wait(), timeout=interval)
                return
            except TimeoutError:
                pass  # pasó el rato y la tarea sigue: toca avisar que está viva
            try:
                await asyncio.to_thread(
                    self.store.heartbeat_task,
                    task_id,
                    LeaseRequest(worker_id=worker_id, lease_seconds=self.lease_seconds),
                )
            except (KeyError, ValueError):
                lease_lost.set()
                return
