"""ProjectStore: PDF and text sources, immutable corpus versions, answers, and the text-local migration."""

from __future__ import annotations

import sqlite3

import pytest

from daimon_host.project_rag import (
    DEFAULT_MAX_SOURCE_BYTES,
    RAG_PROFILE,
    ProjectStore,
)


def _store(tmp_path):
    return ProjectStore(tmp_path / "projects.db", tmp_path / "sources", tmp_path / "corpus")


def test_create_project_has_the_single_profile(tmp_path):
    project = _store(tmp_path).create_project(name="Tesis", description="")
    assert project["rag_profile"] == RAG_PROFILE == "monkeygrab"


def test_add_pdf_and_text_sources_reject_others(tmp_path):
    store = _store(tmp_path)
    project_id = store.create_project(name="P")["id"]
    pdf = store.add_source(project_id, filename="paper.pdf", media_type="application/pdf", content=b"%PDF-1.4 x")
    md = store.add_source(project_id, filename="notes.md", media_type="text/markdown", content=b"# hola")
    assert pdf["media_type"] == "application/pdf" and md["status"] == "pending"
    with pytest.raises(ValueError, match="supports only"):
        store.add_source(project_id, filename="deck.pptx", media_type="application/octet-stream", content=b"x")
    with pytest.raises(ValueError, match="PDF"):
        store.add_source(project_id, filename="fake.pdf", media_type="application/pdf", content=b"not a pdf")
    with pytest.raises(ValueError, match="UTF-8"):
        store.add_source(project_id, filename="bin.txt", media_type="text/plain", content=b"\xff\xfe")
    assert DEFAULT_MAX_SOURCE_BYTES == 64 * 1024 * 1024


def test_corpus_lifecycle_queued_running_completed(tmp_path):
    store = _store(tmp_path)
    project_id = store.create_project(name="P")["id"]
    src = store.add_source(project_id, filename="a.md", media_type="text/markdown", content=b"# a")
    corpus, job = store.create_corpus_version(project_id, "personal")
    assert corpus["status"] == "queued" and job["status"] == "queued"
    assert store.latest_completed_corpus(project_id, "personal") is None
    assert store.corpus_dir("personal", project_id, corpus["id"]).is_dir()
    store.set_corpus_manifest(corpus["id"], {"a.md": src["id"]})
    store.mark_job_running(job["id"])
    assert store.get_ingestion_job(project_id, job["id"])["status"] == "running"
    store.complete_corpus(corpus["id"], job["id"], chunk_count=7, source_ids=[src["id"]])
    latest = store.latest_completed_corpus(project_id, "personal")
    assert latest["id"] == corpus["id"] and latest["chunk_count"] == 7
    assert latest["manifest"] == {"a.md": src["id"]}
    assert store.list_sources(project_id)[0]["status"] == "indexed"
    status = store.rag_status(project_id)
    assert status["ready"] is True and status["profile"] == "monkeygrab"


def test_failed_corpus_keeps_the_previous_one_answering(tmp_path):
    store = _store(tmp_path)
    project_id = store.create_project(name="P")["id"]
    store.add_source(project_id, filename="a.md", media_type="text/markdown", content=b"# a")
    first, job1 = store.create_corpus_version(project_id, "personal")
    store.complete_corpus(first["id"], job1["id"], chunk_count=1, source_ids=[])
    second, job2 = store.create_corpus_version(project_id, "personal")
    store.fail_corpus(second["id"], job2["id"], error="MinerU crashed")
    assert store.latest_completed_corpus(project_id, "personal")["id"] == first["id"]
    assert store.get_ingestion_job(project_id, job2["id"])["error"] == "MinerU crashed"


def test_opening_the_store_fails_jobs_left_running_by_a_dead_process(tmp_path):
    # The index runs in a daemon thread of the process that opened the store; a
    # queued/running row still there when a store opens belonged to a process that
    # no longer exists (a restart), so it can never be completed and must not hang.
    db, sources, corpus_root = tmp_path / "projects.db", tmp_path / "sources", tmp_path / "corpus"
    store = _store(tmp_path)
    project_id = store.create_project(name="P")["id"]
    store.add_source(project_id, filename="a.md", media_type="text/markdown", content=b"# a")

    stuck_corpus, stuck_job = store.create_corpus_version(project_id, "personal")
    store.mark_job_running(stuck_job["id"])
    done_corpus, done_job = store.create_corpus_version(project_id, "personal")
    store.complete_corpus(done_corpus["id"], done_job["id"], chunk_count=1, source_ids=[])

    reopened = ProjectStore(db, sources, corpus_root)  # a second process opening the same store

    job = reopened.get_ingestion_job(project_id, stuck_job["id"])
    assert job["status"] == "failed" and job["error"] == "host restarted during indexing"
    with sqlite3.connect(db) as connection:
        connection.row_factory = sqlite3.Row
        stuck_status = connection.execute(
            "SELECT status, error FROM rag_corpus_version WHERE id=?", (stuck_corpus["id"],)
        ).fetchone()
        done_status = connection.execute(
            "SELECT status FROM rag_corpus_version WHERE id=?", (done_corpus["id"],)
        ).fetchone()
    assert stuck_status["status"] == "failed" and stuck_status["error"] == "host restarted during indexing"
    assert done_status["status"] == "completed"


def test_create_corpus_without_sources_is_refused(tmp_path):
    store = _store(tmp_path)
    project_id = store.create_project(name="P")["id"]
    with pytest.raises(ValueError, match="no active sources"):
        store.create_corpus_version(project_id, "personal")


def test_delete_project_removes_versions_from_disk_and_fails_open_jobs(tmp_path):
    import hashlib

    store = _store(tmp_path)
    project_id = store.create_project(name="P")["id"]
    store.add_source(project_id, filename="a.md", media_type="text/markdown", content=b"# a")
    done_corpus, done_job = store.create_corpus_version(project_id, "personal")
    store.complete_corpus(done_corpus["id"], done_job["id"], chunk_count=1, source_ids=[])
    open_corpus, open_job = store.create_corpus_version(project_id, "personal")
    prefix = hashlib.sha256(b"personal").hexdigest()[:20]
    assert (tmp_path / "corpus" / prefix / project_id).is_dir()
    assert (tmp_path / "sources" / prefix / project_id).is_dir()

    store.delete_project(project_id)

    with pytest.raises(KeyError):
        store.get_project(project_id)
    assert not (tmp_path / "corpus" / prefix / project_id).exists()
    assert not (tmp_path / "sources" / prefix / project_id).exists()
    with sqlite3.connect(store.path) as connection:
        job = connection.execute("SELECT status, error FROM rag_ingestion_job WHERE id=?", (open_job["id"],)).fetchone()
        assert tuple(job) == ("failed", "project deleted")
        corpus = connection.execute("SELECT status FROM rag_corpus_version WHERE id=?", (open_corpus["id"],)).fetchone()
        assert tuple(corpus) == ("failed",)


def test_record_answer_maps_documents_to_source_ids(tmp_path):
    store = _store(tmp_path)
    project_id = store.create_project(name="P")["id"]
    src = store.add_source(project_id, filename="paper.pdf", media_type="application/pdf", content=b"%PDF-1.4")
    corpus, job = store.create_corpus_version(project_id, "personal")
    store.set_corpus_manifest(corpus["id"], {"paper.pdf": src["id"]})
    store.complete_corpus(corpus["id"], job["id"], chunk_count=3, source_ids=[src["id"]])
    answer = store.record_answer(
        project_id,
        "personal",
        corpus["id"],
        question="¿Qué mide?",
        answer="Mide X.",
        model="qwen3-vl-30b",
        sources=[{"document": "paper.pdf", "pages": [2, 5], "best_page": 5}],
    )
    fetched = store.get_answer(project_id, answer["id"])
    assert fetched["answer"] == "Mide X." and fetched["model"] == "qwen3-vl-30b"
    assert fetched["citations"] == [
        {"source_id": src["id"], "document": "paper.pdf", "pages": [2, 5], "best_page": 5, "rank": 1}
    ]


def test_record_answer_without_document_persists_with_empty_name(tmp_path):
    # A citation dict without `document` must not raise KeyError: it persists
    # with an empty name and no source link.
    store = _store(tmp_path)
    project_id = store.create_project(name="P")["id"]
    store.add_source(project_id, filename="paper.pdf", media_type="application/pdf", content=b"%PDF-1.4")
    corpus, job = store.create_corpus_version(project_id, "personal")
    store.complete_corpus(corpus["id"], job["id"], chunk_count=1, source_ids=[])
    answer = store.record_answer(
        project_id,
        "personal",
        corpus["id"],
        question="?",
        answer="!",
        model="m",
        sources=[{"pages": [1], "best_page": 1}],
    )
    assert store.get_answer(project_id, answer["id"])["citations"] == [
        {"source_id": None, "document": "", "pages": [1], "best_page": 1, "rank": 1}
    ]


def test_tenant_isolation_for_answers(tmp_path):
    store = _store(tmp_path)
    project_id = store.create_project(name="P", tenant_id="acme")["id"]
    with pytest.raises(KeyError):
        store.get_answer(project_id, "ans_x", "personal")


def test_record_answer_rejects_a_corpus_of_another_project(tmp_path):
    store = _store(tmp_path)
    project_a = store.create_project(name="A")["id"]
    project_b = store.create_project(name="B")["id"]
    store.add_source(project_a, filename="a.md", media_type="text/markdown", content=b"# a")
    corpus_a, job_a = store.create_corpus_version(project_a, "personal")
    store.complete_corpus(corpus_a["id"], job_a["id"], chunk_count=1, source_ids=[])
    store.add_source(project_b, filename="b.md", media_type="text/markdown", content=b"# b")
    with pytest.raises(KeyError):
        store.record_answer(
            project_b,
            "personal",
            corpus_a["id"],
            question="?",
            answer="!",
            model="m",
            sources=[],
        )


def test_migration_from_text_local_keeps_sources_and_supersedes_corpora(tmp_path):
    db = tmp_path / "projects.db"
    with sqlite3.connect(db) as old:
        old.executescript(
            """
            CREATE TABLE rag_project(id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT, description TEXT,
              rag_profile TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
            CREATE TABLE rag_source(id TEXT PRIMARY KEY, project_id TEXT, tenant_id TEXT, original_name TEXT,
              media_type TEXT, storage_path TEXT, checksum_sha256 TEXT, size_bytes INTEGER, status TEXT,
              error TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
            CREATE TABLE rag_corpus_version(id TEXT PRIMARY KEY, project_id TEXT, tenant_id TEXT,
              engine_profile TEXT, status TEXT, source_count INTEGER, chunk_count INTEGER, created_at TEXT,
              completed_at TEXT, error TEXT);
            CREATE TABLE rag_ingestion_job(id TEXT PRIMARY KEY, project_id TEXT, tenant_id TEXT,
              corpus_version_id TEXT, status TEXT, source_count INTEGER, chunk_count INTEGER, error TEXT,
              created_at TEXT, started_at TEXT, completed_at TEXT);
            CREATE TABLE rag_chunk(id TEXT PRIMARY KEY, body TEXT);
            CREATE VIRTUAL TABLE rag_chunk_fts USING fts5(chunk_id UNINDEXED, body);
            CREATE TABLE rag_retrieval(id TEXT PRIMARY KEY, query TEXT);
            CREATE TABLE rag_citation(id TEXT PRIMARY KEY, retrieval_id TEXT, chunk_id TEXT);
            INSERT INTO rag_project VALUES('prj_1','personal','Viejo','','text-local','t','t',NULL);
            INSERT INTO rag_source VALUES('src_1','prj_1','personal','a.md','text/markdown','/x/a.md','h',2,
              'indexed',NULL,'t','t',NULL);
            INSERT INTO rag_corpus_version VALUES('corpus_1','prj_1','personal','text-local','completed',1,3,
              't','t',NULL);
            """
        )
    store = ProjectStore(db, tmp_path / "sources", tmp_path / "corpus")
    project = store.get_project("prj_1")
    assert project["rag_profile"] == "monkeygrab"
    assert [s["original_name"] for s in store.list_sources("prj_1")] == ["a.md"]
    assert store.latest_completed_corpus("prj_1", "personal") is None
    assert store.rag_status("prj_1")["corpus_version"]["status"] == "superseded"
    with sqlite3.connect(db) as conn:
        names = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert "rag_chunk" not in names and "rag_chunk_fts" not in names and "rag_retrieval" not in names
    assert "rag_answer" in names and "rag_citation" in names
