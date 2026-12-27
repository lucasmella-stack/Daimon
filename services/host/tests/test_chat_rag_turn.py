"""A chat turn with project_id goes to the RAG engine and nowhere else."""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient
from stubs import _CloudStub

from daimon_host.backends import StubBackend
from daimon_host.project_rag import (
    ProjectStore,
    RagCapabilities,
    RagError,
    RagHealth,
    RagNoResults,
    RagSources,
    RagToken,
)
from daimon_host.routes import chat_turn
from daimon_host.server import create_app


class FakeEngine:
    def __init__(self, store, events):
        self.store = store
        self.events = events
        self.questions = []
        self.tenants = []

    def capabilities(self):
        return RagCapabilities("monkeygrab", (), "x", True, True)

    def health(self, force=False):
        return RagHealth(True, None, None, None, {})

    def index(self, project_id, tenant_id="personal"):
        raise NotImplementedError

    def status(self, project_id, tenant_id="personal"):
        return {}

    def answer(self, project_id, question, tenant_id="personal"):
        self.questions.append((project_id, question))
        self.tenants.append(tenant_id)
        if isinstance(self.events, Exception):
            raise self.events
        yield from self.events


def _app(tmp_path, events, monkeypatch):
    # Hermético frente a DAIMON_API_KEY del entorno (scripts/daimon / .env):
    # con la clave seteada el middleware exige X-Daimon-Key y el TestClient
    # default (peer "testclient", no loopback) recibe 401 en los 8 tests.
    monkeypatch.delenv("DAIMON_API_KEY", raising=False)
    store = ProjectStore(tmp_path / "projects.db", tmp_path / "sources", tmp_path / "corpus")
    project_id = store.create_project(name="Tesis")["id"]
    engine = FakeEngine(store, events)
    app = create_app(
        local_backend=StubBackend(), cloud_backend=_CloudStub(), config_path=tmp_path / "host.json", rag_engine=engine
    )
    # A RAG turn must never build the agent prompt (spores, memory).
    monkeypatch.setattr(chat_turn, "build_prompt_context", lambda *a, **k: pytest.fail("agent pipeline ran"))
    return TestClient(app), project_id, engine


def _messages():
    return [{"role": "system", "content": "sys"}, {"role": "user", "content": "¿Qué mide el paper?"}]


def test_rag_turn_returns_the_answer_and_sources(tmp_path, monkeypatch):
    sources = [{"source_id": "src_1", "document": "paper.pdf", "pages": [2], "best_page": 2, "rank": 1}]
    client, project_id, engine = _app(
        tmp_path, [RagToken("Mide "), RagToken("X."), RagSources("ans_1", "qwen3-vl-30b", sources)], monkeypatch
    )
    resp = client.post("/v1/chat/completions", json={"messages": _messages(), "project_id": project_id}).json()
    assert resp["choices"][0]["message"]["content"] == "Mide X."
    daimon = resp["daimon"]
    assert daimon["source"] == "rag" and daimon["project_id"] == project_id and daimon["project_name"] == "Tesis"
    assert daimon["sources"] == sources and daimon["rag_answer_id"] == "ans_1"
    assert daimon["resolved_model"] == "qwen3-vl-30b"
    assert engine.questions == [(project_id, "¿Qué mide el paper?")]


def test_rag_turn_streams_a_phase_then_deltas(tmp_path, monkeypatch):
    client, project_id, _e = _app(tmp_path, [RagToken("Ho"), RagToken("la"), RagSources("a", "m", [])], monkeypatch)
    with client.stream(
        "POST", "/v1/chat/completions", json={"messages": _messages(), "project_id": project_id, "stream": True}
    ) as resp:
        chunks = [
            json.loads(line[6:]) for line in resp.iter_lines() if line.startswith("data: ") and line != "data: [DONE]"
        ]
    phases = [c["daimon"]["phase"] for c in chunks if c.get("daimon", {}).get("phase")]
    assert phases[0] == "rag_retrieving" and phases[-1] == "complete"
    deltas = "".join(c["choices"][0]["delta"].get("content", "") for c in chunks if c.get("choices"))
    assert deltas == "Hola"


def test_rag_turn_no_results_is_an_honest_short_answer(tmp_path, monkeypatch):
    client, project_id, _e = _app(tmp_path, [RagNoResults()], monkeypatch)
    resp = client.post("/v1/chat/completions", json={"messages": _messages(), "project_id": project_id}).json()
    assert "No encontré" in resp["choices"][0]["message"]["content"]
    assert resp["daimon"]["finish_reason"] == "rag_no_results"


def test_rag_turn_engine_error_is_reported_not_hidden(tmp_path, monkeypatch):
    client, project_id, _e = _app(tmp_path, [RagToken("a"), RagError("model down")], monkeypatch)
    resp = client.post("/v1/chat/completions", json={"messages": _messages(), "project_id": project_id}).json()
    assert "model down" in resp["choices"][0]["message"]["content"]
    assert resp["daimon"]["rag_error"] == "model down"


def test_rag_turn_without_corpus_or_project_explains(tmp_path, monkeypatch):
    client, project_id, _e = _app(tmp_path, ValueError("project has no completed corpus version"), monkeypatch)
    resp = client.post("/v1/chat/completions", json={"messages": _messages(), "project_id": project_id}).json()
    # Pre-flight failure (no token was ever produced): the "could not consult"
    # wording, not the mid-stream "could not complete the answer" one.
    assert resp["choices"][0]["message"]["content"].startswith("No pude consultar el proyecto")
    assert "no completed corpus" in resp["daimon"]["rag_error"]
    missing = client.post("/v1/chat/completions", json={"messages": _messages(), "project_id": "prj_nope"}).json()
    assert "not found" in missing["daimon"]["rag_error"]

    # The retrieval phase must still show before the pre-flight failure closes the turn.
    with client.stream(
        "POST", "/v1/chat/completions", json={"messages": _messages(), "project_id": project_id, "stream": True}
    ) as stream_resp:
        chunks = [
            json.loads(line[6:])
            for line in stream_resp.iter_lines()
            if line.startswith("data: ") and line != "data: [DONE]"
        ]
    phases = [c["daimon"]["phase"] for c in chunks if c.get("daimon", {}).get("phase")]
    assert phases == ["rag_retrieving", "complete"]


def test_rag_turn_service_unreachable_before_first_token_explains(tmp_path, monkeypatch):
    client, project_id, _e = _app(tmp_path, RuntimeError("MonkeyGrab service unreachable at http://x"), monkeypatch)
    resp = client.post("/v1/chat/completions", json={"messages": _messages(), "project_id": project_id}).json()
    assert resp["choices"][0]["message"]["content"].startswith("No pude consultar el proyecto")
    assert "unreachable" in resp["daimon"]["rag_error"]


def test_rag_turn_uses_the_request_tenant(tmp_path, monkeypatch):
    monkeypatch.delenv("DAIMON_API_KEY", raising=False)
    store = ProjectStore(tmp_path / "projects.db", tmp_path / "sources", tmp_path / "corpus")
    acme_id = store.create_project(name="Tesis", tenant_id="acme")["id"]
    engine = FakeEngine(store, [RagToken("Mide X."), RagSources("ans_1", "m", [])])
    app = create_app(
        local_backend=StubBackend(), cloud_backend=_CloudStub(), config_path=tmp_path / "host.json", rag_engine=engine
    )
    monkeypatch.setattr(chat_turn, "build_prompt_context", lambda *a, **k: pytest.fail("agent pipeline ran"))
    client = TestClient(app)

    resp = client.post(
        "/v1/chat/completions", json={"messages": _messages(), "project_id": acme_id, "tenant_id": "acme"}
    ).json()
    assert resp["choices"][0]["message"]["content"] == "Mide X."
    assert engine.tenants == ["acme"]

    # The default tenant still resolves to "personal": the acme project is not found there.
    missing = client.post("/v1/chat/completions", json={"messages": _messages(), "project_id": acme_id}).json()
    assert "not found" in missing["daimon"]["rag_error"]


def test_rag_turn_short_question_asks_to_elaborate_without_calling_the_model(tmp_path, monkeypatch):
    client, project_id, engine = _app(tmp_path, [RagToken("nunca")], monkeypatch)
    blank = [{"role": "user", "content": "   "}]
    resp = client.post("/v1/chat/completions", json={"messages": blank, "project_id": project_id}).json()
    assert "concretar" in resp["choices"][0]["message"]["content"]
    assert resp["daimon"]["finish_reason"] == "rag_clarify"
    assert resp["daimon"]["rag_error"] is None
    assert engine.questions == []

    # The service-side 400 (question_too_short) also clarifies instead of erroring.
    short_client, short_id, _e = _app(tmp_path, ValueError("question too short"), monkeypatch)
    short = short_client.post(
        "/v1/chat/completions", json={"messages": [{"role": "user", "content": "hola"}], "project_id": short_id}
    ).json()
    assert "concretar" in short["choices"][0]["message"]["content"]
    assert short["daimon"]["finish_reason"] == "rag_clarify"
