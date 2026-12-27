"""El resguardo de las charlas del escritorio.

La app las guarda en el localStorage de su ventana: si se borran sus datos o se reinstala, se pierden
(22/12). Acá queda una copia de cada una, tal cual la guarda la app, para recuperarlas en una ventana
que arranca vacía. No son las charlas del teléfono (`store.ChatStore`): ésas viven sólo en el host.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException

from ..agent_kernel._base import _ClosingConnection
from .store import default_chats_path

#: Una charla sin fotos (la app las saca antes) no llega ni cerca; frena un pedido roto.
MAX_CHAT_CHARS = 8_000_000


class DesktopChatStore:
    """Una copia por charla, en la misma base que las del teléfono. Segura entre hilos."""

    def __init__(self, path: Path | None = None) -> None:
        self.path = path or default_chats_path()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        with self._lock, self._connect() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute(
                "CREATE TABLE IF NOT EXISTS desktop_chat"
                " (id TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, body TEXT NOT NULL)"
            )

    def _connect(self) -> sqlite3.Connection:
        return sqlite3.connect(self.path, timeout=10.0, factory=_ClosingConnection)

    def index(self) -> dict[str, int]:
        """Qué charlas hay y de cuándo es cada copia, sin su contenido."""
        with self._lock, self._connect() as conn:
            return dict(conn.execute("SELECT id, updated_at FROM desktop_chat").fetchall())

    def all(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute("SELECT body FROM desktop_chat ORDER BY updated_at DESC").fetchall()
        return [json.loads(body) for (body,) in rows]

    def save(self, chat_id: str, updated_at: int, body: str) -> None:
        """Guarda la copia. Una más vieja que la que hay no la pisa: puede venir de otra ventana."""
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO desktop_chat (id, updated_at, body) VALUES (?, ?, ?)"
                " ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, body = excluded.body"
                " WHERE excluded.updated_at >= desktop_chat.updated_at",
                (chat_id, updated_at, body),
            )

    def delete(self, chat_id: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM desktop_chat WHERE id = ?", (chat_id,))


def build_desktop_chats_router(store: DesktopChatStore) -> APIRouter:
    router = APIRouter()

    @router.get("/v1/desktop-chats")
    def list_chats() -> dict[str, Any]:
        return {"chats": store.all()}

    @router.get("/v1/desktop-chats/index")
    def index() -> dict[str, Any]:
        return {"updated": store.index()}

    @router.put("/v1/desktop-chats/{chat_id}")
    def save(chat_id: str, chat: dict[str, Any]) -> dict[str, bool]:
        updated_at = chat.get("updatedAt")
        if chat.get("id") != chat_id or type(updated_at) is not int or not isinstance(chat.get("messages"), list):
            raise HTTPException(status_code=422, detail="Esa charla no tiene la forma de siempre.")
        body = json.dumps(chat, ensure_ascii=False)
        if len(body) > MAX_CHAT_CHARS:
            raise HTTPException(status_code=413, detail="Esa charla es demasiado grande para guardarla.")
        store.save(chat_id, updated_at, body)
        return {"ok": True}

    @router.delete("/v1/desktop-chats/{chat_id}")
    def delete(chat_id: str) -> dict[str, bool]:
        store.delete(chat_id)
        return {"ok": True}

    return router
