"""Tipos del historial local y su mapeo desde filas SQLite.

Separado de `history_store` para que el store quede como repositorio puro
(schema + queries) y los tipos de registro se puedan importar sin arrastrar
sqlite3 ni la conexión.
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass


@dataclass(frozen=True)
class ChatSummary:
    """Cabecera de una sesión de chat."""

    id: str
    title: str
    started_at: str
    ended_at: str | None
    message_count: int


@dataclass(frozen=True)
class ChatMessage:
    """Un mensaje persistido de una sesión."""

    id: int
    session_id: str
    role: str
    content: str
    created_at: str
    turn_index: int


@dataclass(frozen=True)
class SearchHit:
    """Resultado de búsqueda FTS5 sobre los mensajes."""

    session_id: str
    message_id: int
    role: str
    content: str
    created_at: str
    score: float


@dataclass(frozen=True)
class ChatHistoryStats:
    """Contadores agregados de todo el historial."""

    session_count: int
    message_count: int
    first_started_at: str | None
    last_started_at: str | None


@dataclass(frozen=True)
class ChatExport:
    """Una sesión completa (cabecera + mensajes) lista para exportar."""

    summary: ChatSummary
    messages: list[ChatMessage]


@dataclass(frozen=True)
class DeletedChatSession:
    """Resultado de borrar una sesión."""

    session_deleted: bool
    message_count: int


def row_to_summary(row: sqlite3.Row) -> ChatSummary:
    """Mapea una fila de `chat_sessions` a `ChatSummary`."""
    return ChatSummary(
        id=str(row["id"]),
        title=str(row["title"]),
        started_at=str(row["started_at"]),
        ended_at=row["ended_at"],
        message_count=int(row["message_count"]),
    )


def row_to_message(row: sqlite3.Row) -> ChatMessage:
    """Mapea una fila de `chat_messages` a `ChatMessage`."""
    return ChatMessage(
        id=int(row["id"]),
        session_id=str(row["session_id"]),
        role=str(row["role"]),
        content=str(row["content"]),
        created_at=str(row["created_at"]),
        turn_index=int(row["turn_index"]),
    )
