"""Cimientos del store: helpers de tiempo/ids, conexión SQLite y esquema.

`_KernelBase` es la raíz de la cadena de herencia del store: conexión, DDL,
decodificación de filas, apéndice de eventos e idempotencia. Todo lo que las
capas de arriba (sesiones/runs, tareas/leases, aprobaciones) comparten vive acá
para que ninguna necesite conocer a las otras.
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import threading
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from ..paths import data_dir

logger = logging.getLogger(__name__)
#: Las bases de las que ya se avisó que no se les pudo cerrar el permiso.
_permisos_avisados: set[Path] = set()


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex}"


def default_kernel_path() -> Path:
    return Path(os.environ.get("DAIMON_AGENT_KERNEL_DB") or data_dir() / "agent-kernel.db")


class _ClosingConnection(sqlite3.Connection):
    """Conexión que se cierra al salir del `with`.

    El context manager de `sqlite3.Connection` hace commit o rollback, pero
    NO cierra: la conexión sobrevive hasta que CPython la libera por conteo de
    referencias. Los 27 `with self._lock, self._connect() as conn:` del store
    funcionaban por esa casualidad, y dejaban de funcionar ante cualquier frame
    retenido —una excepción con su traceback vivo alcanza— o ante un runtime
    sin refcount. Cerrar acá no cambia el comportamiento de nadie: ningún
    llamador usa la conexión después del `with`.
    """

    def __exit__(self, *exc_info: object) -> bool:
        try:
            return super().__exit__(*exc_info)  # type: ignore[arg-type,no-any-return]
        finally:
            self.close()


class _KernelBase:
    """Estado compartido del store; no se instancia sola (ver `AgentKernelStore`)."""

    def __init__(self, path: Path | None = None) -> None:
        self.path = path or default_kernel_path()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._initialize()
        # SQLite borra la WAL y la memoria compartida (-wal, -shm) al cerrar la última conexión.
        # Esta conexión queda abierta toda la vida del proceso: así esos archivos existen desde el
        # arranque, y el encierro de los comandos del agente (`agents/sandbox.py`) los tapa aunque
        # la corrida arranque con el host ocioso. Sin lecturas pendientes: no frena los checkpoints.
        self._guarda = self._connect()
        self._guarda.execute("SELECT count(*) FROM sqlite_master").fetchall()
        self._endurecer_permisos()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=10.0, factory=_ClosingConnection)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        self._endurecer_permisos()
        return conn

    def _read(self) -> sqlite3.Connection:
        """Una conexión para leer varias tablas tal como estaban en un mismo momento.

        Sin la transacción cada consulta ve la base de su propio instante: una corrida salía en marcha
        con un pedido de permiso ya adentro, si el pedido entraba justo entre las dos.
        """
        conn = self._connect()
        conn.execute("BEGIN")
        return conn

    def _endurecer_permisos(self) -> None:
        """La base guarda el cuerpo de los correos propuestos: sólo la lee la persona (0600).

        Cubre la base, la WAL y la memoria compartida: SQLite las crea con la umask (0644). Corre al
        abrir cada conexión, así que una base vieja se endurece al arrancar y un archivo nuevo también.
        Si el sistema no deja cambiar el modo (Windows), no es un error: la carpeta ya es de la persona.
        """
        for archivo in (self.path, Path(f"{self.path}-wal"), Path(f"{self.path}-shm")):
            try:
                if archivo.exists():
                    os.chmod(archivo, 0o600)
            except FileNotFoundError:
                pass  # SQLite borra la WAL al cerrar: se fue entre que se miró y se tocó
            except OSError:
                # Corre en cada conexión: se dice una vez por archivo.
                if os.name != "nt" and archivo not in _permisos_avisados:
                    _permisos_avisados.add(archivo)
                    logger.warning("la base %s puede quedar a la vista de otros usuarios", archivo, exc_info=True)

    def _initialize(self) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS agent_session (
                  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, title TEXT NOT NULL,
                  workspace TEXT NOT NULL, surface TEXT NOT NULL, metadata_json TEXT NOT NULL,
                  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_agent_session_tenant_updated
                  ON agent_session(tenant_id, updated_at DESC);
                CREATE TABLE IF NOT EXISTS agent_run (
                  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES agent_session(id),
                  tenant_id TEXT NOT NULL, objective TEXT NOT NULL, surface TEXT NOT NULL,
                  workspace TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
                  policy_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                  version INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_agent_run_session ON agent_run(session_id, created_at DESC);
                CREATE TABLE IF NOT EXISTS agent_task (
                  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES agent_run(id),
                  tenant_id TEXT NOT NULL, parent_id TEXT, title TEXT NOT NULL,
                  instructions TEXT NOT NULL, agent_id TEXT NOT NULL, status TEXT NOT NULL,
                  depends_json TEXT NOT NULL, write_scopes_json TEXT NOT NULL,
                  mandatory INTEGER NOT NULL, lease_owner TEXT, lease_expires_at TEXT,
                  result_json TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                  version INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_agent_task_run_status ON agent_task(run_id, status, created_at);
                CREATE TABLE IF NOT EXISTS agent_approval (
                  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES agent_run(id),
                  task_id TEXT NOT NULL REFERENCES agent_task(id), status TEXT NOT NULL,
                  action_type TEXT NOT NULL, rationale TEXT NOT NULL, payload_json TEXT NOT NULL,
                  resolved_by TEXT, resolved_at TEXT, created_at TEXT NOT NULL, version INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS agent_artifact (
                  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES agent_run(id), task_id TEXT,
                  agent_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, uri TEXT NOT NULL,
                  checksum TEXT NOT NULL, metadata_json TEXT NOT NULL, created_at TEXT NOT NULL,
                  version INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS agent_event (
                  cursor INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
                  run_id TEXT NOT NULL, aggregate_id TEXT NOT NULL, sequence INTEGER NOT NULL,
                  type TEXT NOT NULL, payload_json TEXT NOT NULL, occurred_at TEXT NOT NULL,
                  UNIQUE(run_id, sequence)
                );
                CREATE INDEX IF NOT EXISTS idx_agent_event_run_cursor ON agent_event(run_id, cursor);
                CREATE TABLE IF NOT EXISTS agent_idempotency (
                  tenant_id TEXT NOT NULL, command TEXT NOT NULL, key TEXT NOT NULL,
                  response_json TEXT NOT NULL, created_at TEXT NOT NULL,
                  PRIMARY KEY(tenant_id, command, key)
                );
                """
            )
            # Las aprobaciones externas
            # suman tres columnas; una base anterior las gana al abrirse.
            columns = {row[1] for row in conn.execute("PRAGMA table_info(agent_approval)")}
            for column in ("payload_hash", "expires_at", "outcome", "claimed_by"):
                if column not in columns:
                    try:
                        conn.execute(f"ALTER TABLE agent_approval ADD COLUMN {column} TEXT")
                    except sqlite3.OperationalError as exc:
                        # Otro proceso que arrancaba a la vez ya la agregó.
                        if "duplicate column" not in str(exc):
                            raise

    @staticmethod
    def _decode(row: sqlite3.Row | None) -> dict[str, Any] | None:
        if row is None:
            return None
        item = dict(row)
        for key in tuple(item):
            if key.endswith("_json"):
                item[key.removesuffix("_json")] = json.loads(item.pop(key) or "null")
        if "mandatory" in item:
            item["mandatory"] = bool(item["mandatory"])
        return item

    def _event(
        self,
        conn: sqlite3.Connection,
        run_id: str,
        aggregate_id: str,
        event_type: str,
        payload: dict[str, Any] | None = None,
    ) -> None:
        sequence = conn.execute(
            "SELECT COALESCE(MAX(sequence), 0) + 1 FROM agent_event WHERE run_id=?",
            (run_id,),
        ).fetchone()[0]
        conn.execute(
            "INSERT INTO agent_event(event_id,run_id,aggregate_id,sequence,type,payload_json,occurred_at) "
            "VALUES(?,?,?,?,?,?,?)",
            (
                _new_id("evt"),
                run_id,
                aggregate_id,
                sequence,
                event_type,
                json.dumps(payload or {}),
                _now(),
            ),
        )

    def _idempotent(self, conn: sqlite3.Connection, tenant: str, command: str, key: str | None):
        if not key:
            return None
        row = conn.execute(
            "SELECT response_json FROM agent_idempotency WHERE tenant_id=? AND command=? AND key=?",
            (tenant, command, key),
        ).fetchone()
        return json.loads(row[0]) if row else None

    def _save_idempotent(
        self,
        conn: sqlite3.Connection,
        tenant: str,
        command: str,
        key: str | None,
        response: dict,
    ) -> None:
        if key:
            conn.execute(
                "INSERT OR IGNORE INTO agent_idempotency VALUES(?,?,?,?,?)",
                (tenant, command, key, json.dumps(response), _now()),
            )
