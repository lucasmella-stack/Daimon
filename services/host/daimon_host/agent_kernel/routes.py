"""Router FastAPI del Agent Kernel: REST para comandos y SSE para eventos.

Traduce excepciones del store a HTTP (`KeyError` -> 404, `ValueError` -> 409) y
no contiene reglas de negocio: todo lo durable vive en `AgentKernelStore`.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import time
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse

from ..agents.step_text import light_steps
from ..approval_key import APPROVAL_HEADER, approval_header_ok
from ..paths import data_dir, resolve_data_uri
from . import progress
from .presets import CLAUDE_ANSWER_AGENT, GEMINI_ANSWER_AGENT
from .schemas import (
    ApprovalClaim,
    ApprovalCreate,
    ApprovalFinish,
    ApprovalResolve,
    ArtifactCreate,
    LeaseRequest,
    RunCreate,
    SessionCreate,
    SessionUpdate,
    TaskCreate,
    TaskFailure,
    TaskResult,
)
from .session_prs import SessionPrLookup
from .sessions import SUPERFICIE_OCULTA
from .store import AgentKernelStore

# Un cursor más grande que un entero de SQLite daba OverflowError y un 500 (Schemathesis).
_EVENT_CURSOR = Query(0, ge=0, le=2**63 - 1)


#: El shell reconoce este aviso para ofrecer borrar igual (`?discard_changes=true`).
UNINTEGRATED_CHANGES = "La sesión tiene cambios sin integrar: integralos, o elegí Eliminar otra vez para descartarlos."


def _with_live_work(run: dict[str, Any], queue_ahead: Callable[[str], int]) -> None:
    """Le suma a cada tarea lo que está haciendo ahora (en memoria, ver `agent_runtime.progress`).

    Los pasos de una tarea en marcha van en `steps`; terminada, en `result.steps`. De los dos viaja
    sólo el renglón: lo que salió se pide por tarea (`task_steps`). La que espera su turno dice detrás
    de cuántas está: «preparando…» durante minutos parecía colgado (28/12).
    """
    for task in run.get("tasks") or []:
        task_id = str(task.get("id") or "")
        task["progress"] = progress.get(task_id)
        if run.get("status") == "running" and task.get("status") == "ready":
            ahead = queue_ahead(str(task.get("agent_id") or ""))
            if ahead:
                text = f"En la cola: hay {ahead} {'tarea' if ahead == 1 else 'tareas'} en marcha"
                task["progress"] = {"text": text, "since": time.time()}
        live_steps = progress.steps(task_id)
        if live_steps:
            task["steps"] = light_steps(live_steps)
        result = task.get("result")
        if isinstance(result, dict) and "steps" in result:
            task["result"] = {**result, "steps": light_steps(result["steps"])}


def build_agent_kernel_router(
    store: AgentKernelStore,
    *,
    cancel_run_handler: Callable[[str], Any] | None = None,
    artifact_root: Path | None = None,
    pr_lookup: SessionPrLookup | None = None,
    on_session_deleted: Callable[[dict], Any] | None = None,
    session_has_unintegrated_changes: Callable[[dict], bool] | None = None,
    queue_ahead: Callable[[str], int] = lambda _agent_id: 0,
) -> APIRouter:
    router = APIRouter(prefix="/v1/agent-kernel", tags=["agent-kernel"])

    def call(fn: Callable[[], Any]):
        try:
            return fn()
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc).strip("'")) from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post("/sessions", status_code=201)
    def create_session(request: SessionCreate):
        return call(lambda: store.create_session(request))

    @router.get("/sessions")
    def list_sessions(tenant_id: str = "personal"):
        sessions = store.list_sessions(tenant_id)
        # La PR de cada sesión, de la caché: nunca espera a GitHub (ver `session_prs`).
        if pr_lookup is not None:
            sessions = pr_lookup.annotate(sessions)
        return {"sessions": sessions}

    @router.get("/sessions/{session_id}")
    def get_session(session_id: str):
        result = store.get_session(session_id)
        # La sesión de un correo propuesto no se abre: su superficie oculta es la misma regla que la de sus corridas.
        if not result or result.get("surface") == SUPERFICIE_OCULTA:
            raise HTTPException(status_code=404, detail="session not found")
        result["runs"] = store.list_runs(session_id)
        # La app del teléfono sigue la sesión entera: con lo que hace ahora, como la corrida suelta.
        for run in result["runs"]:
            _with_live_work(run, queue_ahead)
        return result

    @router.patch("/sessions/{session_id}")
    def update_session(session_id: str, request: SessionUpdate):
        return call(
            lambda: store.update_session(
                session_id,
                title=request.title,
                pinned=request.pinned,
                archived=request.archived,
                unread=request.unread,
                order=request.order,
            )
        )

    @router.delete("/sessions/{session_id}", status_code=204)
    def delete_session(session_id: str, discard_changes: bool = False):
        session = store.get_session(session_id)
        # Borrar la sesión se lleva su copia: si guarda cambios sin integrar, primero se avisa.
        if (
            session is not None
            and not discard_changes
            and session_has_unintegrated_changes is not None
            and session_has_unintegrated_changes(session)
        ):
            raise HTTPException(status_code=409, detail=UNINTEGRATED_CHANGES)
        call(lambda: store.delete_session(session_id))
        # La copia de trabajo de la sesión se va con ella (si no, quedaba para siempre).
        if session is not None and on_session_deleted is not None:
            on_session_deleted(session)
        return None

    @router.post("/runs", status_code=201)
    def create_run(request: RunCreate):
        return call(lambda: store.create_run(request))

    @router.get("/runs")
    def list_runs(session_id: str | None = None):
        return {"runs": store.list_runs(session_id)}

    @router.get("/run-summaries")
    def list_run_summaries():
        return {"runs": store.list_run_summaries()}

    @router.get("/runs/{run_id}")
    def get_run(run_id: str):
        # Un correo propuesto trae sus pedidos con el cuerpo del correo: no se muestra por esta vía.
        if store.is_hidden_run(run_id):
            raise HTTPException(status_code=404, detail="run not found")
        snapshot = call(lambda: store.snapshot(run_id))
        _with_live_work(snapshot, queue_ahead)
        return snapshot

    @router.get("/tasks/{task_id}/steps")
    def task_steps(task_id: str):
        """Los pasos de una tarea con todo lo que salió: se piden al abrir uno en el hilo."""
        run_id, saved = call(lambda: store.task_steps(task_id))
        if store.is_hidden_run(run_id):
            raise HTTPException(status_code=404, detail="task not found")
        return {"steps": progress.steps(task_id) or saved}

    @router.post("/runs/{run_id}/tasks", status_code=201)
    def add_task(run_id: str, request: TaskCreate):
        return call(lambda: store.add_task(run_id, request))

    @router.post("/runs/{run_id}/start")
    def start_run(run_id: str):
        return call(lambda: store.start_run(run_id))

    @router.post("/runs/{run_id}/pause")
    def pause_run(run_id: str):
        return call(lambda: store.pause_run(run_id))

    @router.post("/runs/{run_id}/resume")
    def resume_run(run_id: str):
        return call(lambda: store.start_run(run_id))

    @router.post("/runs/{run_id}/cancel")
    async def cancel_run(run_id: str):
        if cancel_run_handler is not None:
            return await cancel_run_handler(run_id)
        return call(lambda: store.cancel_run(run_id))

    @router.post("/runs/{run_id}/lease")
    def lease(run_id: str, request: LeaseRequest):
        return {"task": call(lambda: store.lease_next(run_id, request))}

    @router.post("/tasks/{task_id}/start")
    def start_task(task_id: str, request: LeaseRequest):
        return call(lambda: store.start_task(task_id, request.worker_id))

    @router.post("/tasks/{task_id}/heartbeat")
    def heartbeat_task(task_id: str, request: LeaseRequest):
        return call(lambda: store.heartbeat_task(task_id, request))

    @router.post("/tasks/{task_id}/complete")
    def complete_task(task_id: str, request: TaskResult):
        return call(lambda: store.complete_task(task_id, request))

    @router.post("/tasks/{task_id}/fail")
    def fail_task(task_id: str, request: TaskFailure):
        return call(lambda: store.fail_task(task_id, request))

    @router.post("/tasks/{task_id}/approvals", status_code=201)
    def request_approval(task_id: str, request: ApprovalCreate):
        # La tarea de un correo propuesto no pide aprobaciones por HTTP: la tarjeta caería en la charla del bot.
        # Igual que una tarea inexistente, y antes de escribir nada.
        if store.is_hidden_task(task_id):
            raise HTTPException(status_code=404, detail="task not found")
        return call(lambda: store.request_approval(task_id, request))

    def exige_clave_si_es_externo(approval_id: str, http_request: Request) -> None:
        """Un pedido que sale de la máquina sólo lo toca quien tiene la clave de aprobación.

        Se mira antes de tocar nada: sin la cabecera correcta, el pedido queda como estaba.
        """
        externo = call(lambda: store.is_external_approval(approval_id))
        if externo and not approval_header_ok(http_request.headers.get(APPROVAL_HEADER)):
            raise HTTPException(status_code=403, detail="Esto sólo se aprueba desde la ventana de Daimon.")

    def exige_clave(approval_id: str, http_request: Request) -> None:
        """Aprobar da permiso para actuar, salga o no de la máquina: un agente no se autoriza a sí mismo."""
        call(lambda: store.is_external_approval(approval_id))
        if not approval_header_ok(http_request.headers.get(APPROVAL_HEADER)):
            raise HTTPException(status_code=403, detail="Esto sólo se aprueba desde la ventana de Daimon.")

    def no_se_ve_la_aprobacion(approval_id: str) -> None:
        """Un pedido de correo propuesto no se toca por esta vía: lo decide el bot, con su propia puerta.

        Sin esto, rechazarlo devolvía la fila entera (con el cuerpo) sin pedir clave.
        """
        if store.is_hidden_approval(approval_id):
            raise HTTPException(status_code=404, detail="approval not found")

    @router.patch("/approvals/{approval_id}")
    def resolve_approval(approval_id: str, request: ApprovalResolve, http_request: Request):
        no_se_ve_la_aprobacion(approval_id)
        # Rechazar no autoriza nada: sólo aprobar pide la clave.
        if request.decision == "approved":
            exige_clave(approval_id, http_request)
        return call(lambda: store.resolve_approval(approval_id, request))

    @router.post("/approvals/{approval_id}/claim")
    def claim_approval(approval_id: str, request: ApprovalClaim, http_request: Request):
        """Quien ejecuta un pedido externo aprobado lo reclama: una sola vez."""
        no_se_ve_la_aprobacion(approval_id)
        exige_clave_si_es_externo(approval_id, http_request)
        return call(lambda: store.claim_approval(approval_id, request.payload_hash))

    @router.post("/approvals/{approval_id}/finish")
    def finish_approval(approval_id: str, request: ApprovalFinish, http_request: Request):
        no_se_ve_la_aprobacion(approval_id)
        exige_clave_si_es_externo(approval_id, http_request)
        return call(lambda: store.finish_approval(approval_id, request.outcome))

    @router.post("/runs/{run_id}/artifacts", status_code=201)
    def create_artifact(run_id: str, request: ArtifactCreate):
        return call(lambda: store.create_artifact(run_id, request))

    @router.get("/artifacts/{artifact_id}/content")
    def artifact_content(artifact_id: str):
        artifact = call(lambda: store.get_artifact(artifact_id))
        if store.is_hidden_run(str(artifact.get("run_id") or "")):
            raise HTTPException(status_code=404, detail="artifact not found")
        uri = str(artifact.get("uri") or "")
        if not uri:
            return {"artifact": artifact, "content": None}
        root = (artifact_root or data_dir() / "artifacts").resolve()
        candidate = resolve_data_uri(uri)
        if not candidate.is_relative_to(root):
            raise HTTPException(status_code=403, detail="artifact path is outside runtime")
        try:
            data = candidate.read_bytes()
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail="artifact content not found") from exc
        if len(data) > 2 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="artifact content exceeds 2 MiB")
        expected = str(artifact.get("checksum") or "")
        if expected and hashlib.sha256(data).hexdigest() != expected:
            raise HTTPException(status_code=409, detail="artifact checksum mismatch")
        try:
            content = data.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise HTTPException(status_code=415, detail="artifact is not UTF-8 text") from exc
        return {"artifact": artifact, "content": content}

    @router.get("/events")
    def events(
        after: int = _EVENT_CURSOR,
        run_id: str | None = None,
        limit: int = Query(500, ge=1, le=2000),
    ):
        return {"events": store.events(after, run_id, limit)}

    @router.get("/cli-agents")
    def cli_agents():
        """Los CLIs por suscripción y si están instalados (Cerebro → Modelos)."""
        # Import perezoso: `agent_runtime` importa de este paquete.
        from ..agent_runtime.cli_agents import cli_status

        return {"clis": cli_status()}

    @router.post("/cli-agents/{cli_id}/probe")
    async def probe_cli_agent(cli_id: str):
        """Una llamada mínima al CLI: instalado no quiere decir que conteste (sesión vencida, 24/11)."""
        from ..agent_runtime._base import _default_cli_runner
        from ..agent_runtime.cli_catalog import probe_cli

        try:
            return await probe_cli(cli_id, _default_cli_runner)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc).strip("'")) from exc

    @router.get("/capabilities")
    def capabilities():
        return {
            "agents": [
                {
                    "id": "coordinator",
                    "label": "Coordinador",
                    "capabilities": ["delegate", "plan"],
                },
                {
                    "id": "researcher",
                    "label": "Investigador",
                    "capabilities": ["analyze", "memory:read"],
                },
                {
                    "id": "builder",
                    "label": "Constructor",
                    "capabilities": ["design", "memory:read"],
                },
                {
                    "id": "code",
                    "label": "Código",
                    "capabilities": [
                        "workspace:read",
                        "workspace:write",
                        "terminal:exec",
                    ],
                },
                {
                    "id": "native-coder",
                    "label": "Nativo (multiproveedor)",
                    "capabilities": [
                        "workspace:read",
                        "workspace:write",
                        "terminal:exec",
                    ],
                },
                {
                    "id": "native-reviewer",
                    "label": "Nativo Reviewer (multiproveedor)",
                    "capabilities": ["workspace:read", "terminal:exec"],
                },
                {
                    "id": "native-planner",
                    "label": "Nativo Planificador (multiproveedor)",
                    "capabilities": ["workspace:read", "terminal:exec"],
                },
                {
                    "id": "native-researcher",
                    "label": "Nativo Investigador (multiproveedor)",
                    "capabilities": ["workspace:read", "terminal:exec"],
                },
                {
                    "id": "claude-code",
                    "label": "Claude Code (suscripción)",
                    "capabilities": ["workspace:read", "workspace:write", "terminal:exec"],
                },
                {
                    "id": CLAUDE_ANSWER_AGENT,
                    "label": "Claude Code, sólo lectura (suscripción)",
                    "capabilities": ["workspace:read"],
                },
                {
                    "id": "antigravity",
                    "label": "Gemini (suscripción de Google)",
                    "capabilities": ["workspace:read", "workspace:write", "terminal:exec"],
                },
                {
                    "id": GEMINI_ANSWER_AGENT,
                    "label": "Gemini, sólo lectura (suscripción de Google)",
                    "capabilities": ["workspace:read", "terminal:sandboxed"],
                },
                {
                    "id": "codex",
                    "label": "Codex (suscripción)",
                    "capabilities": [
                        "workspace:read",
                        "workspace:write",
                        "terminal:sandboxed",
                    ],
                },
                {
                    "id": "codex-review",
                    "label": "Codex Reviewer (suscripción)",
                    "capabilities": ["workspace:read", "terminal:sandboxed"],
                },
                {
                    "id": "opencode-qwen-review",
                    "label": "Qwen Reviewer (OpenCode)",
                    "capabilities": ["artifact:read", "review"],
                },
                {
                    "id": "opencode-qwen",
                    "label": "Qwen Writer (OpenCode)",
                    "capabilities": [
                        "workspace:read",
                        "workspace:write",
                        "terminal:exec",
                    ],
                },
                {
                    "id": "browser",
                    "label": "Browser",
                    "capabilities": ["browser:control"],
                },
                {
                    "id": "computer",
                    "label": "Computer",
                    "capabilities": ["computer:control"],
                },
            ],
            "store": "sqlite-wal",
            "transport": {"commands": "rest", "events": "sse"},
        }

    @router.get("/events/stream")
    async def event_stream(after: int = _EVENT_CURSOR, run_id: str | None = None):
        async def generate() -> AsyncIterator[str]:
            cursor = after
            while True:
                events = await asyncio.to_thread(store.events, cursor, run_id, 200)
                if events:
                    for event in events:
                        cursor = event["cursor"]
                        yield f"id: {cursor}\nevent: {event['type']}\ndata: {json.dumps(event)}\n\n"
                else:
                    yield f": heartbeat {cursor}\n\n"
                await asyncio.sleep(1.0)

        return StreamingResponse(
            generate(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    return router
