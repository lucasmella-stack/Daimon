"""Historial local de chats con SQLite + FTS5."""

from __future__ import annotations

import re
import sqlite3
import uuid
from collections.abc import Iterable
from datetime import datetime
from pathlib import Path

from .config import ensure_dirs
from .history_models import (
    ChatExport,
    ChatHistoryStats,
    ChatMessage,
    ChatSummary,
    DeletedChatSession,
    SearchHit,
    row_to_message,
    row_to_summary,
)

DEFAULT_LIMIT = 20
MAX_LIMIT = 200


class ChatHistoryStore:
    """Repositorio SQLite+FTS5 del historial local de chats."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._ensure_schema()

    @classmethod
    def default(cls) -> ChatHistoryStore:
        return cls(ensure_dirs().data_dir / "chats.db")

    def start_session(self, title: str | None = None) -> str:
        session_id = uuid.uuid4().hex
        now = _now()
        with self._connect() as db:
            db.execute(
                """
                INSERT INTO chat_sessions (id, title, started_at, message_count)
                VALUES (?, ?, ?, 0)
                """,
                (session_id, title or "Sin titulo", now),
            )
        return session_id

    def finish_session(self, session_id: str) -> None:
        with self._connect() as db:
            db.execute(
                "UPDATE chat_sessions SET ended_at = ? "
                "WHERE id = ? AND ended_at IS NULL",
                (_now(), session_id),
            )

    def record_turn(self, session_id: str, user_input: str, reply: str) -> None:
        now = _now()
        with self._connect() as db:
            row = db.execute(
                "SELECT title, message_count FROM chat_sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
            if row is None:
                return
            turn_index = int(row["message_count"]) // 2 + 1
            if int(row["message_count"]) == 0:
                db.execute(
                    "UPDATE chat_sessions SET title = ? WHERE id = ?",
                    (_make_title(user_input), session_id),
                )
            _insert_message(db, session_id, "user", user_input, now, turn_index)
            _insert_message(db, session_id, "assistant", reply, now, turn_index)
            db.execute(
                "UPDATE chat_sessions SET message_count = message_count + 2 "
                "WHERE id = ?",
                (session_id,),
            )

    def list_sessions(self, limit: int = DEFAULT_LIMIT) -> list[ChatSummary]:
        with self._connect() as db:
            rows = db.execute(
                """
                SELECT id, title, started_at, ended_at, message_count
                FROM chat_sessions
                ORDER BY started_at DESC
                LIMIT ?
                """,
                (_clamp_limit(limit),),
            ).fetchall()
        return [row_to_summary(row) for row in rows]

    def get_session(self, session_id: str) -> ChatSummary | None:
        with self._connect() as db:
            row = db.execute(
                """
                SELECT id, title, started_at, ended_at, message_count
                FROM chat_sessions
                WHERE id = ?
                """,
                (session_id,),
            ).fetchone()
        return row_to_summary(row) if row is not None else None

    def get_messages(
        self, session_id: str, limit: int = MAX_LIMIT
    ) -> list[ChatMessage]:
        with self._connect() as db:
            rows = db.execute(
                """
                SELECT id, session_id, role, content, created_at, turn_index
                FROM chat_messages
                WHERE session_id = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (session_id, _clamp_limit(limit)),
            ).fetchall()
        # Se consulta del más reciente al más viejo para que el límite recorte
        # por el principio, pero se devuelve en orden cronológico ascendente.
        return [row_to_message(row) for row in reversed(rows)]

    def export_session(self, session_id: str) -> ChatExport | None:
        summary = self.get_session(session_id)
        if summary is None:
            return None
        with self._connect() as db:
            rows = db.execute(
                """
                SELECT id, session_id, role, content, created_at, turn_index
                FROM chat_messages
                WHERE session_id = ?
                ORDER BY id ASC
                """,
                (session_id,),
            ).fetchall()
        return ChatExport(
            summary=summary, messages=[row_to_message(row) for row in rows]
        )

    def stats(self) -> ChatHistoryStats:
        with self._connect() as db:
            row = db.execute(
                """
                SELECT
                    COUNT(*) AS session_count,
                    COALESCE(SUM(message_count), 0) AS message_count,
                    MIN(started_at) AS first_started_at,
                    MAX(started_at) AS last_started_at
                FROM chat_sessions
                """
            ).fetchone()
        if row is None:
            return ChatHistoryStats(0, 0, None, None)
        return ChatHistoryStats(
            session_count=int(row["session_count"]),
            message_count=int(row["message_count"]),
            first_started_at=row["first_started_at"],
            last_started_at=row["last_started_at"],
        )

    def delete_session(self, session_id: str) -> DeletedChatSession:
        with self._connect() as db:
            rows = db.execute(
                "SELECT id FROM chat_messages WHERE session_id = ?",
                (session_id,),
            ).fetchall()
            message_ids = [int(row["id"]) for row in rows]
            for message_id in message_ids:
                db.execute(
                    "DELETE FROM chat_messages_fts WHERE rowid = ?", (message_id,)
                )
            db.execute("DELETE FROM chat_messages WHERE session_id = ?", (session_id,))
            session_deleted = db.execute(
                "DELETE FROM chat_sessions WHERE id = ?",
                (session_id,),
            ).rowcount
        return DeletedChatSession(
            session_deleted=session_deleted == 1,
            message_count=len(message_ids),
        )

    def search(self, query: str, limit: int = DEFAULT_LIMIT) -> list[SearchHit]:
        fts_query = _to_fts_query(query)
        if not fts_query:
            return []
        with self._connect() as db:
            rows = db.execute(
                """
                SELECT
                    f.session_id,
                    m.id AS message_id,
                    m.role,
                    m.content,
                    m.created_at,
                    bm25(chat_messages_fts) AS score
                FROM chat_messages_fts AS f
                JOIN chat_messages AS m ON m.id = f.rowid
                WHERE chat_messages_fts MATCH ?
                ORDER BY score ASC
                LIMIT ?
                """,
                (fts_query, _clamp_limit(limit)),
            ).fetchall()
        return [
            SearchHit(
                session_id=str(row["session_id"]),
                message_id=int(row["message_id"]),
                role=str(row["role"]),
                content=str(row["content"]),
                created_at=str(row["created_at"]),
                score=float(row["score"]),
            )
            for row in rows
        ]

    def _ensure_schema(self) -> None:
        with self._connect() as db:
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS chat_sessions (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    started_at TEXT NOT NULL,
                    ended_at TEXT,
                    message_count INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS chat_messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id TEXT NOT NULL
                        REFERENCES chat_sessions(id) ON DELETE CASCADE,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    turn_index INTEGER NOT NULL
                );

                CREATE VIRTUAL TABLE IF NOT EXISTS chat_messages_fts
                USING fts5(session_id UNINDEXED, role UNINDEXED, content);
                """
            )

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        db.execute("PRAGMA journal_mode = WAL")
        return db


def _insert_message(
    db: sqlite3.Connection,
    session_id: str,
    role: str,
    content: str,
    created_at: str,
    turn_index: int,
) -> None:
    cursor = db.execute(
        """
        INSERT INTO chat_messages (session_id, role, content, created_at, turn_index)
        VALUES (?, ?, ?, ?, ?)
        """,
        (session_id, role, content, created_at, turn_index),
    )
    if cursor.lastrowid is None:
        raise RuntimeError("no se pudo guardar el mensaje en historial")
    message_id = int(cursor.lastrowid)
    db.execute(
        """
        INSERT INTO chat_messages_fts (rowid, session_id, role, content)
        VALUES (?, ?, ?, ?)
        """,
        (message_id, session_id, role, content),
    )


def _clamp_limit(limit: int) -> int:
    return max(1, min(limit, MAX_LIMIT))


def _make_title(text: str) -> str:
    clean = " ".join(text.split())
    if not clean:
        return "Sin titulo"
    return clean[:80]


def _to_fts_query(query: str) -> str:
    terms = list(_terms(query))
    return " AND ".join(f'"{term}"' for term in terms)


def _terms(query: str) -> Iterable[str]:
    for match in re.finditer(r"[\wáéíóúÁÉÍÓÚñÑ]+", query):
        term = match.group(0).strip().replace('"', "")
        if term:
            yield term


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")
