"""Tareas, leases y control del run: el DAG tal como lo ven los workers.

Hereda de `_SessionsRunsMixin` (no es una mezcla lateral) porque el ciclo de
vida de las tareas cierra runs vía `snapshot`: la dirección de la dependencia es
tareas -> runs, y la cadena de herencia la deja explícita.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable, Collection
from datetime import UTC, datetime, timedelta
from typing import Any

from ._base import _new_id, _now
from .schemas import LeaseRequest, TaskCreate, TaskFailure, TaskResult
from .sessions import SUPERFICIE_OCULTA, _SessionsRunsMixin


class _TasksLeasesMixin(_SessionsRunsMixin):
    """Alta de tareas, arranque/pausa/cancelación del run y protocolo de lease."""

    def task_execution_context(self, task_id: str) -> dict[str, Any]:
        """Return a leased task with run, session and dependency results."""
        with self._connect() as conn:
            task = self._decode(conn.execute("SELECT * FROM agent_task WHERE id=?", (task_id,)).fetchone())
            if not task:
                raise KeyError("task not found")
            run = self._decode(conn.execute("SELECT * FROM agent_run WHERE id=?", (task["run_id"],)).fetchone())
            if not run:
                raise KeyError("run not found")
            session = self._decode(
                conn.execute("SELECT * FROM agent_session WHERE id=?", (run["session_id"],)).fetchone()
            )
            dependencies: list[dict[str, Any]] = []
            for dependency_id in task["depends"]:
                dependency = self._decode(
                    conn.execute(
                        "SELECT * FROM agent_task WHERE id=? AND run_id=?",
                        (dependency_id, run["id"]),
                    ).fetchone()
                )
                if dependency:
                    # Los pasos son para la pantalla: lo que recibe la tarea siguiente no cambia.
                    if isinstance(dependency.get("result"), dict):
                        dependency["result"].pop("steps", None)
                    dependencies.append(dependency)
            dependency_rows = conn.execute(
                "SELECT depends_json FROM agent_task WHERE run_id=?", (run["id"],)
            ).fetchall()
            has_dependents = any(task_id in json.loads(row[0]) for row in dependency_rows)
            return {
                "task": task,
                "run": run,
                "session": session,
                "dependencies": dependencies,
                "is_terminal_node": not has_dependents,
            }

    def approved_for_task(self, task_id: str, action_type: str) -> bool:
        with self._connect() as conn:
            return bool(
                conn.execute(
                    "SELECT 1 FROM agent_approval WHERE task_id=? AND action_type=? "
                    # Una aprobación externa vencida ya no cubre nada.
                    "AND status='approved' AND (expires_at IS NULL OR expires_at > ?) LIMIT 1",
                    (task_id, action_type, _now()),
                ).fetchone()
            )

    def approved_in_run(self, run_id: str, action_type: str) -> bool:
        """Si la persona ya aprobó `action_type` en alguna tarea de la corrida.

        El Equipo pide aprobar la spec una sola vez: esa aprobación cubre las
        escrituras de todas las micro-tareas del Peón, que se crean después.
        """
        with self._connect() as conn:
            return bool(
                conn.execute(
                    "SELECT 1 FROM agent_approval WHERE run_id=? AND action_type=? AND status='approved' LIMIT 1",
                    (run_id, action_type),
                ).fetchone()
            )

    def add_task(self, run_id: str, request: TaskCreate) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            run = conn.execute("SELECT tenant_id,status,surface FROM agent_run WHERE id=?", (run_id,)).fetchone()
            if not run:
                raise KeyError("run not found")
            if run[2] == SUPERFICIE_OCULTA:
                raise ValueError("esta corrida no se ejecuta: el correo se aprueba o se descarta")
            if run[1] in {"completed", "failed", "cancelled"}:
                raise ValueError("cannot add a task to a terminal run")
            known = {row[0] for row in conn.execute("SELECT id FROM agent_task WHERE run_id=?", (run_id,)).fetchall()}
            if any(dependency not in known for dependency in request.depends_on):
                raise ValueError("task depends on an unknown task")
            if request.parent_id and request.parent_id not in known:
                raise ValueError("task parent belongs to another run or does not exist")
            completed = {
                row[0]
                for row in conn.execute(
                    "SELECT id FROM agent_task WHERE run_id=? AND status='completed'",
                    (run_id,),
                ).fetchall()
            }
            status = "ready" if set(request.depends_on).issubset(completed) else "blocked"
            task_id, now = _new_id("task"), _now()
            conn.execute(
                "INSERT INTO agent_task VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    task_id,
                    run_id,
                    run[0],
                    request.parent_id,
                    request.title,
                    request.instructions,
                    request.agent_id,
                    status,
                    json.dumps(request.depends_on),
                    json.dumps(request.write_scopes),
                    int(request.mandatory),
                    None,
                    None,
                    None,
                    None,
                    now,
                    now,
                    1,
                ),
            )
            self._event(
                conn,
                run_id,
                task_id,
                "task.created",
                {"status": status, "agent_id": request.agent_id},
            )
            if status == "ready":
                self._event(conn, run_id, task_id, "task.ready")
            return self._decode(conn.execute("SELECT * FROM agent_task WHERE id=?", (task_id,)).fetchone()) or {}

    def start_run(self, run_id: str) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT status,surface FROM agent_run WHERE id=?", (run_id,)).fetchone()
            if not row:
                raise KeyError("run not found")
            # Un correo propuesto sólo se aprueba: arrancarlo lo daría al worker con su tarea.
            if row[1] == SUPERFICIE_OCULTA:
                raise ValueError("esta corrida no se ejecuta: el correo se aprueba o se descarta")
            if row[0] in {"queued", "paused"}:
                conn.execute(
                    "UPDATE agent_run SET status='running',updated_at=?,version=version+1 WHERE id=?",
                    (_now(), run_id),
                )
                self._event(conn, run_id, run_id, "run.started")
            return self.snapshot(run_id, conn=conn)

    def pause_run(self, run_id: str) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT status FROM agent_run WHERE id=?", (run_id,)).fetchone()
            if not row:
                raise KeyError("run not found")
            if row[0] in {"completed", "failed", "cancelled"}:
                return self.snapshot(run_id, conn=conn)
            now = _now()
            conn.execute(
                "UPDATE agent_run SET status='paused',updated_at=?,version=version+1 WHERE id=?",
                (now, run_id),
            )
            conn.execute(
                "UPDATE agent_task SET status='ready',lease_owner=NULL,lease_expires_at=NULL,"
                "updated_at=?,version=version+1 WHERE run_id=? AND status IN ('leased','running')",
                (now, run_id),
            )
            self._event(conn, run_id, run_id, "run.paused")
            return self.snapshot(run_id, conn=conn)

    def _recover_expired(self, conn: sqlite3.Connection, run_id: str, alive: Collection[str]) -> None:
        expired = conn.execute(
            "SELECT id FROM agent_task WHERE run_id=? AND status IN ('leased','running') "
            "AND lease_expires_at IS NOT NULL AND lease_expires_at < ?",
            (run_id, _now()),
        ).fetchall()
        for row in expired:
            if row[0] in alive:
                continue
            conn.execute(
                "UPDATE agent_task SET status='ready',lease_owner=NULL,lease_expires_at=NULL,"
                "updated_at=?,version=version+1 WHERE id=?",
                (_now(), row[0]),
            )
            self._event(conn, run_id, row[0], "task.ready", {"reason": "lease_expired"})

    def lease_next(
        self,
        run_id: str,
        request: LeaseRequest,
        has_room: Callable[[str], bool] = lambda _agent_id: True,
        alive: Collection[str] = (),
    ) -> dict[str, Any] | None:
        """Toma la próxima tarea lista de la corrida, de las que `has_room` deja entrar (por agente).

        `alive` son las que quien pide sigue corriendo: con el plazo vencido no se dan por perdidas.
        Al volver de una suspensión el reloj salta y vencen todas de golpe.
        """
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            run = conn.execute("SELECT status,surface FROM agent_run WHERE id=?", (run_id,)).fetchone()
            if not run:
                raise KeyError("run not found")
            if run[1] == SUPERFICIE_OCULTA:
                raise ValueError("esta corrida no se ejecuta: el correo se aprueba o se descarta")
            if run[0] != "running":
                raise ValueError("run must be running before a worker can lease tasks")
            self._recover_expired(conn, run_id, alive)
            rows = conn.execute(
                "SELECT * FROM agent_task WHERE run_id=? AND status='ready' ORDER BY created_at",
                (run_id,),
            ).fetchall()
            active_scopes: set[str] = set()
            for active in conn.execute(
                "SELECT write_scopes_json FROM agent_task WHERE run_id=? AND status IN ('leased','running')",
                (run_id,),
            ).fetchall():
                active_scopes.update(json.loads(active[0]))
            selected = next(
                (
                    row
                    for row in rows
                    if has_room(row["agent_id"])
                    and not active_scopes.intersection(json.loads(row["write_scopes_json"]))
                ),
                None,
            )
            if selected is None:
                return None
            expires = (datetime.now(UTC) + timedelta(seconds=request.lease_seconds)).isoformat()
            conn.execute(
                "UPDATE agent_task SET status='leased',lease_owner=?,lease_expires_at=?,updated_at=?,"
                "version=version+1 WHERE id=? AND status='ready'",
                (request.worker_id, expires, _now(), selected["id"]),
            )
            self._event(
                conn,
                run_id,
                selected["id"],
                "task.assigned",
                {"worker_id": request.worker_id},
            )
            return self._decode(conn.execute("SELECT * FROM agent_task WHERE id=?", (selected["id"],)).fetchone())

    def heartbeat_task(self, task_id: str, request: LeaseRequest) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT status,lease_owner FROM agent_task WHERE id=?", (task_id,)).fetchone()
            if not row:
                raise KeyError("task not found")
            if row[0] not in {"leased", "running"} or row[1] != request.worker_id:
                raise ValueError("task is not leased by this worker")
            expires = (datetime.now(UTC) + timedelta(seconds=request.lease_seconds)).isoformat()
            conn.execute(
                "UPDATE agent_task SET lease_expires_at=?,updated_at=?,version=version+1 WHERE id=?",
                (expires, _now(), task_id),
            )
            return self._decode(conn.execute("SELECT * FROM agent_task WHERE id=?", (task_id,)).fetchone()) or {}

    def start_task(self, task_id: str, worker_id: str) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT run_id,status,lease_owner FROM agent_task WHERE id=?",
                (task_id,),
            ).fetchone()
            if not row:
                raise KeyError("task not found")
            if row[1] == "running" and row[2] == worker_id:
                return self._decode(conn.execute("SELECT * FROM agent_task WHERE id=?", (task_id,)).fetchone()) or {}
            if row[1] != "leased" or row[2] != worker_id:
                raise ValueError("task is not leased by this worker")
            conn.execute(
                "UPDATE agent_task SET status='running',updated_at=?,version=version+1 WHERE id=?",
                (_now(), task_id),
            )
            self._event(conn, row[0], task_id, "task.started", {"worker_id": worker_id})
            return self._decode(conn.execute("SELECT * FROM agent_task WHERE id=?", (task_id,)).fetchone()) or {}

    def _refresh_dependents(self, conn: sqlite3.Connection, run_id: str) -> None:
        completed = {
            row[0]
            for row in conn.execute(
                "SELECT id FROM agent_task WHERE run_id=? AND status='completed'",
                (run_id,),
            ).fetchall()
        }
        for row in conn.execute(
            "SELECT id,depends_json FROM agent_task WHERE run_id=? AND status='blocked'",
            (run_id,),
        ).fetchall():
            if set(json.loads(row[1])).issubset(completed):
                conn.execute(
                    "UPDATE agent_task SET status='ready',updated_at=?,version=version+1 WHERE id=?",
                    (_now(), row[0]),
                )
                self._event(conn, run_id, row[0], "task.ready")

    def complete_task(self, task_id: str, request: TaskResult) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT run_id,status,lease_owner FROM agent_task WHERE id=?",
                (task_id,),
            ).fetchone()
            if not row:
                raise KeyError("task not found")
            if row[1] == "completed":
                return self.snapshot(row[0], conn=conn)
            if row[1] not in {"leased", "running"} or row[2] != request.worker_id:
                raise ValueError("task is not owned by this worker")
            conn.execute(
                "UPDATE agent_task SET status='completed',result_json=?,lease_owner=NULL,lease_expires_at=NULL,"
                "updated_at=?,version=version+1 WHERE id=?",
                (json.dumps(request.result), _now(), task_id),
            )
            self._event(
                conn,
                row[0],
                task_id,
                "task.completed",
                {"worker_id": request.worker_id},
            )
            self._refresh_dependents(conn, row[0])
            pending = conn.execute(
                "SELECT COUNT(*) FROM agent_task WHERE run_id=? AND mandatory=1 AND status!='completed'",
                (row[0],),
            ).fetchone()[0]
            if pending == 0:
                conn.execute(
                    "UPDATE agent_task SET status='cancelled',lease_owner=NULL,"
                    "lease_expires_at=NULL,updated_at=?,version=version+1 "
                    "WHERE run_id=? AND mandatory=0 AND status NOT IN "
                    "('completed','failed','cancelled')",
                    (_now(), row[0]),
                )
                conn.execute(
                    "UPDATE agent_run SET status='completed',updated_at=?,version=version+1 WHERE id=?",
                    (_now(), row[0]),
                )
                self._event(conn, row[0], row[0], "run.completed")
            return self.snapshot(row[0], conn=conn)

    def task_steps(self, task_id: str) -> tuple[str, list[dict[str, Any]]]:
        """La corrida de una tarea y los pasos que quedaron guardados con su resultado."""
        with self._connect() as conn:
            row = conn.execute("SELECT run_id,result_json FROM agent_task WHERE id=?", (task_id,)).fetchone()
        if row is None:
            raise KeyError("task not found")
        try:
            result = json.loads(row[1]) if row[1] else {}
        except json.JSONDecodeError:
            result = {}
        steps = result.get("steps") if isinstance(result, dict) else None
        return row[0], [step for step in steps if isinstance(step, dict)] if isinstance(steps, list) else []

    def keep_task_steps(self, task_id: str, steps: list[dict[str, Any]]) -> None:
        """Guarda los pasos de una tarea que no llegó a un resultado (falló o la cortaron).

        Sólo si no tiene resultado: el de una tarea completada ya trae sus pasos.
        """
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE agent_task SET result_json=? WHERE id=? AND result_json IS NULL",
                (json.dumps({"steps": steps}), task_id),
            )

    def fail_task(self, task_id: str, request: TaskFailure) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT run_id,lease_owner,status FROM agent_task WHERE id=?",
                (task_id,),
            ).fetchone()
            if not row:
                raise KeyError("task not found")
            if row[2] == "failed":
                return self.snapshot(row[0], conn=conn)
            if row[1] != request.worker_id:
                raise ValueError("task is not owned by this worker")
            conn.execute(
                "UPDATE agent_task SET status='failed',error=?,lease_owner=NULL,"
                "lease_expires_at=NULL,updated_at=?,version=version+1 WHERE id=?",
                (request.error, _now(), task_id),
            )
            conn.execute(
                "UPDATE agent_run SET status='failed',updated_at=?,version=version+1 WHERE id=?",
                (_now(), row[0]),
            )
            conn.execute(
                "UPDATE agent_task SET status='cancelled',lease_owner=NULL,"
                "lease_expires_at=NULL,updated_at=?,version=version+1 WHERE run_id=? "
                "AND id!=? AND status NOT IN ('completed','failed','cancelled')",
                (_now(), row[0], task_id),
            )
            self._event(conn, row[0], task_id, "task.failed", {"error": request.error[:500]})
            self._event(conn, row[0], row[0], "run.failed")
            return self.snapshot(row[0], conn=conn)

    def cancel_run(self, run_id: str) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT status FROM agent_run WHERE id=?", (run_id,)).fetchone()
            if not row:
                raise KeyError("run not found")
            if row[0] not in {"completed", "failed", "cancelled"}:
                now = _now()
                conn.execute(
                    "UPDATE agent_run SET status='cancelled',updated_at=?,version=version+1 WHERE id=?",
                    (now, run_id),
                )
                conn.execute(
                    "UPDATE agent_task SET status='cancelled',lease_owner=NULL,lease_expires_at=NULL,updated_at=?,version=version+1 WHERE run_id=? AND status NOT IN ('completed','failed','cancelled')",
                    (now, run_id),
                )
                # Un correo que todavía no se aprobó ya no sale: el agente dejó de esperarlo.
                retirados = [
                    row[0]
                    for row in conn.execute(
                        "SELECT id FROM agent_approval WHERE run_id=? AND status='pending' AND payload_hash IS NOT NULL",
                        (run_id,),
                    ).fetchall()
                ]
                conn.execute(
                    "UPDATE agent_approval SET status='withdrawn',resolved_by='system',resolved_at=?,version=version+1 "
                    "WHERE run_id=? AND status='pending' AND payload_hash IS NOT NULL",
                    (now, run_id),
                )
                for approval_id in retirados:
                    self._event(
                        conn,
                        run_id,
                        approval_id,
                        "approval.resolved",
                        {"decision": "withdrawn", "resolved_by": "system"},
                    )
                self._event(conn, run_id, run_id, "run.cancelled")
            return self.snapshot(run_id, conn=conn)
