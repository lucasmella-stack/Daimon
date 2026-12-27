"""Sesiones y runs: alta, lectura, snapshot del agregado y resúmenes del rail.

Primera capa sobre `_KernelBase`. `create_run` inserta las tareas iniciales con
SQL directo (no reusa `add_task`) porque necesita resolver los `client_id` del
plan dentro de la misma transacción; se deja tal cual estaba.
"""

from __future__ import annotations

import json
import sqlite3
from typing import Any

from ._base import _KernelBase, _new_id, _now
from .presets import _coding_team_tasks, _default_team_tasks
from .schemas import RunCreate, SessionCreate, TaskCreate

#: Superficie de las corridas (y sesiones) de un correo propuesto por un bot. Existen para guardar la
#: aprobación: nunca se arrancan, no las lee el rail ni las levanta el worker.
SUPERFICIE_OCULTA = "bot_mail"


class _SessionsRunsMixin(_KernelBase):
    """Comandos y consultas de `agent_session` / `agent_run`."""

    def create_session(self, request: SessionCreate) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            cached = self._idempotent(conn, request.tenant_id, "session.create", request.idempotency_key)
            if cached:
                return cached
            session_id, now = _new_id("ses"), _now()
            conn.execute(
                "INSERT INTO agent_session VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    session_id,
                    request.tenant_id,
                    request.title,
                    request.workspace,
                    request.surface,
                    json.dumps(request.metadata),
                    now,
                    now,
                    1,
                ),
            )
            result = self.get_session(session_id, conn=conn)
            assert result is not None
            self._save_idempotent(
                conn,
                request.tenant_id,
                "session.create",
                request.idempotency_key,
                result,
            )
            return result

    def get_session(self, session_id: str, *, conn: sqlite3.Connection | None = None) -> dict[str, Any] | None:
        if conn is not None:
            return self._decode(conn.execute("SELECT * FROM agent_session WHERE id=?", (session_id,)).fetchone())
        with self._connect() as opened:
            return self.get_session(session_id, conn=opened)

    def list_sessions(self, tenant_id: str = "personal") -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM agent_session WHERE tenant_id=? AND surface!=? ORDER BY updated_at DESC",
                (tenant_id, SUPERFICIE_OCULTA),
            ).fetchall()
            return [self._decode(row) for row in rows if row is not None]  # type: ignore[misc]

    def update_session(
        self,
        session_id: str,
        *,
        title: str | None = None,
        pinned: bool | None = None,
        archived: bool | None = None,
        unread: bool | None = None,
        order: float | None = None,
    ) -> dict[str, Any]:
        """Rename and/or toggle the rail flags. Flags are kept inside metadata.

        `unread` y `order` (marcar como no leída, orden manual de la lista) no
        tocan `updated_at`: si no, marcar o mover una sesión la subiría por fecha.
        """
        if title is not None:
            title = title.strip()
            if not title:
                raise ValueError("el título no puede estar vacío")
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            session = self.get_session(session_id, conn=conn)
            if session is None:
                raise KeyError("session not found")
            metadata = dict(session["metadata"] or {})
            if pinned is not None:
                metadata["pinned"] = pinned
            if archived is not None:
                metadata["archived"] = archived
            if unread is not None:
                metadata["unread"] = unread
            if order is not None:
                metadata["order"] = order
            touched = title is not None or pinned is not None or archived is not None
            conn.execute(
                "UPDATE agent_session SET title=?,metadata_json=?,updated_at=?,version=version+1 WHERE id=?",
                (
                    title if title is not None else session["title"],
                    json.dumps(metadata),
                    _now() if touched else session["updated_at"],
                    session_id,
                ),
            )
            result = self.get_session(session_id, conn=conn)
            assert result is not None
            return result

    def set_session_git(self, session_id: str, git: dict[str, Any]) -> dict[str, Any]:
        """La copia (worktree) nueva de una sesión de código que sigue después de integrar la anterior."""
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            session = self.get_session(session_id, conn=conn)
            if session is None:
                raise KeyError("session not found")
            metadata = dict(session["metadata"] or {})
            metadata["git"] = git
            conn.execute(
                "UPDATE agent_session SET metadata_json=?,updated_at=?,version=version+1 WHERE id=?",
                (json.dumps(metadata), _now(), session_id),
            )
            result = self.get_session(session_id, conn=conn)
            assert result is not None
            return result

    def delete_session(self, session_id: str) -> None:
        """Delete a session with its runs, tasks, approvals, artifacts and events.

        Refused while any run is still alive: cancel it first so workers holding
        leases don't keep writing into rows that no longer exist.
        """
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            if self.get_session(session_id, conn=conn) is None:
                raise KeyError("session not found")
            active = conn.execute(
                "SELECT COUNT(*) FROM agent_run WHERE session_id=? "
                "AND status NOT IN ('completed','failed','cancelled')",
                (session_id,),
            ).fetchone()[0]
            if active:
                raise ValueError("la sesión tiene una ejecución activa; cancelala primero")
            # El registro de un correo que pudo salir se queda: sin él, un resultado incierto se reenviaría a ciegas.
            correos = conn.execute(
                "SELECT COUNT(*) FROM agent_run r LEFT JOIN agent_approval a ON a.run_id=r.id "
                "WHERE r.session_id=? AND (r.surface=? OR (a.payload_hash IS NOT NULL "
                "AND a.status IN ('approved','executing','done','outcome_unknown')))",
                (session_id, SUPERFICIE_OCULTA),
            ).fetchone()[0]
            if correos:
                raise ValueError("la sesión tiene correos enviados o en duda: no se borra")
            run_ids = [
                row[0] for row in conn.execute("SELECT id FROM agent_run WHERE session_id=?", (session_id,)).fetchall()
            ]
            for run_id in run_ids:
                for table in (
                    "agent_event",
                    "agent_artifact",
                    "agent_approval",
                    "agent_task",
                ):
                    conn.execute(f"DELETE FROM {table} WHERE run_id=?", (run_id,))
            conn.execute("DELETE FROM agent_run WHERE session_id=?", (session_id,))
            conn.execute("DELETE FROM agent_session WHERE id=?", (session_id,))

    def create_run(self, request: RunCreate) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            cached = self._idempotent(conn, request.tenant_id, "run.create", request.idempotency_key)
            if cached:
                return cached
            session = self.get_session(request.session_id, conn=conn)
            if not session or session["tenant_id"] != request.tenant_id:
                raise KeyError("session not found")
            run_id, now = _new_id("run"), _now()
            conn.execute(
                "INSERT INTO agent_run VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    run_id,
                    request.session_id,
                    request.tenant_id,
                    request.objective,
                    request.surface,
                    request.workspace or session["workspace"],
                    request.mode,
                    "queued",
                    json.dumps(request.policy),
                    now,
                    now,
                    1,
                ),
            )
            self._event(
                conn,
                run_id,
                run_id,
                "run.created",
                {"surface": request.surface, "mode": request.mode},
            )
            if request.tasks:
                tasks = request.tasks
            elif request.mode == "team":
                preset = str(request.policy.get("team_preset") or "analysis")
                if preset == "coding":
                    tasks = _coding_team_tasks(
                        request.objective,
                        str(request.policy.get("writer_agent") or "codex"),
                        qwen_review=bool(request.policy.get("qwen_review", False)),
                        run_mode=request.policy.get("run_mode"),
                        short=bool(request.policy.get("short", False)),
                        accepted=bool(request.policy.get("accepts_previous", False)),
                        in_place=bool(request.policy.get("read_in_place", False)),
                    )
                elif preset == "analysis":
                    tasks = _default_team_tasks(request.objective)
                else:
                    raise ValueError("unknown team_preset")
            else:
                tasks = [TaskCreate(title=request.objective, instructions=request.objective)]
            id_map: dict[str, str] = {}
            for task in tasks:
                if task.client_id:
                    id_map[task.client_id] = _new_id("task")
            for task in tasks:
                task_id = id_map.get(task.client_id or "") or _new_id("task")
                dependencies = [id_map.get(dep, dep) for dep in task.depends_on]
                known = {
                    row[0] for row in conn.execute("SELECT id FROM agent_task WHERE run_id=?", (run_id,)).fetchall()
                }
                if any(dep not in known for dep in dependencies):
                    raise ValueError(f"task {task.title!r} depends on an unknown or later task")
                status = "blocked" if dependencies else "ready"
                conn.execute(
                    "INSERT INTO agent_task VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        task_id,
                        run_id,
                        request.tenant_id,
                        task.parent_id,
                        task.title,
                        task.instructions,
                        task.agent_id,
                        status,
                        json.dumps(dependencies),
                        json.dumps(task.write_scopes),
                        int(task.mandatory),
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
                    {"status": status, "agent_id": task.agent_id},
                )
                if status == "ready":
                    self._event(conn, run_id, task_id, "task.ready")
            conn.execute(
                "UPDATE agent_session SET updated_at=?,version=version+1 WHERE id=?",
                (now, request.session_id),
            )
            result = self.snapshot(run_id, conn=conn)
            self._save_idempotent(conn, request.tenant_id, "run.create", request.idempotency_key, result)
            return result

    def is_hidden_run(self, run_id: str) -> bool:
        """True si la corrida es de un correo propuesto. Una corrida que no existe no está oculta."""
        with self._connect() as conn:
            row = conn.execute("SELECT surface FROM agent_run WHERE id=?", (run_id,)).fetchone()
        return row is not None and row[0] == SUPERFICIE_OCULTA

    def snapshot(self, run_id: str, *, conn: sqlite3.Connection | None = None) -> dict[str, Any]:
        owns = conn is None
        opened = conn or self._connect()
        try:
            run = self._decode(opened.execute("SELECT * FROM agent_run WHERE id=?", (run_id,)).fetchone())
            if not run:
                raise KeyError("run not found")

            def decoded(table: str, order: str = "created_at") -> list[dict[str, Any]]:
                rows = opened.execute(f"SELECT * FROM {table} WHERE run_id=? ORDER BY {order}", (run_id,)).fetchall()
                return [self._decode(row) for row in rows if row is not None]  # type: ignore[misc]

            run["tasks"] = decoded("agent_task")
            run["approvals"] = decoded("agent_approval")
            run["artifacts"] = decoded("agent_artifact")
            return run
        finally:
            if owns:
                opened.close()

    def list_runs(self, session_id: str | None = None, *, surface: str | None = None) -> list[dict[str, Any]]:
        """Las corridas, sin las de un correo propuesto (`bot_mail`) salvo que se pidan por `surface`."""
        clausulas: list[str] = []
        args: list[Any] = []
        if session_id:
            clausulas.append("session_id=?")
            args.append(session_id)
        if surface is None:
            clausulas.append("surface!=?")
            args.append(SUPERFICIE_OCULTA)
        else:
            clausulas.append("surface=?")
            args.append(surface)
        where = " WHERE " + " AND ".join(clausulas)
        limite = "" if session_id else " LIMIT 200"
        with self._connect() as conn:
            rows = conn.execute(f"SELECT id FROM agent_run{where} ORDER BY created_at DESC{limite}", args).fetchall()
            return [self.snapshot(row[0], conn=conn) for row in rows]

    def list_run_summaries(self) -> list[dict[str, Any]]:
        """Return rail-friendly state without results, artifacts or policy blobs."""
        with self._connect() as conn:
            runs = conn.execute(
                "SELECT id,session_id,objective,surface,workspace,mode,status,created_at,updated_at "
                "FROM agent_run WHERE surface!=? ORDER BY created_at DESC LIMIT 200",
                (SUPERFICIE_OCULTA,),
            ).fetchall()
            summaries: list[dict[str, Any]] = []
            for run in runs:
                tasks = conn.execute(
                    "SELECT id,run_id,title,agent_id,status,depends_json,write_scopes_json,mandatory "
                    "FROM agent_task WHERE run_id=? ORDER BY created_at",
                    (run[0],),
                ).fetchall()
                summaries.append(
                    {
                        "id": run[0],
                        "session_id": run[1],
                        "objective": run[2],
                        "surface": run[3],
                        "workspace": run[4],
                        "mode": run[5],
                        "status": run[6],
                        "created_at": run[7],
                        "updated_at": run[8],
                        "tasks": [
                            {
                                "id": task[0],
                                "run_id": task[1],
                                "title": task[2],
                                "agent_id": task[3],
                                "status": task[4],
                                "depends": json.loads(task[5] or "[]"),
                                "write_scopes": json.loads(task[6] or "[]"),
                                "mandatory": bool(task[7]),
                            }
                            for task in tasks
                        ],
                    }
                )
            return summaries

    def active_run_ids(self) -> list[str]:
        """Return every running run eligible for embedded or remote workers.

        Copilot and team are two scheduling shapes over the same kernel. Filtering
        here by ``mode='team'`` left editor Copilot tasks permanently ready.
        """
        with self._connect() as conn:
            return [
                row[0]
                for row in conn.execute(
                    "SELECT id FROM agent_run WHERE status='running' AND surface!=? ORDER BY created_at",
                    (SUPERFICIE_OCULTA,),
                ).fetchall()
            ]

    def active_team_run_ids(self) -> list[str]:
        """Compatibility alias for callers written before Copilot execution."""
        return self.active_run_ids()
