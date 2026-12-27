"""Tests para historial local SQLite/FTS5."""

from __future__ import annotations

from pathlib import Path

from daimon_core.history_store import ChatHistoryStore, _to_fts_query


def test_history_store_records_turns_and_lists_sessions(tmp_path: Path) -> None:
    store = ChatHistoryStore(tmp_path / "chats.db")
    session_id = store.start_session()

    store.record_turn(session_id, "hola mundo", "buenas")
    store.record_turn(session_id, "segundo turno", "respuesta")
    store.finish_session(session_id)

    sessions = store.list_sessions()
    assert len(sessions) == 1
    assert sessions[0].id == session_id
    assert sessions[0].title == "hola mundo"
    assert sessions[0].message_count == 4
    assert sessions[0].ended_at is not None

    messages = store.get_messages(session_id)
    assert [message.role for message in messages] == [
        "user",
        "assistant",
        "user",
        "assistant",
    ]
    assert messages[0].turn_index == 1
    assert messages[2].turn_index == 2


def test_history_store_searches_content(tmp_path: Path) -> None:
    store = ChatHistoryStore(tmp_path / "chats.db")
    first = store.start_session()
    second = store.start_session()
    store.record_turn(first, "tema espectral", "respuesta con svd")
    store.record_turn(second, "otra cosa", "sin match")

    hits = store.search("espectral", limit=10)

    assert len(hits) == 1
    assert hits[0].session_id == first
    assert hits[0].role == "user"
    assert "espectral" in hits[0].content


def test_history_store_stats_export_and_delete(tmp_path: Path) -> None:
    store = ChatHistoryStore(tmp_path / "chats.db")
    first = store.start_session()
    second = store.start_session()
    store.record_turn(first, "exportame", "listo para exportar")
    store.record_turn(second, "queda", "intacto")

    stats = store.stats()
    exported = store.export_session(first)
    deleted = store.delete_session(first)

    assert stats.session_count == 2
    assert stats.message_count == 4
    assert stats.first_started_at is not None
    assert stats.last_started_at is not None
    assert exported is not None
    assert exported.summary.id == first
    assert [message.role for message in exported.messages] == ["user", "assistant"]
    assert deleted.session_deleted
    assert deleted.message_count == 2
    assert store.get_session(first) is None
    assert store.get_session(second) is not None
    assert store.search("exportame") == []


def test_history_store_delete_missing_session(tmp_path: Path) -> None:
    store = ChatHistoryStore(tmp_path / "chats.db")

    deleted = store.delete_session("missing")

    assert not deleted.session_deleted
    assert deleted.message_count == 0


def test_history_store_search_query_is_sanitized() -> None:
    assert _to_fts_query('hola OR "x"') == '"hola" AND "OR" AND "x"'
    assert _to_fts_query("   ") == ""


def test_history_store_get_messages_limit_returns_most_recent(
    tmp_path: Path,
) -> None:
    store = ChatHistoryStore(tmp_path / "chats.db")
    session_id = store.start_session()
    for index in range(1, 4):
        store.record_turn(session_id, f"user-{index}", f"assistant-{index}")

    messages = store.get_messages(session_id, limit=2)

    # El límite debe conservar la ventana reciente y el orden cronológico.
    assert [message.content for message in messages] == ["user-3", "assistant-3"]


def test_history_store_clamps_limits(tmp_path: Path) -> None:
    store = ChatHistoryStore(tmp_path / "chats.db")
    for index in range(3):
        session_id = store.start_session(f"s{index}")
        store.record_turn(session_id, f"u{index}", f"a{index}")

    assert len(store.list_sessions(limit=0)) == 1
    assert len(store.get_messages(session_id, limit=0)) == 1
