"""Tests para CLI de historial."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from typer.testing import CliRunner

from daimon_core.history_cli import history_app
from daimon_core.history_store import ChatHistoryStore

runner = CliRunner()


def test_history_cli_list_show_and_search(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = ChatHistoryStore(tmp_path / "chats.db")
    session_id = store.start_session()
    store.record_turn(session_id, "hola historial", "respuesta memorable")
    store.finish_session(session_id)
    monkeypatch.setattr(ChatHistoryStore, "default", classmethod(lambda cls: store))

    listed = runner.invoke(history_app, ["list"])
    shown = runner.invoke(history_app, ["show", session_id[:12]])
    searched = runner.invoke(history_app, ["search", "memorable"])

    assert listed.exit_code == 0
    assert session_id[:12] in listed.output
    assert shown.exit_code == 0
    assert "hola historial" in shown.output
    assert searched.exit_code == 0
    assert "respuesta memorable" in searched.output


def test_history_cli_stats_export_and_delete(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = ChatHistoryStore(tmp_path / "chats.db")
    session_id = store.start_session()
    store.record_turn(session_id, "hola export", "respuesta export")
    monkeypatch.setattr(ChatHistoryStore, "default", classmethod(lambda cls: store))

    stats = runner.invoke(history_app, ["stats"])
    exported_md = runner.invoke(history_app, ["export", session_id[:12]])
    exported_json = runner.invoke(
        history_app, ["export", session_id[:12], "--format", "json"]
    )
    delete_without_confirm = runner.invoke(history_app, ["delete", session_id[:12]])
    deleted = runner.invoke(
        history_app, ["delete", session_id[:12], "--confirm", session_id[:12]]
    )

    assert stats.exit_code == 0
    assert "sesiones" in stats.output
    assert exported_md.exit_code == 0
    assert "# hola export" in exported_md.output
    assert exported_json.exit_code == 0
    payload = json.loads(exported_json.output)
    assert payload["session"]["id"] == session_id
    assert payload["messages"][0]["content"] == "hola export"
    assert delete_without_confirm.exit_code == 1
    assert "--confirm" in delete_without_confirm.output
    assert deleted.exit_code == 0
    assert "Sesión borrada" in deleted.output
    assert store.get_session(session_id) is None


def test_history_cli_export_json_largo_es_parseable(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """El JSON exportado no debe pasar por el wrapping de rich."""
    store = ChatHistoryStore(tmp_path / "chats.db")
    session_id = store.start_session()
    long_user = "x" * 300
    long_reply = "respuesta larga " * 20
    store.record_turn(session_id, long_user, long_reply)
    monkeypatch.setattr(ChatHistoryStore, "default", classmethod(lambda cls: store))

    result = runner.invoke(history_app, ["export", session_id[:12], "--format", "json"])

    assert result.exit_code == 0
    payload = json.loads(result.output)
    assert payload["session"]["id"] == session_id
    assert payload["messages"][0]["content"] == long_user
    assert payload["messages"][1]["content"] == long_reply
    assert "\x1b" not in result.output


def test_history_cli_export_rejects_bad_format(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = ChatHistoryStore(tmp_path / "chats.db")
    session_id = store.start_session()
    monkeypatch.setattr(ChatHistoryStore, "default", classmethod(lambda cls: store))

    result = runner.invoke(history_app, ["export", session_id[:12], "--format", "xml"])

    assert result.exit_code == 1
    assert "Formato no soportado" in result.output


def test_history_cli_empty_search_exits_ok(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = ChatHistoryStore(tmp_path / "chats.db")
    monkeypatch.setattr(ChatHistoryStore, "default", classmethod(lambda cls: store))

    result = runner.invoke(history_app, ["search", "nada"])

    assert result.exit_code == 0
    assert "Sin resultados" in result.output
