"""MonkeyGrabRagEngine against a doubled headless service (httpx.MockTransport)."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.monkeygrab_rag import (
    MonkeyGrabRagEngine,
    _normalize_sources,
    index_timeout_secs,
    iter_sse,
    materialize_docs,
    read_pin,
)
from daimon_host.project_rag import ProjectStore, RagError, RagNoResults, RagSources, RagToken
from daimon_host.routes.projects_routes import build_projects_router


def _store(tmp_path):
    return ProjectStore(tmp_path / "projects.db", tmp_path / "sources", tmp_path / "corpus")


def _engine(tmp_path, handler, *, pin=None):
    transport = httpx.MockTransport(handler)
    return MonkeyGrabRagEngine(
        _store(tmp_path),
        base_url="http://rag.test",
        token="tok",
        pin_path=pin,
        client_factory=lambda: httpx.Client(transport=transport, base_url="http://rag.test"),
        synchronous=True,
    )


def _project_with_sources(store):
    project_id = store.create_project(name="P")["id"]
    a = store.add_source(project_id, filename="paper.pdf", media_type="application/pdf", content=b"%PDF-1.4 a")
    b = store.add_source(project_id, filename="notes.md", media_type="text/markdown", content=b"# b")
    return project_id, a, b


def test_index_timeout_covers_a_long_cpu_indexing_and_is_configurable(monkeypatch):
    monkeypatch.delenv("DAIMON_MONKEYGRAB_INDEX_TIMEOUT_SECS", raising=False)
    assert index_timeout_secs() == 6 * 3600
    monkeypatch.setenv("DAIMON_MONKEYGRAB_INDEX_TIMEOUT_SECS", "900")
    assert index_timeout_secs() == 900
    for bad in ("nope", "-5", "0"):
        monkeypatch.setenv("DAIMON_MONKEYGRAB_INDEX_TIMEOUT_SECS", bad)
        assert index_timeout_secs() == 6 * 3600


def test_materialize_docs_uses_display_names_and_prefixes_collisions(tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    (src / "src_1.pdf").write_bytes(b"%PDF a")
    (src / "src_2.pdf").write_bytes(b"%PDF b")
    sources = [
        {"id": "src_1abcdef0123", "original_name": "paper.pdf", "storage_path": str(src / "src_1.pdf")},
        {"id": "src_2abcdef0123", "original_name": "paper.pdf", "storage_path": str(src / "src_2.pdf")},
    ]
    docs = tmp_path / "docs"
    manifest = materialize_docs(sources, docs)
    assert manifest == {"paper.pdf": "src_1abcdef0123", "src_2abc_paper.pdf": "src_2abcdef0123"}
    assert (docs / "paper.pdf").read_bytes() == b"%PDF a"
    assert (docs / "src_2abc_paper.pdf").read_bytes() == b"%PDF b"


def test_materialize_docs_resolves_to_the_stored_source_in_every_corpus_version(tmp_path):
    # MonkeyGrab cachea MinerU por la ruta resuelta del PDF: dos versiones del
    # corpus tienen que resolver al mismo fichero para no re-extraerlo.
    src = tmp_path / "src"
    src.mkdir()
    (src / "src_1.pdf").write_bytes(b"%PDF a")
    sources = [{"id": "src_1abcdef0123", "original_name": "paper.pdf", "storage_path": str(src / "src_1.pdf")}]
    first = tmp_path / "corpus_1" / "docs"
    second = tmp_path / "corpus_2" / "docs"
    materialize_docs(sources, first)
    materialize_docs(sources, second)
    assert (first / "paper.pdf").resolve() == (second / "paper.pdf").resolve() == (src / "src_1.pdf").resolve()
    # El nombre que ve MonkeyGrab (y cita) sigue siendo el original.
    assert (first / "paper.pdf").name == "paper.pdf"


def test_materialize_docs_disambiguates_triple_collisions(tmp_path):
    # Three sources share the name and two share the id[:8] prefix: every
    # source still gets its own manifest entry and its own file on disk.
    src = tmp_path / "src"
    src.mkdir()
    for leaf in ("src_1.pdf", "src_2.pdf", "src_3.pdf"):
        (src / leaf).write_bytes(f"%PDF {leaf}".encode())
    sources = [
        {"id": "src_1abc00000001", "original_name": "paper.pdf", "storage_path": str(src / "src_1.pdf")},
        {"id": "src_2abc00000001", "original_name": "paper.pdf", "storage_path": str(src / "src_2.pdf")},
        {"id": "src_2abc00000002", "original_name": "paper.pdf", "storage_path": str(src / "src_3.pdf")},
    ]
    docs = tmp_path / "docs"
    manifest = materialize_docs(sources, docs)
    assert manifest == {
        "paper.pdf": "src_1abc00000001",
        "src_2abc_paper.pdf": "src_2abc00000001",
        "src_2abc_2_paper.pdf": "src_2abc00000002",
    }
    assert sorted(p.name for p in docs.iterdir()) == sorted(manifest)
    assert (docs / "src_2abc_2_paper.pdf").read_bytes() == b"%PDF src_3.pdf"


def test_un_documento_corto_llega_con_largo_suficiente_para_que_el_lector_no_lo_descarte(tmp_path):
    # MonkeyGrab saltea los textos de menos de 150 letras y da por fallada la lectura de TODO el
    # proyecto: una nota de una línea dejaba afuera a los demás documentos.
    nota = tmp_path / "src_1.md"
    nota.write_text("\ufeffLa reunión es el martes a las 10.\n", encoding="utf-8")
    largo = tmp_path / "src_2.md"
    largo.write_text("x" * 150, encoding="utf-8")
    docs = tmp_path / "docs"
    manifest = materialize_docs(
        [
            {"id": "src_1", "original_name": "nota.md", "storage_path": str(nota)},
            {"id": "src_2", "original_name": "largo.txt", "storage_path": str(largo)},
        ],
        docs,
    )
    assert manifest == {"nota.md": "src_1", "largo.txt": "src_2"}
    leido = (docs / "nota.md").read_text(encoding="utf-8-sig")
    assert leido.startswith("La reunión es el martes a las 10.\n")
    assert len(leido.strip()) >= 150
    # Lo que subió la persona queda igual, y el que ya alcanza sigue siendo un enlace.
    assert nota.read_text(encoding="utf-8-sig") == "La reunión es el martes a las 10.\n"
    assert (docs / "largo.txt").is_symlink()


def test_los_renglones_en_blanco_no_cuentan_como_texto(tmp_path):
    stored = tmp_path / "src_1.md"
    stored.write_text("Comprar pan." + "\n" * 900 + "Y leche.", encoding="utf-8")
    materialize_docs([{"id": "src_1", "original_name": "a.md", "storage_path": str(stored)}], tmp_path / "docs")
    leido = (tmp_path / "docs" / "a.md").read_text(encoding="utf-8")
    assert len("".join(leido.split())) >= 100 and "Nota de Daimon" in leido


@pytest.mark.parametrize("content", [b"", b" \n", b"\xff\xfe\x00"])
def test_un_documento_vacio_o_ilegible_pasa_como_esta(tmp_path, content):
    # Sin texto no hay nada que completar: que lo diga el lector, no un relleno que lo tape.
    stored = tmp_path / "src_1.txt"
    stored.write_bytes(content)
    materialize_docs([{"id": "src_1", "original_name": "a.txt", "storage_path": str(stored)}], tmp_path / "docs")
    assert (tmp_path / "docs" / "a.txt").read_bytes() == content


def test_read_pin_parses_key_values(tmp_path):
    pin = tmp_path / "monkeygrab.pin"
    pin.write_text("repo=https://github.com/iDiagoValeta/localOllamaRAG\ncommit=abc123\n")
    assert read_pin(pin) == {"repo": "https://github.com/iDiagoValeta/localOllamaRAG", "commit": "abc123"}
    assert read_pin(tmp_path / "missing.pin") == {}


def test_health_ok_and_pin_match(tmp_path):
    pin = tmp_path / "monkeygrab.pin"
    pin.write_text("commit=abc123\n")
    seen = {}

    def handler(request):
        seen["auth"] = request.headers.get("authorization")
        return httpx.Response(200, json={"ok": True, "commit": "abc123", "cuda": {"available": True}})

    health = _engine(tmp_path, handler, pin=pin).health()
    assert health.ok is True and health.pin_match is True and health.cuda == {"available": True}
    assert seen["auth"] == "Bearer tok"


def test_health_reports_pin_mismatch_and_service_reason(tmp_path):
    pin = tmp_path / "monkeygrab.pin"
    pin.write_text("commit=expected\n")
    engine = _engine(
        tmp_path,
        lambda r: httpx.Response(
            503, json={"ok": False, "reason": "CUDA is not available", "commit": "other", "cuda": {}}
        ),
        pin=pin,
    )
    health = engine.health()
    assert health.ok is False and health.reason == "CUDA is not available" and health.pin_match is False


def test_health_when_service_is_unreachable(tmp_path):
    def handler(request):
        raise httpx.ConnectError("refused")

    health = _engine(tmp_path, handler).health()
    assert health.ok is False and "unreachable" in health.reason and health.pin_match is None


def test_health_is_cached_for_30_seconds(tmp_path, monkeypatch):
    calls = {"n": 0}

    def handler(request):
        calls["n"] += 1
        return httpx.Response(200, json={"ok": True, "commit": "abc123", "cuda": {}})

    engine = _engine(tmp_path, handler)

    clock = {"t": 1000.0}
    monkeypatch.setattr("daimon_host.monkeygrab_rag.time.monotonic", lambda: clock["t"])

    engine.health()
    clock["t"] += 10.0
    engine.health()
    assert calls["n"] == 1

    engine.health(force=True)
    assert calls["n"] == 2

    clock["t"] += 31.0
    engine.health()
    assert calls["n"] == 3


def test_index_materializes_docs_and_completes_the_corpus(tmp_path):
    seen = {}

    def handler(request):
        if request.url.path.endswith("/index"):
            seen["body"] = json.loads(request.content)
            seen["path"] = request.url.path
            return httpx.Response(
                200, json={"documents_indexed": 2, "chunks_indexed": 9, "fingerprint": "fp", "seconds": 1}
            )
        return httpx.Response(404)

    engine = _engine(tmp_path, handler)
    project_id, a, b = _project_with_sources(engine.store)
    job = engine.index(project_id)
    assert job["status"] == "completed" and job["chunk_count"] == 9
    corpus = engine.store.latest_completed_corpus(project_id)
    assert seen["path"] == f"/stores/{corpus['id']}/index"
    docs = Path(seen["body"]["docs_folder"])
    assert sorted(p.name for p in docs.iterdir()) == ["notes.md", "paper.pdf"]
    assert seen["body"]["data_dir"] == str(docs.parent)
    assert corpus["manifest"] == {"paper.pdf": a["id"], "notes.md": b["id"]}
    assert {s["status"] for s in engine.store.list_sources(project_id)} == {"indexed"}


def test_index_failure_marks_the_job_failed_with_the_service_message(tmp_path):
    engine = _engine(
        tmp_path, lambda r: httpx.Response(502, json={"ok": False, "message": "Indexing failed on all 2 file(s)"})
    )
    project_id, _a, _b = _project_with_sources(engine.store)
    job = engine.index(project_id)
    assert job["status"] == "failed" and "Indexing failed" in job["error"]
    assert engine.store.latest_completed_corpus(project_id) is None


def test_index_without_sources_raises(tmp_path):
    engine = _engine(tmp_path, lambda r: httpx.Response(200, json={}))
    project_id = engine.store.create_project(name="Empty")["id"]
    with pytest.raises(ValueError, match="no active sources"):
        engine.index(project_id)


def test_index_marks_the_job_failed_when_a_source_file_is_missing(tmp_path):
    # The corpus/job rows are already persisted by create_corpus_version() before
    # materialization runs, so a missing file must not leave them stuck at "queued".
    engine = _engine(tmp_path, lambda r: httpx.Response(200, json={}))
    project_id, a, _b = _project_with_sources(engine.store)
    missing = next(s for s in engine.store.active_sources(project_id) if s["id"] == a["id"])
    Path(missing["storage_path"]).unlink()

    job = engine.index(project_id)

    assert job["status"] == "failed"
    assert "No such file" in job["error"]
    assert engine.store.latest_completed_corpus(project_id) is None
    assert engine.store.rag_status(project_id)["latest_job"]["status"] == "failed"


def _sse(*events):
    return "".join(f"event: {name}\ndata: {json.dumps(payload)}\n\n" for name, payload in events).encode()


def _ready_engine(tmp_path, handler):
    engine = _engine(tmp_path, handler)
    project_id, a, _b = _project_with_sources(engine.store)
    corpus, job = engine.store.create_corpus_version(project_id)
    engine.store.set_corpus_manifest(corpus["id"], {"paper.pdf": a["id"], "notes.md": _b["id"]})
    engine.store.complete_corpus(corpus["id"], job["id"], chunk_count=3, source_ids=[a["id"]])
    return engine, project_id, a, corpus


def test_answer_streams_tokens_then_sources_and_records_the_answer(tmp_path):
    seen = {}

    def handler(request):
        seen["body"] = json.loads(request.content)
        seen["path"] = request.url.path
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=_sse(
                ("token", {"token": "Mide "}),
                ("token", {"token": "X."}),
                (
                    "done",
                    {
                        "done": True,
                        "sources": [{"document": "paper.pdf", "pages": [2], "best_page": 2}],
                        "metrics": {"generation": {"model": "qwen3-vl-30b"}},
                    },
                ),
            ),
        )

    engine, project_id, a, corpus = _ready_engine(tmp_path, handler)
    events = list(engine.answer(project_id, "¿Qué mide el paper?"))
    assert events[:2] == [RagToken("Mide "), RagToken("X.")]
    closing = events[2]
    assert isinstance(closing, RagSources) and closing.model == "qwen3-vl-30b"
    assert closing.sources == [{"source_id": a["id"], "document": "paper.pdf", "pages": [2], "best_page": 2, "rank": 1}]
    assert seen["path"] == f"/stores/{corpus['id']}/rag"
    assert seen["body"]["message"] == "¿Qué mide el paper?" and seen["body"]["stream"] is True
    stored = engine.store.get_answer(project_id, closing.answer_id)
    assert stored["answer"] == "Mide X."


def test_answer_forwards_the_chosen_model_only_when_there_is_one(tmp_path):
    bodies = []

    def handler(request):
        bodies.append(json.loads(request.content))
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=_sse(
                ("token", {"token": "Sí."}),
                ("done", {"done": True, "sources": [], "metrics": {}}),
            ),
        )

    engine, project_id, _a, _corpus = _ready_engine(tmp_path, handler)
    list(engine.answer(project_id, "¿Qué mide el paper?", model="deepseek-v4-flash"))
    list(engine.answer(project_id, "¿Qué mide el paper?"))
    assert bodies[0]["model"] == "deepseek-v4-flash" and bodies[0]["backend"] == "openai"
    assert "model" not in bodies[1] and "backend" not in bodies[1]


def test_answer_records_the_conversation_it_was_asked_in(tmp_path):
    def handler(request):
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=_sse(
                ("token", {"token": "Sí."}),
                ("done", {"done": True, "sources": [], "metrics": {}}),
            ),
        )

    engine, project_id, _a, _corpus = _ready_engine(tmp_path, handler)
    list(engine.answer(project_id, "¿Qué mide el paper?", conversation_id="c1"))
    list(engine.answer(project_id, "¿Qué mide el paper?"))
    assert [a["conversation_id"] for a in engine.store.list_answers(project_id)] == ["c1", None]


def test_answer_done_without_best_page_still_records(tmp_path):
    # A `done` block may omit best_page (or send nulls): the answer must be
    # recorded with defaults, not raise after tokens were already emitted.
    def handler(request):
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=_sse(
                ("token", {"token": "Mide "}),
                (
                    "done",
                    {
                        "done": True,
                        "sources": [
                            {"document": "paper.pdf", "pages": [2]},
                            {"document": "notes.md", "pages": None, "best_page": None},
                        ],
                        "metrics": {"generation": {"model": "qwen3-vl-30b"}},
                    },
                ),
            ),
        )

    engine, project_id, a, corpus = _ready_engine(tmp_path, handler)
    events = list(engine.answer(project_id, "¿Qué mide el paper?"))
    closing = events[-1]
    assert isinstance(closing, RagSources)
    manifest = engine.store.latest_completed_corpus(project_id)["manifest"]
    assert closing.sources == [
        {"source_id": a["id"], "document": "paper.pdf", "pages": [2], "best_page": 0, "rank": 1},
        {"source_id": manifest["notes.md"], "document": "notes.md", "pages": [], "best_page": 0, "rank": 2},
    ]
    stored = engine.store.get_answer(project_id, closing.answer_id)
    assert stored["answer"] == "Mide " and len(stored["citations"]) == 2


def test_run_index_marks_job_failed_when_mark_job_running_fails(tmp_path, monkeypatch):
    # mark_job_running() runs inside the try: if it raises, the job still ends
    # failed via fail_corpus instead of staying queued forever.
    engine = _engine(tmp_path, lambda r: httpx.Response(200, json={"chunks_indexed": 1}))
    project_id, a, _b = _project_with_sources(engine.store)
    corpus, job = engine.store.create_corpus_version(project_id)

    def _boom(job_id):
        raise RuntimeError("db locked")

    monkeypatch.setattr(engine.store, "mark_job_running", _boom)
    engine._run_index(project_id, "personal", corpus["id"], job["id"], tmp_path / "corpus", [a["id"]])

    stored = engine.store.get_ingestion_job(project_id, job["id"])
    assert stored["status"] == "failed" and "db locked" in stored["error"]
    assert engine.store.latest_completed_corpus(project_id) is None


def test_answer_no_results_yields_the_event_without_recording(tmp_path):
    engine, project_id, _a, _c = _ready_engine(
        tmp_path, lambda r: httpx.Response(200, json={"ok": False, "error": "no_results"})
    )
    assert list(engine.answer(project_id, "¿Hay algo sobre esto?")) == [RagNoResults()]


def test_answer_short_question_raises_before_calling_the_service(tmp_path):
    engine, project_id, _a, _c = _ready_engine(
        tmp_path, lambda r: httpx.Response(400, json={"ok": False, "error": "question_too_short"})
    )
    with pytest.raises(ValueError, match="too short"):
        list(engine.answer(project_id, "hola"))


def test_answer_without_completed_corpus_raises(tmp_path):
    engine = _engine(tmp_path, lambda r: httpx.Response(200, json={}))
    project_id, _a, _b = _project_with_sources(engine.store)
    with pytest.raises(ValueError, match="no completed corpus"):
        list(engine.answer(project_id, "¿Qué dice el documento?"))


def test_answer_mid_stream_error_is_an_event(tmp_path):
    engine, project_id, _a, _c = _ready_engine(
        tmp_path,
        lambda r: httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=_sse(("token", {"token": "a"}), ("error", {"error": "model down"})),
        ),
    )
    events = list(engine.answer(project_id, "¿Qué dice el documento?"))
    assert events[0] == RagToken("a") and events[1].reason == "model down"


def test_answer_service_failure_raises_runtime_error(tmp_path):
    engine, project_id, _a, _c = _ready_engine(
        tmp_path, lambda r: httpx.Response(502, json={"ok": False, "message": "embedder died"})
    )
    with pytest.raises(RuntimeError, match="embedder died"):
        list(engine.answer(project_id, "¿Qué dice el documento?"))


def test_iter_sse_flushes_the_final_event_without_trailing_blank_line():
    # A stream that ends right after "data:" with no closing blank line must
    # still yield its last event instead of silently dropping it.
    assert list(iter_sse(iter(["event: done", 'data: {"done": true}']))) == [("done", {"done": True})]


def test_iter_sse_reports_malformed_json_as_runtime_error():
    # json.JSONDecodeError is a ValueError, which the ask route maps to 409;
    # garbage from the service is an upstream failure, so it must surface as
    # RuntimeError (503) with the original detail kept.
    with pytest.raises(RuntimeError, match="malformed JSON"):
        list(iter_sse(iter(["event: token", "data: {not json"])))


def _ask_client(tmp_path, handler):
    """TestClient over the real engine: corrupt SSE must reach the HTTP contract."""
    engine = _engine(tmp_path, handler)
    project_id, a, _b = _project_with_sources(engine.store)
    corpus, job = engine.store.create_corpus_version(project_id)
    engine.store.set_corpus_manifest(corpus["id"], {"paper.pdf": a["id"]})
    engine.store.complete_corpus(corpus["id"], job["id"], chunk_count=1, source_ids=[a["id"]])
    app = FastAPI()
    app.include_router(build_projects_router(engine.store, engine))
    return TestClient(app), project_id


def _ask_events(body: bytes):
    out = []
    for block in body.decode().strip().split("\n\n"):
        fields = dict(line.split(": ", 1) for line in block.splitlines())
        out.append((fields["event"], json.loads(fields["data"])))
    return out


def test_answer_malformed_sse_first_block_raises_runtime_error(tmp_path):
    engine, project_id, _a, _c = _ready_engine(
        tmp_path,
        lambda r: httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=b"event: token\ndata: {not json\n\n",
        ),
    )
    with pytest.raises(RuntimeError, match="malformed JSON"):
        list(engine.answer(project_id, "¿Qué dice el documento?"))


def test_ask_malformed_sse_first_block_is_503_not_409(tmp_path):
    # The engine raises RuntimeError before the first event, so the eager pull
    # in /ask maps it to 503 (upstream failure), never to 409.
    client, project_id = _ask_client(
        tmp_path,
        lambda r: httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=b"event: token\ndata: {not json\n\n",
        ),
    )
    resp = client.post(f"/v1/projects/{project_id}/ask", json={"question": "¿Qué dice el documento?"})
    assert resp.status_code == 503
    assert "malformed JSON" in resp.json()["detail"]


def test_ask_corruption_after_first_token_becomes_error_frame(tmp_path):
    # Past the first event the response is already a 200 SSE stream, so the
    # corruption surfaces as an `error` frame instead of truncating the stream.
    client, project_id = _ask_client(
        tmp_path,
        lambda r: httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=b'event: token\ndata: {"token": "a"}\n\nevent: token\ndata: {not json\n\n',
        ),
    )
    resp = client.post(f"/v1/projects/{project_id}/ask", json={"question": "¿Qué dice el documento?"})
    assert resp.status_code == 200
    events = _ask_events(resp.content)
    assert events[0] == ("token", {"token": "a"})
    assert events[-1][0] == "error" and "malformed JSON" in events[-1][1]["error"]


def test_normalize_sources_warns_on_non_dict_entries(caplog):
    with caplog.at_level("WARNING", logger="daimon_host.monkeygrab_rag"):
        sources = _normalize_sources([{"document": "paper.pdf", "pages": [1]}, "oops", 42])
    assert sources == [{"document": "paper.pdf", "pages": [1], "best_page": 0}]
    assert len(caplog.records) == 2
    assert "oops" in caplog.text


def test_answer_ignores_a_second_done_event(tmp_path, monkeypatch):
    # A duplicated `done` must not record a second answer nor emit a second
    # RagSources: the first terminal event wins.
    def handler(request):
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=_sse(
                ("token", {"token": "Mide "}),
                (
                    "done",
                    {
                        "done": True,
                        "sources": [{"document": "paper.pdf", "pages": [2], "best_page": 2}],
                        "metrics": {"generation": {"model": "qwen3-vl-30b"}},
                    },
                ),
                (
                    "done",
                    {
                        "done": True,
                        "sources": [{"document": "paper.pdf", "pages": [2], "best_page": 2}],
                        "metrics": {"generation": {"model": "qwen3-vl-30b"}},
                    },
                ),
            ),
        )

    engine, project_id, _a, _c = _ready_engine(tmp_path, handler)
    calls = {"n": 0}
    real_record = engine.store.record_answer

    def _counting(*args, **kwargs):
        calls["n"] += 1
        return real_record(*args, **kwargs)

    monkeypatch.setattr(engine.store, "record_answer", _counting)
    events = list(engine.answer(project_id, "¿Qué mide el paper?"))
    assert calls["n"] == 1
    assert sum(isinstance(event, RagSources) for event in events) == 1


def test_answer_stream_without_terminal_event_is_an_error(tmp_path):
    engine, project_id, _a, _c = _ready_engine(
        tmp_path,
        lambda r: httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=_sse(("token", {"token": "a"})),
        ),
    )
    events = list(engine.answer(project_id, "¿Qué dice el documento?"))
    assert events[0] == RagToken("a")
    assert isinstance(events[1], RagError) and events[1].reason == "stream ended without done"
