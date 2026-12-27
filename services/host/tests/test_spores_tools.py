"""Knowledge spores, the A/B compare endpoint, and the tool registry."""

from __future__ import annotations

from fastapi.testclient import TestClient

from daimon_host.backends import StubBackend
from daimon_host.server import create_app


def test_knowledge_spores_lists_artifacts_on_disk(client, tmp_path, monkeypatch):
    spore_dir = tmp_path / "knowledge_injection"
    spore_dir.mkdir()
    (spore_dir / "uv_qwen15b.spore").write_bytes(b"x" * 64)
    (spore_dir / "notes.txt").write_text("not a spore")
    monkeypatch.setenv("DAIMON_SPORES_DIR", str(spore_dir))

    body = client.get("/v1/spores/knowledge").json()
    assert body["dir"] == str(spore_dir)
    assert [s["name"] for s in body["spores"]] == ["uv_qwen15b"]
    assert body["spores"][0]["size_bytes"] == 64


def test_knowledge_spores_reports_empty_when_dir_is_missing(client, tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SPORES_DIR", str(tmp_path / "does-not-exist"))
    body = client.get("/v1/spores/knowledge").json()
    assert body["spores"] == []


def test_knowledge_spores_degrades_when_unconfigured(client, monkeypatch):
    monkeypatch.delenv("DAIMON_SPORES_DIR", raising=False)
    monkeypatch.delenv("DAIMON_PARASITCORTEX_ROOT", raising=False)

    resp = client.get("/v1/spores/knowledge")
    body = resp.json()

    assert resp.status_code == 200
    assert body["configured"] is False
    assert body["spores"] == []
    assert "DAIMON_PARASITCORTEX_ROOT" in body["error"]


def test_chat_ab_requires_the_spore_backend(client):
    resp = client.post(
        "/v1/chat/ab",
        json={"messages": [{"role": "user", "content": "how do I rebase in git?"}]},
    )
    assert resp.status_code == 503


def test_tools_endpoints_list_and_validate(client):
    # Sin iDott ni awesome queda sólo la calculadora, que no necesita nada (12/11/2026).
    assert [t["name"] for t in client.get("/v1/tools").json()] == [
        "calcular",
        "reloj",
        "conectar_proveedor",
        "elegir_modelos",
    ]
    resp = client.post("/v1/tools/idott_locate/run", json={"query": "llaves"})
    assert resp.status_code == 400
    assert "unknown tool" in resp.json()["detail"]


def test_chat_runs_a_matched_tool_and_reports_it(tmp_path):
    from daimon_host.tools.registry import Tool, ToolRegistry

    reg = ToolRegistry()
    reg.register(
        Tool(
            name="idott_locate",
            description="locate",
            parameters={"properties": {}, "required": []},
            executor=lambda p: {"itags": [{"name": "Llaves", "battery": 80}]},
            keywords=("itag", "idott"),
        )
    )
    app = create_app(
        local_backend=StubBackend(),
        cloud_backend=None,
        config_path=tmp_path / "host.json",
        tool_registry=reg,
    )
    resp = (
        TestClient(app)
        .post(
            "/v1/chat/completions",
            json={"messages": [{"role": "user", "content": "donde esta mi itag llaves?"}]},
        )
        .json()
    )
    calls = resp["daimon"]["tool_calls"]
    assert calls and calls[0]["tool"] == "idott_locate" and calls[0]["ok"] is True
    assert calls[0]["result"]["itags"][0]["name"] == "Llaves"


def test_chat_without_tool_keywords_runs_no_tool(client):
    resp = client.post(
        "/v1/chat/completions",
        json={"messages": [{"role": "user", "content": "hola, como estas?"}]},
    ).json()
    assert resp["daimon"]["tool_calls"] is None
