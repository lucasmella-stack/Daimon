"""Aprobaciones, artefactos y stream de eventos.

Última capa del store: depende de tareas (una aprobación bloquea y desbloquea
una tarea) y expone el cursor durable que consume el SSE del router.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import UTC, datetime, timedelta
from typing import Any

from ..process_claim import claimant as _claimant
from ..process_claim import claimant_dead as _claimant_dead
from ._base import _new_id, _now
from .schemas import ApprovalCreate, ApprovalResolve, ArtifactCreate
from .sessions import SUPERFICIE_OCULTA
from .tasks import _TasksLeasesMixin

#: Cuánto se guarda el cuerpo de un correo ya cerrado (enviado o descartado). Después sale de la base.
MAIL_BODY_RETENTION = timedelta(days=30)
_ESTADOS_CERRADOS = ("done", "rejected", "withdrawn")

#: Cuánto vale un pedido externo. Vencido, el agente lo vuelve a proponer con el
#: contenido al día: un correo aprobado con un contexto viejo es lo que se evita.
EXTERNAL_APPROVAL_TTL = timedelta(minutes=30)

#: Aprobar y reclamar van seguidos. Otro host que comparte la base puede estar en ese medio al arrancar
#: este: sólo se vence lo aprobado hace más de esto, que ya no tiene quién lo reclame.
APROBADO_SIN_RECLAMAR = timedelta(minutes=2)

#: Un correo sale de la máquina aunque quien pide el pedido no lo marque: el prefijo manda.
#: Cubre "mail." (`mail.send`) y "mail:" (`mail:send`): el kernel nombra sus acciones con ":"
#: (`workspace:write`, `step:...`), así que un `mail:send` no puede quedar afuera por el nombre.
_PREFIJOS_EXTERNOS = ("mail.", "mail:")

#: Un run en estos estados ya no ejecuta nada: aprobar un pedido suyo sería mandar algo muerto.
_RUNS_TERMINADOS = ("completed", "failed", "cancelled")

_APPROVAL_COLUMNS = (
    "id,run_id,task_id,status,action_type,rationale,payload_json,"
    "resolved_by,resolved_at,created_at,version,payload_hash,expires_at"
)


def approval_fingerprint(action_type: str, payload: dict[str, Any]) -> str:
    """La huella de una acción: SHA-256 de su tipo y su contenido en JSON canónico.

    Canónico = claves ordenadas y sin espacios, así dos pantallas que muestran lo
    mismo calculan lo mismo aunque el diccionario venga en otro orden.
    """
    canonical = json.dumps(
        {"action_type": action_type, "payload": payload},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode()).hexdigest()


def _es_externo(action_type: str, external: bool) -> bool:
    """Externo si lo pide quien crea el pedido o si la acción es un correo."""
    return external or action_type.lower().startswith(_PREFIJOS_EXTERNOS)


class _ApprovalsArtifactsEventsMixin(_TasksLeasesMixin):
    """Comandos de `agent_approval` / `agent_artifact` y lectura de `agent_event`."""

    def request_approval(self, task_id: str, request: ApprovalCreate) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            task = conn.execute("SELECT run_id FROM agent_task WHERE id=?", (task_id,)).fetchone()
            if not task:
                raise KeyError("task not found")
            approval_id, now = _new_id("apr"), _now()
            # "step" lo marca sólo request_step_approval: acá la tarea sí
            # se suelta, y un paso resuelto no la volvería a la cola.
            payload = {k: v for k, v in request.payload.items() if k != "step"}
            self._insert_approval(conn, approval_id, task[0], task_id, request, payload, now)
            conn.execute(
                "UPDATE agent_task SET status='waiting_approval',lease_owner=NULL,"
                "lease_expires_at=NULL,updated_at=?,version=version+1 WHERE id=?",
                (now, task_id),
            )
            conn.execute(
                "UPDATE agent_run SET status='waiting_approval',updated_at=?,version=version+1 WHERE id=?",
                (now, task[0]),
            )
            self._event(
                conn,
                task[0],
                approval_id,
                "approval.requested",
                {"task_id": task_id, "action_type": request.action_type},
            )
            return (
                self._decode(conn.execute("SELECT * FROM agent_approval WHERE id=?", (approval_id,)).fetchone()) or {}
            )

    def request_step_approval(self, task_id: str, request: ApprovalCreate) -> dict[str, Any]:
        """Pide permiso para UN paso de una tarea que sigue corriendo (modo Manual).

        A diferencia de `request_approval`, la tarea no suelta el lease ni vuelve
        a la cola: el agente queda esperando la respuesta en medio de su loop.
        Sólo la corrida pasa a `waiting_approval`, para que se vea que espera.
        """
        with self._lock, self._connect() as conn:
            task = conn.execute("SELECT run_id FROM agent_task WHERE id=?", (task_id,)).fetchone()
            if not task:
                raise KeyError("task not found")
            approval_id, now = _new_id("apr"), _now()
            payload = {**request.payload, "step": True}
            self._insert_approval(conn, approval_id, task[0], task_id, request, payload, now)
            conn.execute(
                "UPDATE agent_run SET status='waiting_approval',updated_at=?,version=version+1 "
                "WHERE id=? AND status='running'",
                (now, task[0]),
            )
            self._event(
                conn,
                task[0],
                approval_id,
                "approval.requested",
                {"task_id": task_id, "action_type": request.action_type, "step": True},
            )
            return (
                self._decode(conn.execute("SELECT * FROM agent_approval WHERE id=?", (approval_id,)).fetchone()) or {}
            )

    def _insert_approval(
        self,
        conn: sqlite3.Connection,
        approval_id: str,
        run_id: str,
        task_id: str,
        request: ApprovalCreate,
        payload: dict[str, Any],
        now: str,
    ) -> None:
        """Guarda el pedido. Uno externo lleva la huella de lo que pide y cuándo vence."""
        fingerprint = expires_at = None
        if _es_externo(request.action_type, request.external):
            # La huella es del contenido que se va a ver y ejecutar, sin la marca interna de paso.
            fingerprint = approval_fingerprint(request.action_type, {k: v for k, v in payload.items() if k != "step"})
            expires_at = (datetime.fromisoformat(now) + EXTERNAL_APPROVAL_TTL).isoformat()
        conn.execute(
            f"INSERT INTO agent_approval({_APPROVAL_COLUMNS}) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                approval_id,
                run_id,
                task_id,
                "pending",
                request.action_type,
                request.rationale,
                json.dumps(payload),
                None,
                None,
                now,
                1,
                fingerprint,
                expires_at,
            ),
        )

    def _approval(self, conn: sqlite3.Connection, approval_id: str) -> dict[str, Any]:
        return self._decode(conn.execute("SELECT * FROM agent_approval WHERE id=?", (approval_id,)).fetchone()) or {}

    def claim_approval(self, approval_id: str, payload_hash: str) -> dict[str, Any]:
        """Reclama un pedido externo aprobado para ejecutarlo: pasa a `executing` una sola vez.

        Raises:
            KeyError: El pedido no existe.
            ValueError: No está aprobado, ya se reclamó, o la huella no es la aprobada.
        """
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT run_id,status,expires_at,action_type,payload_json,payload_hash FROM agent_approval WHERE id=?",
                (approval_id,),
            ).fetchone()
            if not row:
                raise KeyError("approval not found")
            # Un run terminado (cancelado, fallido o completo) no ejecuta nada, aunque el pedido siga `approved`.
            # Se mira antes de escribir: lanzar después de un UPDATE dejaría un estado a medias.
            terminado = conn.execute("SELECT status FROM agent_run WHERE id=?", (row[0],)).fetchone()
            if terminado and terminado[0] in _RUNS_TERMINADOS:
                raise ValueError("este pedido no se puede ejecutar: el run ya terminó")
            # Lo guardado tiene que ser lo que se aprobó: si alguien editó la fila, no se ejecuta.
            contenido = {k: v for k, v in json.loads(row[4] or "{}").items() if k != "step"}
            if row[5] is None or approval_fingerprint(row[3], contenido) != row[5]:
                raise ValueError("el contenido guardado no coincide con su huella: no se ejecuta")
            now = _now()
            # Un "sí" de hace rato no ejecuta: vencido al ejecutar, queda vencido.
            expired = row[1] == "approved" and bool(row[2]) and row[2] <= now
            if expired:
                self._mark_expired(conn, approval_id, row[0])
            else:
                claimed = conn.execute(
                    "UPDATE agent_approval SET status='executing',claimed_by=?,version=version+1 "
                    "WHERE id=? AND status='approved' AND payload_hash IS NOT NULL AND payload_hash=?",
                    (_claimant(), approval_id, payload_hash),
                ).rowcount
                if not claimed:
                    raise ValueError(
                        "este pedido no se puede ejecutar: no está aprobado, ya se ejecutó o es otro contenido"
                    )
                self._event(conn, row[0], approval_id, "approval.executing", {"at": now})
                return self._approval(conn, approval_id)
        # Afuera del `with`: lanzar adentro desharía lo vencido.
        raise ValueError("el pedido venció: hay que volver a proponerlo con el contenido al día")

    def finish_approval(self, approval_id: str, outcome: str) -> dict[str, Any]:
        """Cierra la ejecución de un pedido: `done`, `failed` u `outcome_unknown` (no se sabe si salió).

        Raises:
            KeyError: El pedido no existe.
            ValueError: No se estaba ejecutando, o el resultado no es uno de los tres.
        """
        if outcome not in {"done", "failed", "outcome_unknown"}:
            raise ValueError(f"resultado desconocido: {outcome!r}")
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT run_id FROM agent_approval WHERE id=?", (approval_id,)).fetchone()
            if not row:
                raise KeyError("approval not found")
            finished = conn.execute(
                "UPDATE agent_approval SET status=?,outcome=?,version=version+1 WHERE id=? AND status='executing'",
                (outcome, outcome, approval_id),
            ).rowcount
            if not finished:
                raise ValueError("este pedido no se estaba ejecutando")
            self._event(conn, row[0], approval_id, f"approval.{outcome}", {})
            return self._approval(conn, approval_id)

    def recover_interrupted_approvals(self) -> list[str]:
        """Al arrancar: lo que quedó ejecutando se cortó a mitad y queda `outcome_unknown`.

        Nunca se reintenta solo: un correo pudo haber salido. Lo decide la persona.
        Sólo toca lo que reclamó un proceso que ya no existe: otro host que comparte
        la base (uno de prueba, por ejemplo) puede estar mandando algo ahora mismo.
        """
        with self._lock, self._connect() as conn:
            rows = [
                (approval_id, run_id)
                for approval_id, run_id, claimed_by in conn.execute(
                    "SELECT id,run_id,claimed_by FROM agent_approval WHERE status='executing'"
                ).fetchall()
                if _claimant_dead(claimed_by)
            ]
            for approval_id, run_id in rows:
                conn.execute(
                    "UPDATE agent_approval SET status='outcome_unknown',outcome='outcome_unknown',"
                    "version=version+1 WHERE id=?",
                    (approval_id,),
                )
                self._event(conn, run_id, approval_id, "approval.outcome_unknown", {"reason": "host_restarted"})
            return [approval_id for approval_id, _run_id in rows]

    def _check_external(self, conn: sqlite3.Connection, approval_id: str, request: ApprovalResolve) -> str | None:
        """Revisa la aprobación de un pedido externo antes de tocar nada.

        Returns:
            `"expired"` si venció (quien llama lo deja vencido y avisa), o None.

        Raises:
            ValueError: La huella que manda quien aprueba no es la del pedido.
        """
        row = conn.execute(
            "SELECT status,payload_hash,expires_at FROM agent_approval WHERE id=?", (approval_id,)
        ).fetchone()
        if row is None or row[0] != "pending" or row[1] is None or request.decision != "approved":
            return None
        if row[2] and datetime.fromisoformat(row[2]) <= datetime.now(UTC):
            return "expired"
        if request.payload_hash != row[1]:
            raise ValueError("lo que aprobás no es lo que se pidió: la huella no coincide")
        return None

    def is_external_approval(self, approval_id: str) -> bool:
        """True si el pedido sale de la máquina (lleva huella). KeyError si no existe."""
        with self._connect() as conn:
            row = conn.execute("SELECT payload_hash FROM agent_approval WHERE id=?", (approval_id,)).fetchone()
        if not row:
            raise KeyError("approval not found")
        return row[0] is not None

    def is_hidden_approval(self, approval_id: str) -> bool:
        """True si el pedido es de un correo propuesto (su corrida está en la superficie oculta).

        Un pedido que no existe no está oculto: el 404 de siempre lo da quien lo pide.
        """
        with self._connect() as conn:
            row = conn.execute(
                "SELECT r.surface FROM agent_approval a JOIN agent_run r ON r.id = a.run_id WHERE a.id=?",
                (approval_id,),
            ).fetchone()
        return row is not None and row[0] == SUPERFICIE_OCULTA

    def is_hidden_task(self, task_id: str) -> bool:
        """True si la tarea es de un correo propuesto (su corrida está en la superficie oculta).

        Una tarea que no existe no está oculta: el 404 de siempre lo da quien la pide.
        """
        with self._connect() as conn:
            row = conn.execute(
                "SELECT r.surface FROM agent_task t JOIN agent_run r ON r.id = t.run_id WHERE t.id=?",
                (task_id,),
            ).fetchone()
        return row is not None and row[0] == SUPERFICIE_OCULTA

    def approval_status(self, approval_id: str) -> str:
        with self._connect() as conn:
            row = conn.execute("SELECT status FROM agent_approval WHERE id=?", (approval_id,)).fetchone()
            if not row:
                raise KeyError("approval not found")
            return str(row[0])

    def approval_with_session(self, approval_id: str) -> dict[str, Any]:
        """El pedido con la sesión y la superficie de su corrida. KeyError si no existe."""
        with self._connect() as conn:
            row = conn.execute(
                "SELECT a.*,r.session_id AS session_id,r.surface AS surface FROM agent_approval a "
                "JOIN agent_run r ON r.id=a.run_id WHERE a.id=?",
                (approval_id,),
            ).fetchone()
            pedido = self._decode(row)
            if pedido is None:
                raise KeyError("approval not found")
            return pedido

    def approvals_of_surface(self, surface: str, session_id: str | None = None) -> list[dict[str, Any]]:
        """Los pedidos de las corridas de una superficie (y de una sesión, si se pide), del más viejo al más nuevo."""
        with self._connect() as conn:
            if session_id:
                rows = conn.execute(
                    "SELECT a.*,r.session_id AS session_id,r.surface AS surface FROM agent_approval a "
                    "JOIN agent_run r ON r.id=a.run_id WHERE r.surface=? AND r.session_id=? ORDER BY a.created_at",
                    (surface, session_id),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT a.*,r.session_id AS session_id,r.surface AS surface FROM agent_approval a "
                    "JOIN agent_run r ON r.id=a.run_id WHERE r.surface=? ORDER BY a.created_at",
                    (surface,),
                ).fetchall()
            return [self._decode(row) for row in rows if row is not None]  # type: ignore[misc]

    def withdraw_approved(self, approval_id: str) -> dict[str, Any]:
        """Retira un pedido aprobado que todavía no se reclamó: no sale, y no vuelve a salir.

        Raises:
            KeyError: El pedido no existe.
            ValueError: No está aprobado (si ya se reclamó o cerró, no se retira).
        """
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT run_id,status FROM agent_approval WHERE id=?", (approval_id,)).fetchone()
            if not row:
                raise KeyError("approval not found")
            if row[1] != "approved":
                raise ValueError("solo se retira un pedido aprobado y todavía sin ejecutar")
            now = _now()
            conn.execute(
                "UPDATE agent_approval SET status='withdrawn',resolved_by='system',resolved_at=?,version=version+1 "
                "WHERE id=? AND status='approved'",
                (now, approval_id),
            )
            self._event(
                conn, row[0], approval_id, "approval.resolved", {"decision": "withdrawn", "resolved_by": "system"}
            )
            return self._approval(conn, approval_id)

    def purge_closed_mail_bodies(self) -> int:
        """Al arrancar: el cuerpo de un correo cerrado hace más de 30 días sale de la base.

        Sólo `mail.*` y sólo en estado terminal (enviado, descartado o retirado). Se queda todo lo
        demás (destinatarios, asunto, cuenta): es lo que la persona vio en la charla. La antigüedad se
        mide desde el cierre, o desde la creación si el cierre no la guardó. Devuelve cuántos borró.
        """
        limite = (datetime.now(UTC) - MAIL_BODY_RETENTION).isoformat()
        cerrados = ",".join("?" * len(_ESTADOS_CERRADOS))
        with self._lock, self._connect() as conn:
            filas = conn.execute(
                f"SELECT id,action_type,payload_json FROM agent_approval WHERE status IN ({cerrados}) "
                "AND COALESCE(resolved_at, created_at) < ?",
                (*_ESTADOS_CERRADOS, limite),
            ).fetchall()
            borrados = 0
            for approval_id, action_type, payload_json in filas:
                if not str(action_type).lower().startswith("mail."):
                    continue
                payload = json.loads(payload_json)
                if not payload.get("body"):
                    continue
                payload["body"] = ""
                conn.execute(
                    "UPDATE agent_approval SET payload_json=?,version=version+1 WHERE id=?",
                    (json.dumps(payload), approval_id),
                )
                borrados += 1
            return borrados

    def expire_unclaimed_external_approvals(self) -> list[str]:
        """Un correo aprobado y nunca reclamado (el host se cayó entre aprobar y enviar) vence.

        Nada salió, así que se puede cerrar sin riesgo. Vence y no se reenvía: la persona vuelve a proponerlo.
        Corre al arrancar y al mirar las propuestas: lo que todavía estaba en plazo al arrancar se cierra después.
        """
        limite = (datetime.fromisoformat(_now()) - APROBADO_SIN_RECLAMAR).isoformat()
        with self._lock, self._connect() as conn:
            rows = [
                (approval_id, run_id)
                for approval_id, run_id, action_type in conn.execute(
                    "SELECT id,run_id,action_type FROM agent_approval "
                    "WHERE status='approved' AND payload_hash IS NOT NULL AND resolved_at<=?",
                    (limite,),
                ).fetchall()
                if str(action_type).lower().startswith(_PREFIJOS_EXTERNOS)
            ]
            for approval_id, run_id in rows:
                conn.execute(
                    "UPDATE agent_approval SET status='expired',version=version+1 WHERE id=? AND status='approved'",
                    (approval_id,),
                )
                self._event(conn, run_id, approval_id, "approval.expired", {"reason": "not_claimed_at_startup"})
            return [approval_id for approval_id, _run_id in rows]

    def withdraw_step_approval(self, approval_id: str) -> None:
        """El agente dejó de esperar (cancelación): el pedido ya no se puede aprobar."""
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT run_id,payload_json FROM agent_approval WHERE id=? AND status='pending'",
                (approval_id,),
            ).fetchone()
            # Sólo un paso: retirar un pedido de tarea la dejaría esperando para siempre.
            if not row or not json.loads(row[1]).get("step"):
                return
            now = _now()
            conn.execute(
                "UPDATE agent_approval SET status='withdrawn',resolved_by='system',"
                "resolved_at=?,version=version+1 WHERE id=?",
                (now, approval_id),
            )
            self._resume_run_if_unblocked(conn, row[0], now)
            self._event(
                conn,
                row[0],
                approval_id,
                "approval.resolved",
                {"decision": "withdrawn", "resolved_by": "system", "step": True},
            )

    def _resume_run_if_unblocked(self, conn: sqlite3.Connection, run_id: str, now: str) -> None:
        pending = conn.execute(
            "SELECT COUNT(*) FROM agent_approval WHERE run_id=? AND status='pending'",
            (run_id,),
        ).fetchone()[0]
        if not pending:
            conn.execute(
                "UPDATE agent_run SET status='running',updated_at=?,version=version+1 "
                "WHERE id=? AND status='waiting_approval'",
                (now, run_id),
            )

    def _resolve_step(self, conn: sqlite3.Connection, approval_id: str, run_id: str, request: ApprovalResolve) -> None:
        """Un paso aprobado o rechazado no toca la tarea: la contesta el agente."""
        now = _now()
        conn.execute(
            "UPDATE agent_approval SET status=?,resolved_by=?,resolved_at=?,version=version+1 WHERE id=?",
            (request.decision, request.resolved_by, now, approval_id),
        )
        self._resume_run_if_unblocked(conn, run_id, now)
        self._event(
            conn,
            run_id,
            approval_id,
            "approval.resolved",
            {"decision": request.decision, "resolved_by": request.resolved_by, "step": True},
        )

    def resolve_approval(self, approval_id: str, request: ApprovalResolve) -> dict[str, Any]:
        """Aprueba o rechaza un pedido. Resolver dos veces devuelve la primera decisión.

        Raises:
            KeyError: El pedido no existe.
            ValueError: Un pedido externo se aprobó con otra huella (nada cambia), o
                venció (queda `expired`, guardado, y hay que volver a proponerlo), o
                el run ya terminó y no se aprueba nada (nada cambia).
        """
        with self._lock, self._connect() as conn:
            result, expired = self._resolve(conn, approval_id, request)
        # Afuera del `with`: lanzar adentro desharía lo vencido.
        if expired:
            raise ValueError("el pedido venció: hay que volver a proponerlo con el contenido al día")
        return result

    def _mark_expired(self, conn: sqlite3.Connection, approval_id: str, run_id: str) -> dict[str, Any]:
        conn.execute("UPDATE agent_approval SET status='expired',version=version+1 WHERE id=?", (approval_id,))
        self._event(conn, run_id, approval_id, "approval.expired", {})
        return self._approval(conn, approval_id)

    def _resolve(
        self, conn: sqlite3.Connection, approval_id: str, request: ApprovalResolve
    ) -> tuple[dict[str, Any], bool]:
        row = conn.execute(
            "SELECT run_id,task_id,status,payload_json FROM agent_approval WHERE id=?",
            (approval_id,),
        ).fetchone()
        if not row:
            raise KeyError("approval not found")
        step = bool(json.loads(row[3]).get("step"))
        # Una corrida que no se ejecuta (correo propuesto) se resuelve como un paso: no mueve la corrida ni la tarea.
        superficie = conn.execute("SELECT surface FROM agent_run WHERE id=?", (row[0],)).fetchone()
        step = step or bool(superficie and superficie[0] == SUPERFICIE_OCULTA)
        if request.decision == "approved":
            terminado = conn.execute("SELECT status FROM agent_run WHERE id=?", (row[0],)).fetchone()
            if terminado and terminado[0] in _RUNS_TERMINADOS:
                raise ValueError("el run ya terminó: este pedido no se puede aprobar")
        expired = self._check_external(conn, approval_id, request) == "expired"
        if expired:
            # Vencido cuenta como rechazado, con su propio motivo.
            request = ApprovalResolve(decision="rejected", resolved_by="system")
        if row[2] == "pending" and step:
            self._resolve_step(conn, approval_id, row[0], request)
        if row[2] != "pending" or step:
            result = self._mark_expired(conn, approval_id, row[0]) if expired else self._approval(conn, approval_id)
            return result, expired
        now = _now()
        conn.execute(
            "UPDATE agent_approval SET status=?,resolved_by=?,resolved_at=?,version=version+1 WHERE id=?",
            (request.decision, request.resolved_by, now, approval_id),
        )
        next_status = "ready" if request.decision == "approved" else "failed"
        conn.execute(
            "UPDATE agent_task SET status=?,updated_at=?,version=version+1 WHERE id=?",
            (next_status, now, row[1]),
        )
        pending_approvals = conn.execute(
            "SELECT COUNT(*) FROM agent_approval WHERE run_id=? AND status='pending'",
            (row[0],),
        ).fetchone()[0]
        run_status = (
            "waiting_approval"
            if request.decision == "approved" and pending_approvals
            else "running"
            if request.decision == "approved"
            else "failed"
        )
        conn.execute(
            "UPDATE agent_run SET status=?,updated_at=?,version=version+1 WHERE id=?",
            (run_status, now, row[0]),
        )
        self._event(
            conn,
            row[0],
            approval_id,
            "approval.resolved",
            {"decision": request.decision, "resolved_by": request.resolved_by},
        )
        if request.decision == "approved":
            self._event(conn, row[0], row[1], "task.ready", {"reason": "approval_granted"})
        else:
            conn.execute(
                "UPDATE agent_task SET status='cancelled',lease_owner=NULL,"
                "lease_expires_at=NULL,updated_at=?,version=version+1 WHERE run_id=? "
                "AND id!=? AND status NOT IN ('completed','failed','cancelled')",
                (now, row[0], row[1]),
            )
            self._event(
                conn,
                row[0],
                row[1],
                "task.failed",
                {"reason": "approval_expired" if expired else "approval_rejected"},
            )
            self._event(conn, row[0], row[0], "run.failed")
        result = self._mark_expired(conn, approval_id, row[0]) if expired else self._approval(conn, approval_id)
        return result, expired

    def create_artifact(self, run_id: str, request: ArtifactCreate) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            if not conn.execute("SELECT 1 FROM agent_run WHERE id=?", (run_id,)).fetchone():
                raise KeyError("run not found")
            if (
                request.task_id
                and not conn.execute(
                    "SELECT 1 FROM agent_task WHERE id=? AND run_id=?",
                    (request.task_id, run_id),
                ).fetchone()
            ):
                raise ValueError("artifact task belongs to another run or does not exist")
            artifact_id, now = _new_id("art"), _now()
            conn.execute(
                "INSERT INTO agent_artifact VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (
                    artifact_id,
                    run_id,
                    request.task_id,
                    request.agent_id,
                    request.kind,
                    request.name,
                    request.uri,
                    request.checksum,
                    json.dumps(request.metadata),
                    now,
                    1,
                ),
            )
            self._event(
                conn,
                run_id,
                artifact_id,
                "artifact.created",
                {"kind": request.kind, "task_id": request.task_id},
            )
            return (
                self._decode(conn.execute("SELECT * FROM agent_artifact WHERE id=?", (artifact_id,)).fetchone()) or {}
            )

    def get_artifact(self, artifact_id: str) -> dict[str, Any]:
        with self._connect() as conn:
            artifact = self._decode(conn.execute("SELECT * FROM agent_artifact WHERE id=?", (artifact_id,)).fetchone())
            if artifact is None:
                raise KeyError("artifact not found")
            return artifact

    def events(self, after: int = 0, run_id: str | None = None, limit: int = 500) -> list[dict[str, Any]]:
        """Eventos después de `after`. Los de un correo propuesto (`bot_mail`) nunca salen: su payload
        lleva el correo, y el SSE y el cursor son la misma puerta."""
        sin_ocultas = "NOT EXISTS (SELECT 1 FROM agent_run r WHERE r.id = agent_event.run_id AND r.surface = ?)"
        with self._connect() as conn:
            if run_id:
                rows = conn.execute(
                    f"SELECT * FROM agent_event WHERE cursor>? AND run_id=? AND {sin_ocultas} ORDER BY cursor LIMIT ?",
                    (after, run_id, SUPERFICIE_OCULTA, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    f"SELECT * FROM agent_event WHERE cursor>? AND {sin_ocultas} ORDER BY cursor LIMIT ?",
                    (after, SUPERFICIE_OCULTA, limit),
                ).fetchall()
            return [self._decode(row) for row in rows if row is not None]  # type: ignore[misc]
