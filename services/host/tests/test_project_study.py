"""Estudio de Proyectos: resumen, esquema y cuestionario de un documento, validados."""

from __future__ import annotations

import json
from types import SimpleNamespace

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.project_rag import ProjectStore
from daimon_host.project_study import MAX_DOCUMENT_CHARS
from daimon_host.routes.models_routes import complete_raw
from daimon_host.routes.projects_routes import build_projects_router


def _pdf(text: str) -> bytes:
    """Un PDF mínimo de una página con `text`, con su tabla xref bien contada."""
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode()
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % number + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    for offset in offsets:
        out += b"%010d 00000 n \n" % offset
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref)
    return bytes(out)


class FakeModel:
    def __init__(self, reply: str | Exception):
        self.reply = reply
        self.calls: list[tuple[str | None, list[dict[str, str]]]] = []

    def __call__(self, model, messages):
        self.calls.append((model, messages))
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply


def _client(tmp_path, model: FakeModel):
    store = ProjectStore(tmp_path / "projects.db", tmp_path / "sources", tmp_path / "corpus")
    app = FastAPI()
    app.include_router(build_projects_router(store, engine=None, complete=model))  # type: ignore[arg-type]
    client = TestClient(app)
    project_id = client.post("/v1/projects", json={"name": "P"}).json()["id"]
    return client, store, project_id


SUMMARY = {"title": "Aurora", "summary": "El generador se revisa cada 37 días.", "key_points": ["37 días"]}


def test_resumen_de_un_markdown_con_el_modelo_elegido(tmp_path):
    model = FakeModel("```json\n" + json.dumps(SUMMARY) + "\n```")
    client, store, project_id = _client(tmp_path, model)
    source = store.add_source(
        project_id, filename="aurora.md", media_type="text/markdown", content=b"# Aurora\nCada 37 dias."
    )

    resp = client.post(
        f"/v1/projects/{project_id}/study",
        json={"kind": "summary", "source_id": source["id"], "model": "deepseek-flash"},
    )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["artifact"] == SUMMARY and body["document"] == "aurora.md" and body["truncated"] is False
    chosen, messages = model.calls[0]
    assert chosen == "deepseek-flash"
    assert "Cada 37 dias." in messages[-1]["content"]
    assert "JSON" in messages[0]["content"]


def test_lo_escrito_en_el_cuadro_orienta_el_material_y_vacio_no_suma_nada(tmp_path):
    model = FakeModel(json.dumps(SUMMARY))
    client, store, project_id = _client(tmp_path, model)
    source = store.add_source(project_id, filename="a.md", media_type="text/markdown", content=b"Cada 37 dias.")
    url = f"/v1/projects/{project_id}/study"

    assert (
        client.post(
            url, json={"kind": "summary", "source_id": source["id"], "focus": "  sólo el mantenimiento "}
        ).status_code
        == 200
    )
    assert client.post(url, json={"kind": "summary", "source_id": source["id"], "focus": "   "}).status_code == 200

    focused, blank = (messages[-1]["content"] for _, messages in model.calls)
    assert focused.endswith("Enfocalo en esto que pidió la persona: sólo el mantenimiento")
    assert "Enfocalo" not in blank


def test_lee_el_texto_de_un_pdf(tmp_path):
    model = FakeModel(json.dumps({"title": "B", "sections": [{"title": "Generador", "children": []}]}))
    client, store, project_id = _client(tmp_path, model)
    source = store.add_source(
        project_id, filename="bitacora.pdf", media_type="application/pdf", content=_pdf("Bomba de agua K-914")
    )

    resp = client.post(f"/v1/projects/{project_id}/study", json={"kind": "outline", "source_id": source["id"]})

    assert resp.status_code == 200, resp.text
    sent = model.calls[0][1][-1]["content"]
    assert "Bomba de agua K-914" in sent
    # El texto leído, no el código del PDF.
    assert "%PDF" not in sent and " Tj" not in sent
    assert resp.json()["artifact"]["sections"][0]["title"] == "Generador"


def test_un_pdf_roto_o_sin_texto_es_422_y_no_llega_al_modelo(tmp_path):
    model = FakeModel(json.dumps(SUMMARY))
    client, store, project_id = _client(tmp_path, model)
    client = TestClient(client.app, raise_server_exceptions=False)
    broken = store.add_source(
        project_id, filename="roto.pdf", media_type="application/pdf", content=b"%PDF-1.4\nesto no es un PDF"
    )
    scanned = store.add_source(project_id, filename="escaneado.pdf", media_type="application/pdf", content=_pdf(""))

    for source, why in ((broken, "no se pudo leer"), (scanned, "no tiene texto")):
        resp = client.post(f"/v1/projects/{project_id}/study", json={"kind": "summary", "source_id": source["id"]})
        assert resp.status_code == 422, resp.text
        assert why in resp.json()["detail"]
    assert model.calls == []


def test_un_documento_largo_se_corta_y_se_avisa(tmp_path):
    model = FakeModel(json.dumps(SUMMARY))
    client, store, project_id = _client(tmp_path, model)
    source = store.add_source(
        project_id, filename="largo.txt", media_type="text/plain", content=b"a" * (MAX_DOCUMENT_CHARS + 500)
    )

    resp = client.post(f"/v1/projects/{project_id}/study", json={"kind": "summary", "source_id": source["id"]})

    assert resp.json()["truncated"] is True
    assert model.calls[0][1][-1]["content"].count("a") <= MAX_DOCUMENT_CHARS + 5


def test_un_cuestionario_con_la_respuesta_fuera_de_rango_es_422(tmp_path):
    quiz = {"questions": [{"question": "¿?", "options": ["a", "b", "c", "d"], "answer": 7, "explanation": ""}]}
    client, store, project_id = _client(tmp_path, FakeModel(json.dumps(quiz)))
    source = store.add_source(project_id, filename="a.txt", media_type="text/plain", content=b"texto")

    resp = client.post(f"/v1/projects/{project_id}/study", json={"kind": "quiz", "source_id": source["id"]})

    assert resp.status_code == 422
    assert "questions.0.answer" in resp.json()["detail"]


def test_sin_json_es_422_y_el_modelo_caido_503(tmp_path):
    client, store, project_id = _client(tmp_path, FakeModel("Claro, acá va un resumen lindo."))
    source = store.add_source(project_id, filename="a.txt", media_type="text/plain", content=b"texto")
    assert (
        client.post(f"/v1/projects/{project_id}/study", json={"kind": "summary", "source_id": source["id"]}).status_code
        == 422
    )

    down, store2, project2 = _client(tmp_path / "b", FakeModel(RuntimeError("el modelo no responde")))
    source2 = store2.add_source(project2, filename="a.txt", media_type="text/plain", content=b"texto")
    resp = down.post(f"/v1/projects/{project2}/study", json={"kind": "summary", "source_id": source2["id"]})
    assert resp.status_code == 503 and "no responde" in resp.json()["detail"]


def test_fuente_ajena_404_y_tipo_desconocido_422(tmp_path):
    client, _store, project_id = _client(tmp_path, FakeModel(json.dumps(SUMMARY)))
    assert (
        client.post(f"/v1/projects/{project_id}/study", json={"kind": "summary", "source_id": "nada"}).status_code
        == 404
    )
    assert client.post(f"/v1/projects/{project_id}/study", json={"kind": "poema", "source_id": "x"}).status_code == 422


def test_complete_raw_va_al_local_sin_pensar_y_devuelve_el_texto(tmp_path):
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(json.loads(request.content))
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"ok": 1}'}}]})

    local = SimpleNamespace(
        model_id="daimon-charla", llama=None, raw_endpoint=lambda: ("http://local/v1/chat/completions", {})
    )
    state = SimpleNamespace(local=local, cloud_backend=None)
    reply = complete_raw(
        state,
        None,
        [{"role": "user", "content": "hola"}],
        client_factory=lambda: httpx.Client(transport=httpx.MockTransport(handler)),
    )
    assert reply == '{"ok": 1}'
    assert seen["model"] == "daimon-charla"
    assert seen["chat_template_kwargs"] == {"enable_thinking": False}


def test_complete_raw_avisa_si_el_modelo_se_quedo_sin_espacio_y_da_margen_para_pensar(tmp_path):
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(json.loads(request.content))
        # DeepSeek piensa dentro de `max_tokens`: si se le acaba pensando, el texto llega vacío.
        return httpx.Response(200, json={"choices": [{"finish_reason": "length", "message": {"content": ""}}]})

    local = SimpleNamespace(model_id="m", llama=None, raw_endpoint=lambda: ("http://local/v1/chat/completions", {}))
    state = SimpleNamespace(local=local, cloud_backend=None)
    try:
        complete_raw(
            state,
            None,
            [{"role": "user", "content": "hola"}],
            client_factory=lambda: httpx.Client(transport=httpx.MockTransport(handler)),
        )
    except RuntimeError as exc:
        assert "se quedó sin espacio" in str(exc)
    else:
        raise AssertionError("una respuesta cortada tiene que ser un error con su motivo")
    assert seen["max_tokens"] >= 8000


def test_complete_raw_a_la_nube_no_manda_el_interruptor_del_local_y_si_el_margen():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["auth"] = request.headers.get("authorization")
        seen.update(json.loads(request.content))
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": "listo"}}]})

    local = SimpleNamespace(model_id="m", llama=None, raw_endpoint=lambda: ("http://local/v1/chat/completions", {}))
    cloud = SimpleNamespace(
        model_id="deepseek-flash",
        raw_endpoint=lambda: ("https://nube/v1/chat/completions", {"Authorization": "Bearer prueba"}),
    )
    state = SimpleNamespace(local=local, cloud_backend=cloud)
    reply = complete_raw(
        state,
        "deepseek-flash",
        [{"role": "user", "content": "hola"}],
        client_factory=lambda: httpx.Client(transport=httpx.MockTransport(handler)),
    )
    assert reply == "listo"
    assert seen["url"] == "https://nube/v1/chat/completions"
    assert seen["auth"] == "Bearer prueba"
    assert seen["model"] == "deepseek-flash"
    # `enable_thinking` es del template del local: a la nube no le corresponde.
    assert "chat_template_kwargs" not in seen
    assert seen["max_tokens"] >= 8000


def test_complete_raw_sin_modelo_conocido_o_con_error_del_proveedor_dice_por_que():
    local = SimpleNamespace(model_id="m", llama=None, raw_endpoint=lambda: ("http://local/v1/chat/completions", {}))
    state = SimpleNamespace(local=local, cloud_backend=None)
    factory = lambda: httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(500, text="caído")))  # noqa: E731
    for model, why in (("no-existe", "modelo desconocido"), (None, "contestó 500")):
        try:
            complete_raw(state, model, [{"role": "user", "content": "hola"}], client_factory=factory)
        except RuntimeError as exc:
            assert why in str(exc)
        else:
            raise AssertionError(f"{model!r} tenía que fallar con «{why}»")


def test_el_host_cablea_estudio_con_complete_raw(tmp_path, monkeypatch):
    """Sin el `complete` del servidor, Estudio contesta 503 siempre y los tests con modelo falso no lo ven."""
    from daimon_host.backends import StubBackend
    from daimon_host.routes import models_routes
    from daimon_host.server import create_app

    monkeypatch.delenv("DAIMON_API_KEY", raising=False)
    sent = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return httpx.Response(
            200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(SUMMARY)}}]}
        )

    real_client = httpx.Client
    monkeypatch.setattr(models_routes.httpx, "Client", lambda **_: real_client(transport=httpx.MockTransport(handler)))
    local = StubBackend()
    local.raw_endpoint = lambda: ("http://local/v1/chat/completions", {})  # type: ignore[attr-defined]
    store = ProjectStore(tmp_path / "projects.db", tmp_path / "sources", tmp_path / "corpus")
    project_id = store.create_project(name="P")["id"]
    source = store.add_source(project_id, filename="a.md", media_type="text/markdown", content=b"# Aurora\n37 dias")
    engine = SimpleNamespace(store=store)
    app = create_app(local_backend=local, config_path=tmp_path / "host.json", rag_engine=engine)  # type: ignore[arg-type]

    resp = TestClient(app).post(f"/v1/projects/{project_id}/study", json={"kind": "summary", "source_id": source["id"]})

    assert resp.status_code == 200, resp.text
    assert resp.json()["artifact"]["title"] == "Aurora"
    assert "37 dias" in sent[0]["messages"][-1]["content"]


def _rechazo(status: int, body: str):
    local = SimpleNamespace(model_id="m", llama=None, raw_endpoint=lambda: ("http://local/v1/chat/completions", {}))
    state = SimpleNamespace(local=local, cloud_backend=None)
    try:
        complete_raw(
            state,
            None,
            [{"role": "user", "content": "hola"}],
            client_factory=lambda: httpx.Client(
                transport=httpx.MockTransport(lambda request: httpx.Response(status, text=body))
            ),
        )
    except RuntimeError as exc:
        return str(exc)
    raise AssertionError("un rechazo del proveedor tiene que ser un error")


def test_complete_raw_no_pasa_a_la_pantalla_lo_que_contesto_el_proveedor(caplog):
    # El cuerpo de un rechazo puede traer el id de la cuenta, la clave enmascarada o la URL interna:
    # va al log del host, y a la pantalla sólo el motivo en castellano.
    body = '{"error": {"message": "Invalid API key sk-…abcd for org org_123"}}'
    with caplog.at_level("WARNING"):
        message = _rechazo(401, body)
    assert "org_123" not in message and "sk-" not in message
    assert "401" in message and "clave" in message
    assert "org_123" in caplog.text


def test_complete_raw_dice_el_motivo_segun_el_codigo():
    assert "limitando" in _rechazo(429, "slow down")
    assert "falló" in _rechazo(500, "boom")
    assert "rechazó" in _rechazo(400, "bad request: max_tokens")


def test_el_validador_recorta_a_lo_que_pide_la_consigna(tmp_path):
    from daimon_host.project_study import KEY_POINTS_MAX, OUTLINE_DEPTH, QUIZ_QUESTIONS, build_study

    question = {"question": "¿?", "options": ["a", "b", "c", "d"], "answer": 0, "explanation": ""}
    quiz = build_study("quiz", "d", "texto", FakeModel(json.dumps({"questions": [question] * 8})))
    assert len(quiz["artifact"]["questions"]) == QUIZ_QUESTIONS

    many = {**SUMMARY, "key_points": [f"idea {n}" for n in range(12)]}
    summary = build_study("summary", "d", "texto", FakeModel(json.dumps(many)))
    assert summary["artifact"]["key_points"] == [f"idea {n}" for n in range(KEY_POINTS_MAX)]

    def nested(level: int) -> dict:
        return {"title": f"nivel {level}", "children": [nested(level + 1)] if level < 6 else []}

    outline = build_study("outline", "d", "texto", FakeModel(json.dumps({"title": "T", "sections": [nested(1)]})))
    node, depth = outline["artifact"]["sections"][0], 1
    while node["children"]:
        node, depth = node["children"][0], depth + 1
    assert depth == OUTLINE_DEPTH


def test_la_consigna_y_el_validador_usan_los_mismos_numeros():
    from daimon_host.project_study import _SHAPES, KEY_POINTS_MAX, KEY_POINTS_MIN, OUTLINE_DEPTH, QUIZ_QUESTIONS

    assert f"de {KEY_POINTS_MIN} a {KEY_POINTS_MAX} ideas" in _SHAPES["summary"][1]
    assert f"{QUIZ_QUESTIONS} preguntas" in _SHAPES["quiz"][1]
    assert f"hasta {OUTLINE_DEPTH} niveles" in _SHAPES["outline"][1]
