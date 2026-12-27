"""Durable project knowledge store and the contracts every RAG engine implements.

The store owns projects, their uploaded sources, immutable corpus versions,
ingestion jobs and the answers (with citations) the engine produced. It has
no model or GPU dependency. Retrieval and generation live behind ``RagEngine``;
the only implementation is ``daimon_host.monkeygrab_rag.MonkeyGrabRagEngine``
(spec «rag-monkeygrab»).

A database created by the retired ``text-local`` engine is migrated on open:
projects and sources survive, its chunk tables are dropped and its corpus
versions become ``superseded`` so the UI asks for a reindex instead of
answering from an index this engine cannot read.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import threading
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol

from .paths import data_dir

RAG_PROFILE = "monkeygrab"
SUPPORTED_SOURCE_SUFFIXES = frozenset({".pdf", ".txt", ".md", ".markdown"})
SUPPORTED_MEDIA_TYPES = frozenset(
    {
        "application/pdf",
        "text/plain",
        "text/markdown",
        "text/x-markdown",
        "application/octet-stream",
    }
)
DEFAULT_MAX_SOURCE_BYTES = 64 * 1024 * 1024
_TEXT_SUFFIXES = frozenset({".txt", ".md", ".markdown"})


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex}"


def default_projects_db_path() -> Path:
    configured = os.environ.get("DAIMON_PROJECTS_DB", "").strip()
    return Path(configured).expanduser() if configured else data_dir() / "projects.db"


def default_projects_data_dir() -> Path:
    configured = os.environ.get("DAIMON_PROJECTS_DATA_DIR", "").strip()
    return Path(configured).expanduser() if configured else data_dir() / "project-sources"


def default_corpus_root() -> Path:
    configured = os.environ.get("DAIMON_MONKEYGRAB_DATA_DIR", "").strip()
    return Path(configured).expanduser() if configured else data_dir() / "monkeygrab"


# ── Contracts ──────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class RagCapabilities:
    profile: str
    formats: tuple[str, ...]
    retrieval: str
    citations: bool
    multimodal: bool


@dataclass(frozen=True)
class RagHealth:
    """Whether the engine can index and answer right now, and why not."""

    ok: bool
    reason: str | None
    commit: str | None
    pin_match: bool | None
    cuda: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "reason": self.reason,
            "commit": self.commit,
            "pin_match": self.pin_match,
            "cuda": self.cuda,
        }


@dataclass(frozen=True)
class RagToken:
    text: str


@dataclass(frozen=True)
class RagSources:
    """Closes an answer: its durable id, the model that wrote it and the cited sources."""

    answer_id: str
    model: str
    sources: list[dict[str, Any]]


@dataclass(frozen=True)
class RagNoResults:
    """The corpus holds nothing relevant; no model was asked."""


@dataclass(frozen=True)
class RagError:
    reason: str


RagEvent = RagToken | RagSources | RagNoResults | RagError


class RagEngine(Protocol):
    """Port implemented by the project RAG engine."""

    def capabilities(self) -> RagCapabilities: ...

    def health(self, force: bool = False) -> RagHealth: ...

    def index(self, project_id: str, tenant_id: str = "personal") -> dict[str, Any]: ...

    def status(self, project_id: str, tenant_id: str = "personal") -> dict[str, Any]: ...

    def answer(
        self,
        project_id: str,
        question: str,
        tenant_id: str = "personal",
        model: str | None = None,
        conversation_id: str | None = None,
    ) -> Iterator[RagEvent]: ...


# ── Store ──────────────────────────────────────────────────────────────────


class ProjectStore:
    """SQLite repository for projects, sources, corpus versions, jobs and answers."""

    def __init__(
        self,
        path: Path | None = None,
        data_dir: Path | None = None,
        corpus_root: Path | None = None,
    ) -> None:
        self.path = path or default_projects_db_path()
        self.data_dir = data_dir or default_projects_data_dir()
        self.corpus_root = corpus_root or default_corpus_root()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.corpus_root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=10.0)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute("PRAGMA busy_timeout=10000")
        return connection

    def _initialize(self) -> None:
        with self._lock, self._connect() as connection:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS rag_project (
                  id TEXT PRIMARY KEY,
                  tenant_id TEXT NOT NULL,
                  name TEXT NOT NULL,
                  description TEXT NOT NULL,
                  rag_profile TEXT NOT NULL,
                  created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL,
                  deleted_at TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_rag_project_tenant_updated
                  ON rag_project(tenant_id, updated_at DESC);

                CREATE TABLE IF NOT EXISTS rag_source (
                  id TEXT PRIMARY KEY,
                  project_id TEXT NOT NULL REFERENCES rag_project(id),
                  tenant_id TEXT NOT NULL,
                  original_name TEXT NOT NULL,
                  media_type TEXT NOT NULL,
                  storage_path TEXT NOT NULL,
                  checksum_sha256 TEXT NOT NULL,
                  size_bytes INTEGER NOT NULL,
                  status TEXT NOT NULL,
                  error TEXT,
                  created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL,
                  deleted_at TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_rag_source_project
                  ON rag_source(tenant_id, project_id, created_at);

                CREATE TABLE IF NOT EXISTS rag_corpus_version (
                  id TEXT PRIMARY KEY,
                  project_id TEXT NOT NULL REFERENCES rag_project(id),
                  tenant_id TEXT NOT NULL,
                  engine_profile TEXT NOT NULL,
                  status TEXT NOT NULL,
                  source_count INTEGER NOT NULL DEFAULT 0,
                  chunk_count INTEGER NOT NULL DEFAULT 0,
                  created_at TEXT NOT NULL,
                  completed_at TEXT,
                  error TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_rag_corpus_project_created
                  ON rag_corpus_version(tenant_id, project_id, created_at DESC);

                CREATE TABLE IF NOT EXISTS rag_ingestion_job (
                  id TEXT PRIMARY KEY,
                  project_id TEXT NOT NULL REFERENCES rag_project(id),
                  tenant_id TEXT NOT NULL,
                  corpus_version_id TEXT NOT NULL REFERENCES rag_corpus_version(id),
                  status TEXT NOT NULL,
                  source_count INTEGER NOT NULL DEFAULT 0,
                  chunk_count INTEGER NOT NULL DEFAULT 0,
                  error TEXT,
                  created_at TEXT NOT NULL,
                  started_at TEXT,
                  completed_at TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_rag_job_project_created
                  ON rag_ingestion_job(tenant_id, project_id, created_at DESC);
                """
            )
            self._migrate_from_text_local(connection)
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS rag_answer (
                  id TEXT PRIMARY KEY,
                  project_id TEXT NOT NULL REFERENCES rag_project(id),
                  tenant_id TEXT NOT NULL,
                  corpus_version_id TEXT NOT NULL REFERENCES rag_corpus_version(id),
                  question TEXT NOT NULL,
                  answer TEXT NOT NULL,
                  model TEXT NOT NULL,
                  created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_rag_answer_project_created
                  ON rag_answer(tenant_id, project_id, created_at DESC);

                CREATE TABLE IF NOT EXISTS rag_citation (
                  id TEXT PRIMARY KEY,
                  answer_id TEXT NOT NULL REFERENCES rag_answer(id),
                  project_id TEXT NOT NULL REFERENCES rag_project(id),
                  tenant_id TEXT NOT NULL,
                  source_id TEXT REFERENCES rag_source(id),
                  document TEXT NOT NULL,
                  pages_json TEXT NOT NULL,
                  best_page INTEGER NOT NULL,
                  rank INTEGER NOT NULL,
                  created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_rag_citation_answer
                  ON rag_citation(answer_id, rank);
                """
            )
            self._migrate_conversations(connection)
            self._fail_orphaned_jobs(connection)

    @staticmethod
    def _migrate_conversations(connection: sqlite3.Connection) -> None:
        """Group answers into conversations of the Projects view.

        Answers recorded before conversations existed become one conversation
        per project, so their history stays reachable. Answers asked from the
        main chat keep `conversation_id` NULL: that chat already keeps them.
        """
        columns = {row[1] for row in connection.execute("PRAGMA table_info(rag_answer)")}
        if "conversation_id" in columns:
            return
        connection.execute("ALTER TABLE rag_answer ADD COLUMN conversation_id TEXT")
        connection.execute("UPDATE rag_answer SET conversation_id = 'cnv_' || project_id")
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_rag_answer_conversation "
            "ON rag_answer(tenant_id, conversation_id, created_at)"
        )

    @staticmethod
    def _fail_orphaned_jobs(connection: sqlite3.Connection) -> None:
        """Fail any corpus/job still queued or running when the store opens.

        Indexing runs in a daemon thread of the process that called index(); a
        row still queued or running at open time belonged to a process that no
        longer exists (a restart), so nothing will ever complete it. Left alone
        it hangs the project forever instead of surfacing as a failure.
        """
        timestamp = _now()
        error = "host restarted during indexing"
        connection.execute(
            "UPDATE rag_ingestion_job SET status='failed', error=?, completed_at=? "
            "WHERE status IN ('queued','running')",
            (error, timestamp),
        )
        connection.execute(
            "UPDATE rag_corpus_version SET status='failed', error=?, completed_at=? "
            "WHERE status IN ('queued','running')",
            (error, timestamp),
        )

    @staticmethod
    def _migrate_from_text_local(connection: sqlite3.Connection) -> None:
        """Drop what only text-local could read; keep projects and sources."""
        tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "rag_chunk" in tables or "rag_retrieval" in tables:
            connection.executescript(
                """
                DROP TABLE IF EXISTS rag_citation;
                DROP TABLE IF EXISTS rag_retrieval;
                DROP TABLE IF EXISTS rag_chunk_fts;
                DROP TABLE IF EXISTS rag_chunk;
                """
            )
        timestamp = _now()
        connection.execute(
            "UPDATE rag_project SET rag_profile=?, updated_at=? WHERE rag_profile='text-local'",
            (RAG_PROFILE, timestamp),
        )
        connection.execute(
            "UPDATE rag_corpus_version SET status='superseded' WHERE engine_profile='text-local' AND status='completed'"
        )
        columns = {row[1] for row in connection.execute("PRAGMA table_info(rag_corpus_version)")}
        if "manifest_json" not in columns:
            connection.execute("ALTER TABLE rag_corpus_version ADD COLUMN manifest_json TEXT")

    @staticmethod
    def _row(row: sqlite3.Row | None) -> dict[str, Any] | None:
        return dict(row) if row is not None else None

    def _project(
        self,
        connection: sqlite3.Connection,
        project_id: str,
        tenant_id: str,
    ) -> dict[str, Any]:
        row = connection.execute(
            "SELECT * FROM rag_project WHERE id=? AND tenant_id=? AND deleted_at IS NULL",
            (project_id, tenant_id),
        ).fetchone()
        if row is None:
            raise KeyError("project not found")
        return dict(row)

    # ── Projects ────────────────────────────────────────────────────────

    def create_project(self, *, name: str, description: str = "", tenant_id: str = "personal") -> dict[str, Any]:
        name = name.strip()
        tenant_id = tenant_id.strip()
        if not name or not tenant_id:
            raise ValueError("name and tenant_id are required")
        project_id = _new_id("prj")
        timestamp = _now()
        with self._lock, self._connect() as connection:
            connection.execute(
                "INSERT INTO rag_project(id,tenant_id,name,description,rag_profile,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?,?)",
                (project_id, tenant_id, name, description.strip(), RAG_PROFILE, timestamp, timestamp),
            )
            return self._project(connection, project_id, tenant_id)

    def list_projects(self, tenant_id: str = "personal") -> list[dict[str, Any]]:
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT p.*, "
                "(SELECT COUNT(*) FROM rag_source s WHERE s.project_id=p.id AND s.deleted_at IS NULL) AS source_count, "
                "(SELECT COUNT(*) FROM rag_corpus_version c WHERE c.project_id=p.id AND c.status='completed') AS corpus_count, "
                # El último indexado, para que la lista diga «indexando» o «falló»
                # también de los proyectos que no están abiertos.
                "(SELECT j.status FROM rag_ingestion_job j WHERE j.project_id=p.id "
                "ORDER BY j.created_at DESC LIMIT 1) AS latest_job_status "
                "FROM rag_project p WHERE p.tenant_id=? AND p.deleted_at IS NULL "
                "ORDER BY p.updated_at DESC",
                (tenant_id,),
            ).fetchall()
            return [dict(row) for row in rows]

    def get_project(self, project_id: str, tenant_id: str = "personal") -> dict[str, Any]:
        with self._connect() as connection:
            project = self._project(connection, project_id, tenant_id)
            project["source_count"] = connection.execute(
                "SELECT COUNT(*) FROM rag_source WHERE project_id=? AND tenant_id=? AND deleted_at IS NULL",
                (project_id, tenant_id),
            ).fetchone()[0]
            return project

    def update_project(
        self,
        project_id: str,
        *,
        tenant_id: str = "personal",
        name: str | None = None,
        description: str | None = None,
    ) -> dict[str, Any]:
        if name is not None and not name.strip():
            raise ValueError("name cannot be empty")
        with self._lock, self._connect() as connection:
            current = self._project(connection, project_id, tenant_id)
            connection.execute(
                "UPDATE rag_project SET name=?,description=?,updated_at=? WHERE id=? AND tenant_id=?",
                (
                    name.strip() if name is not None else current["name"],
                    description.strip() if description is not None else current["description"],
                    _now(),
                    project_id,
                    tenant_id,
                ),
            )
            return self._project(connection, project_id, tenant_id)

    def delete_project(self, project_id: str, tenant_id: str = "personal") -> None:
        """Soft-delete the project and its sources; drop its versions from disk.

        Spec §4.3: deleting a project deletes its versions. The project and
        source rows stay as a soft delete (every lookup filters them out), but
        a corpus version or job still queued/running — whose daemon thread is
        gone or will report back later — is closed as `failed` so nothing
        hangs, and the on-disk trees (materialized corpora under
        `corpus_root`, source blobs under `data_dir`) are removed so vectors
        and files do not linger orphaned.
        """
        timestamp = _now()
        tenant_hash = hashlib.sha256(tenant_id.encode()).hexdigest()[:20]
        with self._lock, self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            connection.execute(
                "UPDATE rag_project SET deleted_at=?,updated_at=? WHERE id=? AND tenant_id=?",
                (timestamp, timestamp, project_id, tenant_id),
            )
            connection.execute(
                "UPDATE rag_source SET deleted_at=?,updated_at=? "
                "WHERE project_id=? AND tenant_id=? AND deleted_at IS NULL",
                (timestamp, timestamp, project_id, tenant_id),
            )
            connection.execute(
                "UPDATE rag_corpus_version SET status='failed',error=?,completed_at=? "
                "WHERE project_id=? AND tenant_id=? AND status IN ('queued','running')",
                ("project deleted", timestamp, project_id, tenant_id),
            )
            connection.execute(
                "UPDATE rag_ingestion_job SET status='failed',error=?,completed_at=? "
                "WHERE project_id=? AND tenant_id=? AND status IN ('queued','running')",
                ("project deleted", timestamp, project_id, tenant_id),
            )
        shutil.rmtree(self.corpus_root / tenant_hash / project_id, ignore_errors=True)
        shutil.rmtree(self._tenant_dir(tenant_id) / project_id, ignore_errors=True)

    # ── Sources ─────────────────────────────────────────────────────────

    def add_source(
        self,
        project_id: str,
        *,
        filename: str,
        media_type: str,
        content: bytes,
        tenant_id: str = "personal",
        max_bytes: int = DEFAULT_MAX_SOURCE_BYTES,
    ) -> dict[str, Any]:
        if not filename or Path(filename).name != filename or "\\" in filename:
            raise ValueError("filename must not contain a path")
        # Caracteres de control (saltos de línea incluidos): el nombre acaba en
        # el manifiesto de MonkeyGrab, en las citas y en los logs.
        if len(filename) > 200 or any(ord(ch) < 32 or ord(ch) == 127 for ch in filename):
            raise ValueError("invalid filename")
        suffix = Path(filename).suffix.lower()
        if suffix not in SUPPORTED_SOURCE_SUFFIXES:
            raise ValueError("projects supports only .pdf, .txt, .md and .markdown")
        normalized_type = (media_type or "application/octet-stream").split(";", 1)[0]
        if normalized_type not in SUPPORTED_MEDIA_TYPES:
            raise ValueError(f"unsupported media type: {normalized_type}")
        if not content:
            raise ValueError("source is empty")
        if len(content) > max_bytes:
            raise ValueError(f"source exceeds the {max_bytes} byte limit")
        if suffix == ".pdf":
            if not content.startswith(b"%PDF"):
                raise ValueError("source is not a PDF")
            normalized_type = "application/pdf"
        else:
            try:
                content.decode("utf-8-sig")
            except UnicodeDecodeError as exc:
                raise ValueError("source must be UTF-8 text") from exc

        source_id = _new_id("src")
        timestamp = _now()
        digest = hashlib.sha256(content).hexdigest()
        project_dir = self._tenant_dir(tenant_id) / project_id
        project_dir.mkdir(parents=True, exist_ok=True)
        storage_path = project_dir / f"{source_id}{suffix}"

        with self._lock, self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            storage_path.write_bytes(content)
            try:
                connection.execute(
                    "INSERT INTO rag_source(id,project_id,tenant_id,original_name,media_type,storage_path,"
                    "checksum_sha256,size_bytes,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        source_id,
                        project_id,
                        tenant_id,
                        filename,
                        normalized_type,
                        str(storage_path),
                        digest,
                        len(content),
                        "pending",
                        timestamp,
                        timestamp,
                    ),
                )
            except Exception:
                storage_path.unlink(missing_ok=True)
                raise
            connection.execute("UPDATE rag_project SET updated_at=? WHERE id=?", (timestamp, project_id))
            return dict(connection.execute("SELECT * FROM rag_source WHERE id=?", (source_id,)).fetchone())

    def _tenant_dir(self, tenant_id: str) -> Path:
        return self.data_dir / hashlib.sha256(tenant_id.encode()).hexdigest()[:20]

    def list_sources(self, project_id: str, tenant_id: str = "personal") -> list[dict[str, Any]]:
        with self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            rows = connection.execute(
                "SELECT id,project_id,tenant_id,original_name,media_type,checksum_sha256,size_bytes,"
                "status,error,created_at,updated_at FROM rag_source "
                "WHERE project_id=? AND tenant_id=? AND deleted_at IS NULL ORDER BY created_at",
                (project_id, tenant_id),
            ).fetchall()
            return [dict(row) for row in rows]

    def source_file(self, project_id: str, source_id: str, tenant_id: str = "personal") -> tuple[Path, str, str]:
        """El fichero guardado de una fuente, para verlo: (ruta, tipo, nombre original).

        La ruta sale de la base, nunca de la petición, y aun así se exige que
        caiga dentro de la carpeta de fuentes: una fila manipulada no saca
        ficheros de otro sitio.
        """
        with self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            row = connection.execute(
                "SELECT storage_path, media_type, original_name FROM rag_source "
                "WHERE id=? AND project_id=? AND tenant_id=? AND deleted_at IS NULL",
                (source_id, project_id, tenant_id),
            ).fetchone()
        if row is None:
            raise KeyError("source not found")
        path = Path(row["storage_path"]).resolve()
        if not path.is_relative_to(self.data_dir.resolve()) or not path.is_file():
            raise KeyError("source not found")
        return path, row["media_type"], row["original_name"]

    def active_sources(self, project_id: str, tenant_id: str = "personal") -> list[dict[str, Any]]:
        """Sources with their storage path, for the engine that materializes a corpus."""
        with self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            rows = connection.execute(
                "SELECT * FROM rag_source WHERE project_id=? AND tenant_id=? AND deleted_at IS NULL "
                "ORDER BY created_at",
                (project_id, tenant_id),
            ).fetchall()
            return [dict(row) for row in rows]

    def delete_source(self, project_id: str, source_id: str, tenant_id: str = "personal") -> None:
        timestamp = _now()
        with self._lock, self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            result = connection.execute(
                "UPDATE rag_source SET deleted_at=?,updated_at=? "
                "WHERE id=? AND project_id=? AND tenant_id=? AND deleted_at IS NULL",
                (timestamp, timestamp, source_id, project_id, tenant_id),
            )
            if result.rowcount == 0:
                raise KeyError("source not found")
            connection.execute("UPDATE rag_project SET updated_at=? WHERE id=?", (timestamp, project_id))

    # ── Corpus versions and jobs ────────────────────────────────────────

    def corpus_dir(self, tenant_id: str, project_id: str, corpus_id: str) -> Path:
        directory = self.corpus_root / hashlib.sha256(tenant_id.encode()).hexdigest()[:20] / project_id / corpus_id
        directory.mkdir(parents=True, exist_ok=True)
        return directory

    def create_corpus_version(
        self, project_id: str, tenant_id: str = "personal"
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        corpus_id = _new_id("corpus")
        job_id = _new_id("job")
        created_at = _now()
        with self._lock, self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            count = connection.execute(
                "SELECT COUNT(*) FROM rag_source WHERE project_id=? AND tenant_id=? AND deleted_at IS NULL",
                (project_id, tenant_id),
            ).fetchone()[0]
            if not count:
                raise ValueError("project has no active sources to index")
            connection.execute(
                "INSERT INTO rag_corpus_version(id,project_id,tenant_id,engine_profile,status,source_count,created_at) "
                "VALUES(?,?,?,?,?,?,?)",
                (corpus_id, project_id, tenant_id, RAG_PROFILE, "queued", count, created_at),
            )
            connection.execute(
                "INSERT INTO rag_ingestion_job(id,project_id,tenant_id,corpus_version_id,status,source_count,created_at) "
                "VALUES(?,?,?,?,?,?,?)",
                (job_id, project_id, tenant_id, corpus_id, "queued", count, created_at),
            )
            corpus = dict(connection.execute("SELECT * FROM rag_corpus_version WHERE id=?", (corpus_id,)).fetchone())
            job = dict(connection.execute("SELECT * FROM rag_ingestion_job WHERE id=?", (job_id,)).fetchone())
        self.corpus_dir(tenant_id, project_id, corpus_id)
        return corpus, job

    def set_corpus_manifest(self, corpus_id: str, manifest: dict[str, str]) -> None:
        with self._lock, self._connect() as connection:
            connection.execute(
                "UPDATE rag_corpus_version SET manifest_json=? WHERE id=?",
                (json.dumps(manifest, ensure_ascii=False), corpus_id),
            )

    def mark_job_running(self, job_id: str) -> None:
        timestamp = _now()
        with self._lock, self._connect() as connection:
            connection.execute(
                "UPDATE rag_ingestion_job SET status='running',started_at=? WHERE id=?", (timestamp, job_id)
            )
            connection.execute(
                "UPDATE rag_corpus_version SET status='running' "
                "WHERE id=(SELECT corpus_version_id FROM rag_ingestion_job WHERE id=?)",
                (job_id,),
            )

    def complete_corpus(self, corpus_id: str, job_id: str, *, chunk_count: int, source_ids: list[str]) -> None:
        completed_at = _now()
        with self._lock, self._connect() as connection:
            connection.execute(
                "UPDATE rag_corpus_version SET status='completed',chunk_count=?,completed_at=? WHERE id=?",
                (chunk_count, completed_at, corpus_id),
            )
            connection.execute(
                "UPDATE rag_ingestion_job SET status='completed',chunk_count=?,completed_at=? WHERE id=?",
                (chunk_count, completed_at, job_id),
            )
            for source_id in source_ids:
                connection.execute(
                    "UPDATE rag_source SET status='indexed',error=NULL,updated_at=? WHERE id=?",
                    (completed_at, source_id),
                )
            connection.execute(
                "UPDATE rag_project SET updated_at=? WHERE id=(SELECT project_id FROM rag_corpus_version WHERE id=?)",
                (completed_at, corpus_id),
            )

    def fail_corpus(self, corpus_id: str, job_id: str, *, error: str) -> None:
        failed_at = _now()
        with self._lock, self._connect() as connection:
            connection.execute(
                "UPDATE rag_corpus_version SET status='failed',error=?,completed_at=? WHERE id=?",
                (error, failed_at, corpus_id),
            )
            connection.execute(
                "UPDATE rag_ingestion_job SET status='failed',error=?,completed_at=? WHERE id=?",
                (error, failed_at, job_id),
            )

    def latest_completed_corpus(self, project_id: str, tenant_id: str = "personal") -> dict[str, Any] | None:
        with self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            row = connection.execute(
                "SELECT * FROM rag_corpus_version WHERE project_id=? AND tenant_id=? AND status='completed' "
                "ORDER BY completed_at DESC LIMIT 1",
                (project_id, tenant_id),
            ).fetchone()
        if row is None:
            return None
        corpus = dict(row)
        corpus["manifest"] = json.loads(corpus.get("manifest_json") or "{}")
        return corpus

    def get_ingestion_job(self, project_id: str, job_id: str, tenant_id: str = "personal") -> dict[str, Any]:
        with self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            row = connection.execute(
                "SELECT * FROM rag_ingestion_job WHERE id=? AND project_id=? AND tenant_id=?",
                (job_id, project_id, tenant_id),
            ).fetchone()
            if row is None:
                raise KeyError("ingestion job not found")
            return dict(row)

    # ── Answers ─────────────────────────────────────────────────────────

    def record_answer(
        self,
        project_id: str,
        tenant_id: str,
        corpus_id: str,
        *,
        question: str,
        answer: str,
        model: str,
        sources: list[dict[str, Any]],
        conversation_id: str | None = None,
    ) -> dict[str, Any]:
        """Persist an answer and its citations; documents map to source ids through the corpus manifest.

        `conversation_id` groups the answers of one Projects chat; without it
        the answer belongs to no conversation (asked from the main chat).
        """
        answer_id = _new_id("ans")
        timestamp = _now()
        with self._lock, self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            manifest_row = connection.execute(
                "SELECT manifest_json FROM rag_corpus_version WHERE id=? AND project_id=? AND tenant_id=?",
                (corpus_id, project_id, tenant_id),
            ).fetchone()
            if manifest_row is None:
                raise KeyError("corpus version not found")
            manifest = json.loads(manifest_row["manifest_json"] or "{}")
            connection.execute(
                "INSERT INTO rag_answer(id,project_id,tenant_id,corpus_version_id,question,answer,model,created_at,"
                "conversation_id) VALUES(?,?,?,?,?,?,?,?,?)",
                (answer_id, project_id, tenant_id, corpus_id, question, answer, model, timestamp, conversation_id),
            )
            for rank, source in enumerate(sources, start=1):
                # The engine normalizes citations, but a null page list or a
                # missing best_page must still persist with defaults instead of
                # raising after the answer's tokens were already emitted.
                pages = source.get("pages") or []
                if not isinstance(pages, list):
                    try:
                        pages = list(pages)
                    except TypeError:
                        pages = []
                try:
                    best_page = int(source.get("best_page") or 0)
                except (TypeError, ValueError):
                    best_page = 0
                # A citation without `document` persists with an empty name
                # instead of raising KeyError after the answer was recorded.
                document = source.get("document") or ""
                connection.execute(
                    "INSERT INTO rag_citation(id,answer_id,project_id,tenant_id,source_id,document,pages_json,"
                    "best_page,rank,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (
                        _new_id("cit"),
                        answer_id,
                        project_id,
                        tenant_id,
                        manifest.get(document),
                        document,
                        json.dumps(list(pages)),
                        best_page,
                        rank,
                        timestamp,
                    ),
                )
        return self.get_answer(project_id, answer_id, tenant_id)

    def get_answer(self, project_id: str, answer_id: str, tenant_id: str = "personal") -> dict[str, Any]:
        with self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            row = connection.execute(
                "SELECT * FROM rag_answer WHERE id=? AND project_id=? AND tenant_id=?",
                (answer_id, project_id, tenant_id),
            ).fetchone()
            if row is None:
                raise KeyError("answer not found")
            return self._with_citations(connection, dict(row))

    def list_answers(
        self,
        project_id: str,
        tenant_id: str = "personal",
        limit: int = 30,
        conversation_id: str | None = None,
    ) -> list[dict[str, Any]]:
        """Las últimas preguntas del proyecto con su respuesta y citas, de la más antigua a la última.

        Con `conversation_id`, sólo las de esa conversación: es lo que pinta un
        chat de Proyectos al abrirlo desde Recientes.
        """
        query = "SELECT * FROM rag_answer WHERE project_id=? AND tenant_id=?"
        params: list[Any] = [project_id, tenant_id]
        if conversation_id is not None:
            query += " AND conversation_id=?"
            params.append(conversation_id)
        with self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            rows = connection.execute(
                query + " ORDER BY created_at DESC LIMIT ?",
                (*params, max(1, min(limit, 200))),
            ).fetchall()
            return [self._with_citations(connection, dict(row)) for row in reversed(rows)]

    def list_conversations(self, tenant_id: str = "personal", limit: int = 50) -> list[dict[str, Any]]:
        """Los chats de Proyectos de todos los proyectos vivos, el más reciente primero.

        El título es la primera pregunta; así Recientes los muestra junto a los
        del chat principal y abrir uno lleva a su proyecto.
        """
        with self._connect() as connection:
            rows = connection.execute(
                """
                SELECT a.conversation_id AS id, a.project_id, p.name AS project_name,
                       MIN(a.created_at) AS created_at, MAX(a.created_at) AS updated_at,
                       COUNT(*) AS answer_count,
                       (SELECT f.question FROM rag_answer f
                        WHERE f.conversation_id = a.conversation_id AND f.tenant_id = a.tenant_id
                        ORDER BY f.created_at LIMIT 1) AS title
                FROM rag_answer a
                JOIN rag_project p ON p.id = a.project_id AND p.tenant_id = a.tenant_id
                WHERE a.tenant_id = ? AND a.conversation_id IS NOT NULL AND p.deleted_at IS NULL
                GROUP BY a.conversation_id, a.project_id
                ORDER BY updated_at DESC
                LIMIT ?
                """,
                (tenant_id, max(1, min(limit, 200))),
            ).fetchall()
            return [dict(row) for row in rows]

    def delete_conversation(self, project_id: str, conversation_id: str, tenant_id: str = "personal") -> None:
        """Borra un chat de Proyectos: sus respuestas y sus citas."""
        with self._lock, self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            ids = [
                row["id"]
                for row in connection.execute(
                    "SELECT id FROM rag_answer WHERE project_id=? AND tenant_id=? AND conversation_id=?",
                    (project_id, tenant_id, conversation_id),
                ).fetchall()
            ]
            if not ids:
                raise KeyError("conversation not found")
            marks = ",".join("?" * len(ids))
            connection.execute(f"DELETE FROM rag_citation WHERE answer_id IN ({marks})", ids)
            connection.execute(f"DELETE FROM rag_answer WHERE id IN ({marks})", ids)

    @staticmethod
    def _with_citations(connection: sqlite3.Connection, answer: dict[str, Any]) -> dict[str, Any]:
        citations = connection.execute(
            "SELECT source_id,document,pages_json,best_page,rank FROM rag_citation WHERE answer_id=? ORDER BY rank",
            (answer["id"],),
        ).fetchall()
        answer["citations"] = [
            {
                "source_id": c["source_id"],
                "document": c["document"],
                "pages": json.loads(c["pages_json"]),
                "best_page": c["best_page"],
                "rank": c["rank"],
            }
            for c in citations
        ]
        return answer

    def rag_status(self, project_id: str, tenant_id: str = "personal") -> dict[str, Any]:
        with self._connect() as connection:
            self._project(connection, project_id, tenant_id)
            corpus = connection.execute(
                "SELECT id,status,chunk_count,source_count,created_at,completed_at,error FROM rag_corpus_version "
                "WHERE project_id=? AND tenant_id=? ORDER BY created_at DESC LIMIT 1",
                (project_id, tenant_id),
            ).fetchone()
            job = connection.execute(
                "SELECT * FROM rag_ingestion_job WHERE project_id=? AND tenant_id=? ORDER BY created_at DESC LIMIT 1",
                (project_id, tenant_id),
            ).fetchone()
            # El índice que responde es el último completado: durante un reindexado
            # `corpus_version` ya es la versión nueva (a 0 fragmentos) y no sirve
            # para decir cuántos fragmentos hay listos.
            serving = connection.execute(
                "SELECT chunk_count FROM rag_corpus_version WHERE project_id=? AND tenant_id=? "
                "AND status='completed' ORDER BY completed_at DESC LIMIT 1",
                (project_id, tenant_id),
            ).fetchone()
            return {
                "project_id": project_id,
                "profile": RAG_PROFILE,
                "ready": serving is not None,
                "ready_chunk_count": serving["chunk_count"] if serving else 0,
                "corpus_version": dict(corpus) if corpus else None,
                "latest_job": dict(job) if job else None,
            }
