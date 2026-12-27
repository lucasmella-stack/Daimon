"""Las charlas con Daimon que se guardan en el host.

Hasta ahora cada charla vivía sólo en la ventana que la abrió (el localStorage del escritorio).
El teléfono necesita encontrarlas en otro lado, y el espejo del servidor (spec
2026-11-24-movil-daimon §7) también: por eso se guardan acá, con un `updated_at` por charla.

El espejo: cada cambio de una charla le pone el número siguiente de esta
base (`rev`). Quien copia pide «lo que cambió después del número N» (`changes`) y suma lo que le falta
(`merge`). Los mensajes se agregan o se borran, no se editan: juntar dos copias es unirlas, sin perder nada.
"""

from __future__ import annotations

import os
import sqlite3
import threading
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from ..agent_kernel._base import _ClosingConnection, _new_id, _now
from ..paths import data_dir

# El título sale del primer mensaje, recortado: es lo que se ve en la lista.
TITLE_MAX = 60
#: Cuánto texto lleva una tanda de la copia: el relevo corta en 25 MB, ya cifrado y en base64.
BATCH_CHARS = 4_000_000


def default_chats_path() -> Path:
    return Path(os.environ.get("DAIMON_CHATS_DB") or data_dir() / "chats.db")


def title_from(text: str) -> str:
    """La primera línea con texto, recortada a `TITLE_MAX` sin partir una palabra si se puede."""
    first = next((line.strip() for line in text.splitlines() if line.strip()), "")
    if len(first) <= TITLE_MAX:
        return first
    cut = first[:TITLE_MAX].rsplit(" ", 1)[0] or first[:TITLE_MAX]
    return f"{cut}…"


def _chat(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "title": row["title"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "last_message": row["last_message"] or "",
    }


def _message(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "seq": row["seq"],
        "chat_id": row["chat_id"],
        "role": row["role"],
        "content": row["content"],
        "private": bool(row["private"]),
        "status": row["status"],
        "error": row["error"],
        "created_at": row["created_at"],
    }


class ChatStore:
    """Persistencia de las charlas. Una instancia por proceso; segura entre hilos."""

    def __init__(self, path: Path | None = None) -> None:
        self.path = path or default_chats_path()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        with self._lock, self._connect() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS chat (
                  id TEXT PRIMARY KEY, title TEXT NOT NULL,
                  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS chat_message (
                  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
                  chat_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
                  private INTEGER NOT NULL, status TEXT NOT NULL, error TEXT NOT NULL,
                  created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_chat_message_chat ON chat_message(chat_id, seq);
                CREATE TABLE IF NOT EXISTS chat_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS chat_gone (id TEXT PRIMARY KEY, rev INTEGER NOT NULL);
                """
            )
            self._prepare_mirror(conn)

    @staticmethod
    def _prepare_mirror(conn: sqlite3.Connection) -> None:
        """La numeración de los cambios. Las charlas que ya estaban toman los primeros números."""
        if "rev" not in {row["name"] for row in conn.execute("PRAGMA table_info(chat)")}:
            conn.execute("ALTER TABLE chat ADD COLUMN rev INTEGER NOT NULL DEFAULT 0")
            conn.execute("UPDATE chat SET rev = rowid")
        conn.execute("INSERT OR IGNORE INTO chat_meta SELECT 'rev', COALESCE(MAX(rev), 0) FROM chat")
        conn.execute("INSERT OR IGNORE INTO chat_meta VALUES ('origin', ?)", (_new_id("base"),))

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=10.0, factory=_ClosingConnection)
        conn.row_factory = sqlite3.Row
        return conn

    @staticmethod
    def _next_rev(conn: sqlite3.Connection) -> int:
        conn.execute("UPDATE chat_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev'")
        return int(conn.execute("SELECT value FROM chat_meta WHERE key = 'rev'").fetchone()["value"])

    def _touch(self, conn: sqlite3.Connection, chat_id: str) -> None:
        conn.execute("UPDATE chat SET rev = ? WHERE id = ?", (self._next_rev(conn), chat_id))

    def _bury(self, conn: sqlite3.Connection, ids: list[str]) -> None:
        """Anota lo borrado: sin esto, la otra copia lo traería de vuelta."""
        conn.executemany(
            "INSERT OR IGNORE INTO chat_gone (id, rev) VALUES (?, ?)", [(gone, self._next_rev(conn)) for gone in ids]
        )

    _CHAT_SELECT = """
        SELECT c.*, (
          SELECT m.content FROM chat_message m WHERE m.chat_id = c.id AND m.status = 'ok'
          ORDER BY m.created_at DESC, m.seq DESC LIMIT 1
        ) AS last_message
        FROM chat c
    """

    def list_chats(self) -> list[dict[str, Any]]:
        """Las charlas, la que se movió último primero."""
        with self._lock, self._connect() as conn:
            rows = conn.execute(f"{self._CHAT_SELECT} ORDER BY c.updated_at DESC, c.id DESC").fetchall()
        return [_chat(row) for row in rows]

    def create_chat(self) -> dict[str, Any]:
        now = _now()
        chat_id = _new_id("chat")
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO chat (id, title, created_at, updated_at) VALUES (?, '', ?, ?)",
                (chat_id, now, now),
            )
            self._touch(conn, chat_id)
        chat = self.get_chat(chat_id)
        assert chat is not None
        return chat

    def get_chat(self, chat_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(f"{self._CHAT_SELECT} WHERE c.id = ?", (chat_id,)).fetchone()
        return _chat(row) if row else None

    def delete_chat(self, chat_id: str) -> bool:
        with self._lock, self._connect() as conn:
            gone = conn.execute("DELETE FROM chat WHERE id = ?", (chat_id,)).rowcount
            conn.execute("DELETE FROM chat_message WHERE chat_id = ?", (chat_id,))
            if gone:
                self._bury(conn, [chat_id])
        return gone > 0

    def messages(self, chat_id: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                # Por la hora y no por `seq`: lo que llega del espejo se guarda después de haberse dicho.
                "SELECT * FROM chat_message WHERE chat_id = ? ORDER BY created_at, seq",
                (chat_id,),
            ).fetchall()
        return [_message(row) for row in rows]

    def drop_after(self, chat_id: str, seq: int) -> int:
        """Borra lo que vino después de un mensaje (la respuesta a reintentar). Devuelve cuántos."""
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT m.id FROM chat_message m, chat_message last
                WHERE last.seq = ? AND m.chat_id = ? AND (m.created_at, m.seq) > (last.created_at, last.seq)
                """,
                (seq, chat_id),
            ).fetchall()
            ids = [row["id"] for row in rows]
            if ids:
                conn.executemany("DELETE FROM chat_message WHERE id = ?", [(gone,) for gone in ids])
                self._bury(conn, ids)
                self._touch(conn, chat_id)
        return len(ids)

    def add_message(
        self,
        chat_id: str,
        role: str,
        content: str,
        *,
        private: bool = False,
        status: str = "ok",
        error: str = "",
    ) -> dict[str, Any]:
        """Guarda un mensaje y mueve la charla al frente. El primer pedido le pone título."""
        message_id = _new_id("cmsg")
        with self._lock, self._connect() as conn:
            now = self._after_last(conn, chat_id)
            conn.execute(
                "INSERT INTO chat_message (id, chat_id, role, content, private, status, error, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (message_id, chat_id, role, content, int(private), status, error, now),
            )
            conn.execute("UPDATE chat SET updated_at = ? WHERE id = ?", (now, chat_id))
            if role == "user":
                conn.execute("UPDATE chat SET title = ? WHERE id = ? AND title = ''", (title_from(content), chat_id))
            self._touch(conn, chat_id)
            row = conn.execute("SELECT * FROM chat_message WHERE id = ?", (message_id,)).fetchone()
        return _message(row)

    @staticmethod
    def _after_last(conn: sqlite3.Connection, chat_id: str) -> str:
        """La hora de lo que se dice ahora: nunca antes de lo último de la charla.

        El orden es la hora. Con el reloj corrido (la otra copia adelantada, una corrección) una pregunta nueva
        quedaba antes que las viejas, y «reintentar» borraba la respuesta de otra.
        """
        now = _now()
        last = conn.execute("SELECT MAX(created_at) AS at FROM chat_message WHERE chat_id = ?", (chat_id,)).fetchone()[
            "at"
        ]
        if last is None or now > last:
            return now
        return (datetime.fromisoformat(last) + timedelta(microseconds=1)).isoformat(timespec="microseconds")

    def position(self) -> tuple[str, int]:
        """Qué base es y por qué número va."""
        with self._lock, self._connect() as conn:
            meta = {row["key"]: row["value"] for row in conn.execute("SELECT key, value FROM chat_meta")}
        return meta["origin"], int(meta["rev"])

    def changes(self, since: int, *, limit: int = 20) -> dict[str, Any]:
        """Lo que cambió después de `since`, de a `limit` charlas. Lo privado no sale de esta base."""
        with self._lock, self._connect() as conn:
            meta = {row["key"]: row["value"] for row in conn.execute("SELECT key, value FROM chat_meta")}
            # De a tandas que entren en un pedido del relevo: por cantidad y por tamaño, y siempre al menos una.
            rows: list[sqlite3.Row] = []
            size = 0
            more = False
            for row in conn.execute("SELECT * FROM chat WHERE rev > ? ORDER BY rev LIMIT ?", (since, limit + 1)):
                size += conn.execute(
                    "SELECT COALESCE(SUM(LENGTH(content)), 0) AS n FROM chat_message WHERE chat_id = ?", (row["id"],)
                ).fetchone()["n"]
                if len(rows) == limit or (rows and size > BATCH_CHARS):
                    more = True
                    break
                rows.append(row)
            upto = rows[-1]["rev"] if more else int(meta["rev"])
            gone = conn.execute("SELECT id FROM chat_gone WHERE rev > ? AND rev <= ?", (since, upto)).fetchall()
            chats = [
                {
                    **{key: row[key] for key in ("id", "title", "created_at", "updated_at")},
                    "messages": [
                        {key: m[key] for key in ("id", "role", "content", "status", "error", "created_at")}
                        for m in conn.execute(
                            "SELECT * FROM chat_message WHERE chat_id = ? AND private = 0 ORDER BY created_at, seq",
                            (row["id"],),
                        )
                    ],
                }
                for row in rows
            ]
        return {
            "origin": meta["origin"],
            "rev": upto,
            "more": more,
            "chats": chats,
            "gone": [row["id"] for row in gone],
        }

    def merge(self, chats: list[dict[str, Any]], gone: list[str]) -> bool:
        """Suma lo que falta de la otra copia. Lo que se borró en cualquiera de las dos no vuelve.

        Devuelve si algo cambió; si no, el número no se mueve y las dos copias se quedan quietas.
        """
        changed = False
        with self._lock, self._connect() as conn:
            buried = {row["id"] for row in conn.execute("SELECT id FROM chat_gone")}
            fresh = [item for item in dict.fromkeys(gone) if item not in buried]
            for item in fresh:
                owner = conn.execute("SELECT chat_id FROM chat_message WHERE id = ?", (item,)).fetchone()
                conn.execute("DELETE FROM chat_message WHERE id = ? OR chat_id = ?", (item, item))
                conn.execute("DELETE FROM chat WHERE id = ?", (item,))
                if owner:
                    self._touch(conn, owner["chat_id"])
            self._bury(conn, fresh)
            buried.update(fresh)
            changed = bool(fresh)
            for chat in chats:
                if chat["id"] not in buried and self._merge_chat(conn, chat, buried):
                    self._touch(conn, chat["id"])
                    changed = True
        return changed

    @staticmethod
    def _merge_chat(conn: sqlite3.Connection, chat: dict[str, Any], buried: set[str]) -> bool:
        added = conn.execute(
            "INSERT OR IGNORE INTO chat (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (chat["id"], chat["title"], chat["created_at"], chat["updated_at"]),
        ).rowcount
        for m in chat["messages"]:
            if m["id"] in buried:
                continue
            added += conn.execute(
                "INSERT OR IGNORE INTO chat_message (id, chat_id, role, content, private, status, error, created_at)"
                " VALUES (?, ?, ?, ?, 0, ?, ?, ?)",
                (m["id"], chat["id"], m["role"], m["content"], m["status"], m["error"], m["created_at"]),
            ).rowcount
        added += conn.execute(
            "UPDATE chat SET title = ? WHERE id = ? AND title = '' AND ? != ''",
            (chat["title"], chat["id"], chat["title"]),
        ).rowcount
        conn.execute(
            "UPDATE chat SET updated_at = ? WHERE id = ? AND updated_at < ?",
            (chat["updated_at"], chat["id"], chat["updated_at"]),
        )
        return added > 0
