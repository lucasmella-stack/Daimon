"""HTTP contract of /v1/projects over a fake engine."""

from __future__ import annotations

import json
from collections.abc import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.project_rag import (
    ProjectStore,
    RagCapabilities,
    RagError,
    RagEvent,
    RagHealth,
    RagNoResults,
    RagSources,
    RagToken,
)
from daimon_host.routes.projects_routes import build_projects_router


class FakeEngine:
    def __init__(self, store, *, healthy=True, events=None):
        self.store = store
        self.healthy = healthy
        self.events = events
        self.indexed = []
        self.health_forces = []
        self.models = []
        self.conversations = []

    def capabilities(self):
        return RagCapabilities(
            "monkeygrab", ("application/pdf", "text/plain", "text/markdown"), "hybrid-bm25-faiss-bge", True, True
        )

    def health(self, force=False):
        self.health_forces.append(force)
        return RagHealth(self.healthy, None if self.healthy else "CUDA is not available", "abc", True, {})

    def index(self, project_id, tenant_id="personal"):
        corpus, job = self.store.create_corpus_version(project_id, tenant_id)
        self.indexed.append(corpus["id"])
        return job

    def status(self, project_id, tenant_id="personal"):
        status = self.store.rag_status(project_id, tenant_id)
        status["capabilities"] = self.capabilities().__dict__
        status["health"] = self.health().to_dict()
        return status

    def answer(
        self, project_id, question, tenant_id="personal", model=None, conversation_id=None
    ) -> Iterator[RagEvent]:
        self.models.append(model)
        self.conversations.append(conversation_id)
        # Like the real engine: a blank question fails before touching the corpus.
        if not question.strip():
            raise ValueError("question is required")
        if self.store.latest_completed_corpus(project_id, tenant_id) is None:
            raise ValueError("project has no completed corpus version")
        yield from self.events


def _client(tmp_path, **engine_kwargs):
    store = ProjectStore(tmp_path / "projects.db", tmp_path / "sources", tmp_path / "corpus")
    engine = FakeEngine(store, **engine_kwargs)
    app = FastAPI()
    app.include_router(build_projects_router(store, engine))
    return TestClient(app), store, engine


def _events(body: bytes):
    out = []
    for block in body.decode().strip().split("\n\n"):
        fields = dict(line.split(": ", 1) for line in block.splitlines())
        out.append((fields["event"], json.loads(fields["data"])))
    return out


def test_health_and_capabilities(tmp_path):
    client, _s, _e = _client(tmp_path)
    assert client.get("/v1/projects/capabilities").json()["multimodal"] is True
    assert client.get("/v1/projects/health").status_code == 200
    down, _s, _e = _client(tmp_path, healthy=False)
    resp = down.get("/v1/projects/health")
    assert resp.status_code == 503 and resp.json()["reason"] == "CUDA is not available"


def test_upload_accepts_pdf_and_text_and_rejects_the_rest(tmp_path):
    client, _s, _e = _client(tmp_path)
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    pdf = client.post(f"/v1/projects/{project_id}/sources", files={"file": ("a.pdf", b"%PDF-1.4", "application/pdf")})
    assert pdf.status_code == 201 and pdf.json()["media_type"] == "application/pdf"
    md = client.post(f"/v1/projects/{project_id}/sources", files={"file": ("b.md", b"# b", "text/markdown")})
    assert md.status_code == 201
    other = client.post(
        f"/v1/projects/{project_id}/sources", files={"file": ("c.docx", b"x", "application/octet-stream")}
    )
    assert other.status_code == 415
    assert (
        client.post(f"/v1/projects/{project_id}/sources", files={"file": ("../x.txt", b"t", "text/plain")}).status_code
        == 409
    )


def test_index_is_accepted_and_returns_the_job(tmp_path):
    client, store, engine = _client(tmp_path)
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    client.post(f"/v1/projects/{project_id}/sources", files={"file": ("b.md", b"# b", "text/markdown")})
    resp = client.post(f"/v1/projects/{project_id}/index", json={"tenant_id": "personal"})
    assert resp.status_code == 202
    job = resp.json()
    assert job["status"] == "queued" and job["corpus_version_id"] == engine.indexed[0]
    assert client.get(f"/v1/projects/{project_id}/ingestion-jobs/{job['id']}").json()["id"] == job["id"]
    status = client.get(f"/v1/projects/{project_id}/rag/status").json()
    assert status["ready"] is False and status["health"]["ok"] is True


def test_index_when_engine_unhealthy_is_503(tmp_path):
    client, store, _e = _client(tmp_path, healthy=False)
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    store.add_source(project_id, filename="a.md", media_type="text/markdown", content=b"# a")
    resp = client.post(f"/v1/projects/{project_id}/index", json={})
    assert resp.status_code == 503
    assert "CUDA" in resp.json()["detail"]


def test_index_probes_fresh_health_not_the_30s_cache(tmp_path):
    client, store, engine = _client(tmp_path)
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    store.add_source(project_id, filename="a.md", media_type="text/markdown", content=b"# a")
    assert client.post(f"/v1/projects/{project_id}/index", json={}).status_code == 202
    assert engine.health_forces and all(forced for forced in engine.health_forces)


def test_index_without_sources_is_409(tmp_path):
    client, _s, _e = _client(tmp_path)
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    assert client.post(f"/v1/projects/{project_id}/index", json={}).status_code == 409


def _ready(client, store):
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    src = store.add_source(project_id, filename="a.pdf", media_type="application/pdf", content=b"%PDF-1.4")
    corpus, job = store.create_corpus_version(project_id)
    store.set_corpus_manifest(corpus["id"], {"a.pdf": src["id"]})
    store.complete_corpus(corpus["id"], job["id"], chunk_count=2, source_ids=[src["id"]])
    return project_id, src


def test_answers_list_is_the_project_history_oldest_first(tmp_path):
    client, store, _engine = _client(tmp_path)
    project_id, _src = _ready(client, store)
    corpus = store.latest_completed_corpus(project_id, "personal")
    for question in ("¿Primera pregunta larga?", "¿Segunda pregunta larga?"):
        store.record_answer(
            project_id,
            "personal",
            corpus["id"],
            question=question,
            answer="Sí.",
            model="deepseek-flash",
            sources=[{"document": "a.pdf", "pages": [1, 3], "best_page": 3}],
        )
    answers = client.get(f"/v1/projects/{project_id}/answers").json()["answers"]
    assert [a["question"] for a in answers] == ["¿Primera pregunta larga?", "¿Segunda pregunta larga?"]
    assert answers[1]["citations"][0]["pages"] == [1, 3] and answers[1]["model"] == "deepseek-flash"
    other = client.post("/v1/projects", json={"name": "Q"}).json()["id"]
    assert client.get(f"/v1/projects/{other}/answers").json()["answers"] == []


def test_projects_chats_are_conversations_listed_newest_first(tmp_path):
    client, store, _engine = _client(tmp_path)
    project_id, _src = _ready(client, store)
    corpus = store.latest_completed_corpus(project_id, "personal")

    def record(question, conversation_id):
        store.record_answer(
            project_id,
            "personal",
            corpus["id"],
            question=question,
            answer="Sí.",
            model="m",
            sources=[{"document": "a.pdf", "pages": [1], "best_page": 1}],
            conversation_id=conversation_id,
        )

    record("¿Primera del chat uno?", "c1")
    record("¿Primera del chat dos?", "c2")
    record("¿Segunda del chat uno?", "c1")
    record("¿Desde el chat principal?", None)

    conversations = client.get("/v1/projects/conversations").json()["conversations"]
    assert [(c["id"], c["title"], c["answer_count"]) for c in conversations] == [
        ("c1", "¿Primera del chat uno?", 2),
        ("c2", "¿Primera del chat dos?", 1),
    ]
    assert conversations[0]["project_id"] == project_id and conversations[0]["project_name"] == "P"
    answers = client.get(f"/v1/projects/{project_id}/answers", params={"conversation_id": "c1"}).json()["answers"]
    assert [a["question"] for a in answers] == ["¿Primera del chat uno?", "¿Segunda del chat uno?"]

    assert client.delete(f"/v1/projects/{project_id}/conversations/c1").status_code == 204
    assert [c["id"] for c in client.get("/v1/projects/conversations").json()["conversations"]] == ["c2"]
    assert client.delete(f"/v1/projects/{project_id}/conversations/c1").status_code == 404
    # Un proyecto borrado se lleva sus chats de Recientes.
    client.delete(f"/v1/projects/{project_id}")
    assert client.get("/v1/projects/conversations").json()["conversations"] == []


def test_ask_hands_the_conversation_to_the_engine_and_refuses_odd_ids(tmp_path):
    client, store, engine = _client(tmp_path)
    project_id, _src = _ready(client, store)
    engine.events = [RagToken("Sí.")]
    client.post(
        f"/v1/projects/{project_id}/ask", json={"question": "¿Qué dice el documento?", "conversation_id": "c-1"}
    )
    assert engine.conversations == ["c-1"]
    bad = client.post(
        f"/v1/projects/{project_id}/ask", json={"question": "¿Qué dice el documento?", "conversation_id": "../x"}
    )
    assert bad.status_code == 422


def test_answers_from_before_conversations_become_one_chat_per_project(tmp_path):
    import sqlite3

    db = tmp_path / "projects.db"
    store = ProjectStore(db, tmp_path / "sources", tmp_path / "corpus")
    project = store.create_project(name="P")
    src = store.add_source(project["id"], filename="a.pdf", media_type="application/pdf", content=b"%PDF-1.4")
    corpus, job = store.create_corpus_version(project["id"])
    store.complete_corpus(corpus["id"], job["id"], chunk_count=1, source_ids=[src["id"]])
    store.record_answer(
        project["id"], "personal", corpus["id"], question="¿Vieja?", answer="Sí.", model="m", sources=[]
    )
    with sqlite3.connect(db) as connection:  # la tabla como estaba antes de las conversaciones
        connection.execute("DROP INDEX idx_rag_answer_conversation")
        connection.execute("ALTER TABLE rag_answer DROP COLUMN conversation_id")
    reopened = ProjectStore(db, tmp_path / "sources", tmp_path / "corpus")
    assert [(c["id"], c["title"]) for c in reopened.list_conversations()] == [(f"cnv_{project['id']}", "¿Vieja?")]


def test_source_names_with_control_characters_are_refused(tmp_path):
    client, store, _engine = _client(tmp_path)
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    for name in ("a\nb.txt", "a\rb.txt", "a\tb.txt"):
        with pytest.raises(ValueError, match="invalid filename"):
            store.add_source(project_id, filename=name, media_type="text/plain", content=b"t")


def test_rag_status_counts_the_serving_index_during_a_reindex(tmp_path):
    client, store, _engine = _client(tmp_path)
    project_id, _src = _ready(client, store)  # un índice completado con 2 fragmentos
    store.create_corpus_version(project_id)  # el reindexado arranca: versión nueva a 0
    status = client.get(f"/v1/projects/{project_id}/rag/status").json()
    assert status["ready"] is True
    assert status["ready_chunk_count"] == 2
    assert status["corpus_version"]["chunk_count"] == 0


def test_project_list_reports_the_latest_index_job(tmp_path):
    client, store, _engine = _client(tmp_path)
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    assert client.get("/v1/projects").json()["projects"][0]["latest_job_status"] is None
    store.add_source(project_id, filename="a.pdf", media_type="application/pdf", content=b"%PDF-1.4")
    store.create_corpus_version(project_id)
    assert client.get("/v1/projects").json()["projects"][0]["latest_job_status"] == "queued"


def test_source_file_serves_the_stored_document_inline(tmp_path):
    client, store, _engine = _client(tmp_path)
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    pdf = store.add_source(project_id, filename="paper.pdf", media_type="application/pdf", content=b"%PDF-1.4 hola")
    md = store.add_source(project_id, filename="notas.md", media_type="text/markdown", content=b"# notas")

    resp = client.get(f"/v1/projects/{project_id}/sources/{pdf['id']}/file")
    assert resp.status_code == 200 and resp.content == b"%PDF-1.4 hola"
    assert resp.headers["content-type"] == "application/pdf"
    assert resp.headers["content-disposition"].startswith("inline")
    # Markdown como texto plano: con text/markdown el navegador lo descarga.
    text = client.get(f"/v1/projects/{project_id}/sources/{md['id']}/file")
    assert text.status_code == 200 and text.headers["content-type"].startswith("text/plain")


def test_source_file_is_404_outside_its_project_or_once_deleted(tmp_path):
    client, store, _engine = _client(tmp_path)
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    other_id = client.post("/v1/projects", json={"name": "Q"}).json()["id"]
    src = store.add_source(project_id, filename="paper.pdf", media_type="application/pdf", content=b"%PDF-1.4")
    assert client.get(f"/v1/projects/{other_id}/sources/{src['id']}/file").status_code == 404
    assert client.get(f"/v1/projects/{project_id}/sources/src_nope/file").status_code == 404
    store.delete_source(project_id, src["id"])
    assert client.get(f"/v1/projects/{project_id}/sources/{src['id']}/file").status_code == 404


def test_source_file_refuses_a_stored_path_outside_the_sources_folder(tmp_path):
    client, store, _engine = _client(tmp_path)
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    src = store.add_source(project_id, filename="paper.pdf", media_type="application/pdf", content=b"%PDF-1.4")
    outside = tmp_path / "secreto.txt"
    outside.write_text("no")
    with store._connect() as connection:
        connection.execute("UPDATE rag_source SET storage_path=? WHERE id=?", (str(outside), src["id"]))
    assert client.get(f"/v1/projects/{project_id}/sources/{src['id']}/file").status_code == 404


def test_ask_streams_tokens_and_sources_and_the_answer_is_retrievable(tmp_path):
    client, store, engine = _client(tmp_path)
    project_id, src = _ready(client, store)
    engine.events = [
        RagToken("Ho"),
        RagToken("la"),
        RagSources(
            "ans_1",
            "qwen3-vl-30b",
            [{"source_id": src["id"], "document": "a.pdf", "pages": [1], "best_page": 1, "rank": 1}],
        ),
    ]
    resp = client.post(f"/v1/projects/{project_id}/ask", json={"question": "¿Qué dice el documento?"})
    assert resp.status_code == 200 and resp.headers["content-type"].startswith("text/event-stream")
    events = _events(resp.content)
    assert events[0] == ("token", {"token": "Ho"})
    assert events[2] == (
        "sources",
        {
            "answer_id": "ans_1",
            "model": "qwen3-vl-30b",
            "sources": [{"source_id": src["id"], "document": "a.pdf", "pages": [1], "best_page": 1, "rank": 1}],
        },
    )


def test_ask_hands_the_chosen_model_to_the_engine(tmp_path):
    client, store, engine = _client(tmp_path)
    project_id, _src = _ready(client, store)
    engine.events = [RagToken("Sí.")]
    client.post(
        f"/v1/projects/{project_id}/ask", json={"question": "¿Qué dice el documento?", "model": "deepseek-v4-flash"}
    )
    client.post(f"/v1/projects/{project_id}/ask", json={"question": "¿Qué dice el documento?"})
    assert engine.models == ["deepseek-v4-flash", None]


def test_ask_no_results_and_error_events(tmp_path):
    client, store, engine = _client(tmp_path)
    project_id, _src = _ready(client, store)
    engine.events = [RagNoResults()]
    assert _events(client.post(f"/v1/projects/{project_id}/ask", json={"question": "¿Hay algo aquí?"}).content) == [
        ("no_results", {})
    ]
    engine.events = [RagToken("a"), RagError("model down")]
    events = _events(client.post(f"/v1/projects/{project_id}/ask", json={"question": "¿Hay algo aquí?"}).content)
    assert events[1] == ("error", {"error": "model down"})


def test_ask_engine_failure_after_the_first_event_becomes_an_error_frame(tmp_path):
    # The first event is pulled eagerly (status codes), but a failure the engine
    # raises *after* that -- e.g. the upstream connection drops mid-generation --
    # happens once the response is already a 200 SSE stream. It must surface as
    # an `error` frame, not truncate the stream with an unhandled exception.
    def _failing_after_one_token():
        yield RagToken("a")
        raise RuntimeError("MonkeyGrab service unreachable at http://x")

    client, store, engine = _client(tmp_path)
    project_id, _src = _ready(client, store)
    engine.events = _failing_after_one_token()
    resp = client.post(f"/v1/projects/{project_id}/ask", json={"question": "¿Hay algo aquí?"})
    assert resp.status_code == 200
    events = _events(resp.content)
    assert events[0] == ("token", {"token": "a"})
    assert events[-1][0] == "error"
    assert "unreachable" in events[-1][1]["error"]


def test_ask_with_no_events_is_503_not_an_empty_200(tmp_path):
    # An engine that yields nothing failed upstream (same contract as call()'s
    # RuntimeError mapping): the route must answer 503, not an empty 200 SSE.
    client, store, engine = _client(tmp_path)
    project_id, _src = _ready(client, store)
    engine.events = []
    resp = client.post(f"/v1/projects/{project_id}/ask", json={"question": "¿Hay algo aquí?"})
    assert resp.status_code == 503
    assert "no events" in resp.json()["detail"]


def test_ask_before_indexing_is_409(tmp_path):
    client, _s, _e = _client(tmp_path)
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    assert client.post(f"/v1/projects/{project_id}/ask", json={"question": "¿Hay algo aquí?"}).status_code == 409


def test_ask_short_or_empty_question_is_400_not_409(tmp_path):
    client, store, engine = _client(tmp_path)
    project_id, _src = _ready(client, store)

    def _too_short():
        raise ValueError("question too short")
        yield

    engine.events = _too_short()
    resp = client.post(f"/v1/projects/{project_id}/ask", json={"question": "hola"})
    assert resp.status_code == 400
    assert "too short" in resp.json()["detail"]

    engine.events = [RagToken("ok"), RagSources("ans_1", "m", [])]
    assert client.post(f"/v1/projects/{project_id}/ask", json={"question": ""}).status_code == 400
    assert client.post(f"/v1/projects/{project_id}/ask", json={"question": "   "}).status_code == 400


def test_answers_endpoint_returns_citations(tmp_path):
    client, store, _e = _client(tmp_path)
    project_id, src = _ready(client, store)
    corpus = store.latest_completed_corpus(project_id)
    recorded = store.record_answer(
        project_id,
        "personal",
        corpus["id"],
        question="q",
        answer="a",
        model="m",
        sources=[{"document": "a.pdf", "pages": [3], "best_page": 3}],
    )
    resp = client.get(f"/v1/projects/{project_id}/answers/{recorded['id']}")
    assert resp.status_code == 200 and resp.json()["citations"][0]["source_id"] == src["id"]
    assert client.get(f"/v1/projects/{project_id}/answers/ans_nope").status_code == 404


def test_projects_are_tenant_isolated(tmp_path):
    client, _s, _e = _client(tmp_path)
    project_id = client.post("/v1/projects", json={"name": "P", "tenant_id": "acme"}).json()["id"]
    assert client.get(f"/v1/projects/{project_id}").status_code == 404
    assert client.get(f"/v1/projects/{project_id}?tenant_id=acme").status_code == 200


# Legacy shells (before the MonkeyGrab rewrite) still send `rag_profile` in the
# body of create/update; the server has been the sole owner of that field since
# the store dropped it, so it must be silently ignored, not rejected.
def test_create_project_ignores_legacy_rag_profile_from_older_shells(tmp_path):
    client, _s, _e = _client(tmp_path)
    response = client.post("/v1/projects", json={"name": "P", "rag_profile": "text-local"})
    assert response.status_code == 201
    assert response.json()["rag_profile"] == "monkeygrab"


def test_update_project_ignores_legacy_rag_profile(tmp_path):
    client, _s, _e = _client(tmp_path)
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    response = client.patch(f"/v1/projects/{project_id}", json={"name": "Q", "rag_profile": "text-local"})
    assert response.status_code == 200
    assert response.json()["name"] == "Q"
