"""Tests for the best-effort misMEM persistent-memory client."""

from __future__ import annotations

import json
import os
import urllib.error
from datetime import UTC, datetime

import pytest

from daimon_host.mismem_client import (
    MisMemClient,
    MisMemViewerError,
    _parse_mcp_response,
    load_mismem_mcp_config,
)


def _mcp_text_response(payload: dict) -> dict:
    """Shape misMEM returns: result.content[0].text holds a JSON string."""
    return {
        "jsonrpc": "2.0",
        "id": 1,
        "result": {"content": [{"type": "text", "text": json.dumps(payload)}]},
    }


def test_parse_mcp_response_handles_sse_frames() -> None:
    raw = 'event: message\ndata: {"result": {"ok": true}}\n\n'
    assert _parse_mcp_response(raw) == {"result": {"ok": True}}


def test_recall_returns_hit_texts(monkeypatch: pytest.MonkeyPatch) -> None:
    client = MisMemClient(url="https://mem.example/mcp", auth="Basic x")
    captured: dict = {}

    def fake_call(name: str, arguments: dict) -> dict:
        captured["name"] = name
        captured["arguments"] = arguments
        return _mcp_text_response({"hits": [{"text": "Lucas usa pnpm"}, {"text": "deploy en Hetzner"}]})

    monkeypatch.setattr(client, "_tool_call", fake_call)
    out = client.recall("¿qué package manager uso?", limit=3, private=True)

    assert out == ["Lucas usa pnpm", "deploy en Hetzner"]
    assert captured["name"] == "recall"
    # Busca en toda la memoria: lo que decidiste en otro proyecto también sirve acá.
    assert "scope" not in captured["arguments"]
    assert captured["arguments"]["limit"] == 3


def test_recall_hits_keep_how_each_memory_was_found(monkeypatch: pytest.MonkeyPatch) -> None:
    client = MisMemClient(url="https://mem.example/mcp", auth="Basic x")
    monkeypatch.setattr(
        client,
        "_tool_call",
        lambda name, arguments: _mcp_text_response(
            {
                "hits": [
                    {"layer": "memory", "text": "PostgreSQL DATE parsing", "via": "semantic", "scope": "pc/api"},
                    {"layer": "episode", "text": "charla de ayer", "scope": "daimon"},
                    {"layer": "memory", "text": ""},
                ]
            }
        ),
    )

    assert client.recall_hits("zona horaria") == [
        {"text": "PostgreSQL DATE parsing", "via": "semantic", "scope": "pc/api", "layer": "memory", "saved": None},
        {"text": "charla de ayer", "via": None, "scope": "daimon", "layer": "episode", "saved": None},
    ]


def test_remember_still_saves_in_the_daimon_scope(monkeypatch: pytest.MonkeyPatch) -> None:
    client = MisMemClient(url="https://mem.example/mcp", auth="Basic x")
    captured: dict = {}
    monkeypatch.setattr(client, "_tool_call", lambda name, arguments: captured.update(arguments) or {})

    client.remember("charla", "Lucas prefiere pnpm")

    assert captured["scope"] == "daimon"


def test_recall_disabled_without_config() -> None:
    # Happy-path guard: no URL/auth -> disabled -> no network, empty result.
    client = MisMemClient(url="", auth="")
    assert client.enabled is False
    assert client.recall("anything") == []


def test_recall_swallows_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    client = MisMemClient(url="https://mem.example/mcp", auth="Basic x")

    def boom(name: str, arguments: dict) -> dict:
        raise OSError("network down")

    monkeypatch.setattr(client, "_tool_call", boom)
    # Best-effort: an error must never propagate into the chat turn.
    assert client.recall("query") == []


def test_remember_noop_when_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    client = MisMemClient(url="", auth="")
    called = False

    def fake_call(name: str, arguments: dict) -> dict:
        nonlocal called
        called = True
        return {}

    monkeypatch.setattr(client, "_tool_call", fake_call)
    client.remember("title", "content")
    assert called is False


def test_environment_is_resolved_lazily(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DAIMON_MISMEM_URL", raising=False)
    monkeypatch.delenv("DAIMON_MISMEM_AUTH", raising=False)
    client = MisMemClient()
    assert client.enabled is False

    monkeypatch.setenv("DAIMON_MISMEM_URL", "https://mem.example/mcp")
    monkeypatch.setenv("DAIMON_MISMEM_AUTH", "Basic late-config")

    assert client.enabled is True
    assert client.url == "https://mem.example/mcp"
    assert client.auth == "Basic late-config"


def test_healthcheck_uses_read_only_tools_list(monkeypatch: pytest.MonkeyPatch) -> None:
    client = MisMemClient(url="https://mem.example/mcp", auth="Basic x")
    captured: dict = {}

    def fake_rpc(method: str, params: dict) -> dict:
        captured["method"] = method
        captured["params"] = params
        return {"result": {"tools": [{"name": "recall"}]}}

    monkeypatch.setattr(client, "_rpc", fake_rpc)

    assert client.healthcheck(force=True) is True
    assert captured == {"method": "tools/list", "params": {}}
    assert client.status()["reachable"] is True


def test_viewer_json_keeps_auth_server_side_and_allow_lists_path(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = MisMemClient(url="https://mem.example/mcp", auth="Basic hidden")
    captured: dict = {}

    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return None

        def read(self, limit: int) -> bytes:
            return b'{"counts":{"episodes":3}}'

    def fake_urlopen(request, timeout):
        captured["url"] = request.full_url
        captured["authorization"] = request.headers["Authorization"]
        captured["timeout"] = timeout
        return Response()

    monkeypatch.setattr("urllib.request.urlopen", fake_urlopen)

    payload = client.viewer_json("recent", {"layer": "episode", "limit": 4})

    assert payload == {"counts": {"episodes": 3}}
    assert captured["url"] == ("https://mem.example/api/recent?layer=episode&limit=4")
    assert captured["authorization"] == "Basic hidden"
    with pytest.raises(ValueError, match="unsupported"):
        client.viewer_json("../../secrets")


def test_viewer_json_reports_disabled_without_leaking_config() -> None:
    client = MisMemClient(url="", auth="")
    with pytest.raises(MisMemViewerError, match="not configured") as exc:
        client.viewer_json("stats")
    assert exc.value.status_code == 503


def test_loads_shared_mcp_config_without_printing_secret(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    monkeypatch.delenv("DAIMON_MISMEM_URL", raising=False)
    monkeypatch.delenv("DAIMON_MISMEM_AUTH", raising=False)
    config = tmp_path / ".claude.json"
    config.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "mismem": {
                        "url": "https://mem.example/mcp",
                        "headers": {"Authorization": "Basic secret"},
                    }
                }
            }
        ),
        encoding="utf-8",
    )

    assert load_mismem_mcp_config(config) is True
    assert os.environ["DAIMON_MISMEM_URL"] == "https://mem.example/mcp"
    assert os.environ["DAIMON_MISMEM_AUTH"] == "Basic secret"


def test_healthcheck_records_rpc_failure_in_status(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = MisMemClient(url="https://mem.example/mcp", auth="Basic secret")

    def boom(method: str, params: dict) -> dict:
        raise urllib.error.URLError("connection refused")

    monkeypatch.setattr(client, "_rpc", boom)

    assert client.healthcheck(force=True) is False
    status = client.status()
    assert status["reachable"] is False
    last_error = status["last_error"]
    assert isinstance(last_error, str)
    assert "URLError" in last_error
    assert "Basic secret" not in last_error


def test_healthcheck_caches_rpc_failure_until_forced(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = MisMemClient(url="https://mem.example/mcp", auth="Basic x")
    calls = {"count": 0}

    def boom(method: str, params: dict) -> dict:
        calls["count"] += 1
        raise urllib.error.URLError("connection refused")

    monkeypatch.setattr(client, "_rpc", boom)

    assert client.healthcheck(force=True) is False
    assert calls["count"] == 1

    # Dentro de la ventana de 30 s no se vuelve a pegarle al server caído.
    assert client.healthcheck() is False
    assert calls["count"] == 1


_PRIVATE = "personal, importado, ana, musica"
_MIXED = {
    "hits": [
        {"layer": "memory", "text": "deploy en Hetzner", "scope": "pc/api"},
        {"layer": "memory", "text": "charla vieja de salud", "scope": "importado/6718abc"},
        {"layer": "memory", "text": "perfil de Ana", "scope": "ana/profile"},
        {"layer": "episode", "text": "diario", "scope": "personal"},
        {"layer": "memory", "text": "práctica", "scope": "musica/sesiones"},
        {"layer": "episode", "text": "charla con Daimon", "scope": "daimon"},
        {"layer": "memory", "text": "tema personalizado de la app", "scope": "personalizado"},
    ]
}


def _client_answering(monkeypatch: pytest.MonkeyPatch, payload: dict, captured: dict | None = None) -> MisMemClient:
    client = MisMemClient(url="https://mem.example/mcp", auth="Basic x")

    def fake_call(name: str, arguments: dict) -> dict:
        if captured is not None:
            captured.update(arguments)
        return _mcp_text_response(payload)

    monkeypatch.setattr(client, "_tool_call", fake_call)
    return client


def test_personal_memories_stay_out_unless_the_caller_says_the_turn_stays_local(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Desde #136 el recuerdo busca en toda la memoria; lo personal no puede terminar en un
    prompt que viaja a un modelo de nube."""
    monkeypatch.setenv("DAIMON_MISMEM_PRIVATE_SCOPES", _PRIVATE)
    client = _client_answering(monkeypatch, _MIXED)

    assert client.recall("algo", limit=10) == [
        "deploy en Hetzner",
        "charla con Daimon",
        "tema personalizado de la app",
    ]
    assert len(client.recall("algo", limit=10, private=True)) == 7


def test_personal_is_private_without_configuring_anything(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DAIMON_MISMEM_PRIVATE_SCOPES", raising=False)
    client = _client_answering(monkeypatch, _MIXED)
    assert "diario" not in client.recall("algo", limit=10)
    assert "diario" in client.recall("algo", limit=10, private=True)


def test_the_personal_scopes_can_be_set_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_MISMEM_PRIVATE_SCOPES", "pc/api, daimon")
    client = _client_answering(monkeypatch, _MIXED)

    texts = client.recall("algo", limit=10)

    assert "deploy en Hetzner" not in texts and "charla con Daimon" not in texts
    assert "perfil de Ana" in texts


def test_leaving_personal_memories_out_does_not_leave_the_answer_short(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_MISMEM_PRIVATE_SCOPES", _PRIVATE)
    captured: dict = {}
    client = _client_answering(monkeypatch, _MIXED, captured)

    assert client.recall("algo", limit=2) == ["deploy en Hetzner", "charla con Daimon"]
    assert captured["limit"] > 2


def test_the_whole_question_goes_to_mismem(monkeypatch: pytest.MonkeyPatch) -> None:
    """misMEM (0.4.0) saca las palabras vacías para su búsqueda por palabras y le da la
    pregunta entera al modelo de embeddings: limpiarla acá le quitaba contexto a ese modelo."""
    captured: dict = {}
    client = _client_answering(monkeypatch, {"hits": []}, captured)

    client.recall("¿Qué decidimos sobre el deploy de la API?")

    assert captured["query"] == "¿Qué decidimos sobre el deploy de la API?"


def test_a_very_long_message_is_cut_before_it_travels(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict = {}
    client = _client_answering(monkeypatch, {"hits": []}, captured)

    client.recall("deploy " * 200)

    assert len(captured["query"]) == 300


@pytest.mark.parametrize(
    ("created_at", "expected"),
    [
        ("2026-04-28T07:53:46.144Z", "2026-04-28"),
        (datetime(2026, 10, 21, 12, tzinfo=UTC).timestamp() * 1000, "2026-10-21"),
        ("ayer", None),
        (None, None),
    ],
)
def test_recall_hits_say_when_each_memory_was_saved(
    monkeypatch: pytest.MonkeyPatch, created_at: object, expected: str | None
) -> None:
    client = MisMemClient(url="https://mem.example/mcp", auth="Basic x")
    hit = {"text": "Un dato", "created_at": created_at}
    monkeypatch.setattr(client, "_tool_call", lambda _name, _args: _mcp_text_response({"hits": [hit]}))
    assert client.recall_hits("dato")[0]["saved"] == expected
