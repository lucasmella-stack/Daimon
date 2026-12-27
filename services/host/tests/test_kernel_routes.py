"""Contrato de `/v1/kernel/state` y `/v1/kernel/check`, el backend del panel Cerebro.

Desde el 5/11 todo va por texto: no hay estados KV precompilados. Lo que se prueba es que el
panel diga eso sin mentir (el kernel ocupa prompt, los módulos van «por texto») y que la prueba
en vivo le pregunte al modelo local con el kernel al frente, como en un turno de chat.
"""

from __future__ import annotations

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import chat_pipeline
from daimon_host.routes import kernel_routes


@pytest.fixture
def repo(tmp_path, monkeypatch):
    """Un repo mínimo: el kernel y dos módulos."""
    corpora = tmp_path / "corpora"
    corpora.mkdir()
    (corpora / "kernel_parasitcortex_corpus.md").write_text("k" * 400, encoding="utf-8")
    (corpora / "uv_corpus.md").write_text("u" * 800, encoding="utf-8")
    (corpora / "docker_corpus.md").write_text("d" * 1200, encoding="utf-8")
    (corpora / "kernel.json").write_text(
        json.dumps(
            {
                "sections": [{"facts": [{"key": "a"}, {"key": "b"}]}, {"facts": [{"key": "c"}]}],
                "modules": [{"key": "uv"}, {"key": "docker"}],
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(kernel_routes, "_repo_root", lambda: tmp_path)
    return tmp_path


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(kernel_routes.build_router())
    return TestClient(app)


def test_everything_is_reported_as_text(repo, monkeypatch):
    """Sin estados el kernel SÍ ocupa prompt, y hay que decirlo; la variable vieja no cambia nada."""
    monkeypatch.setenv("DAIMON_NATIVE_STATES_DIR", str(repo / "slots"))
    body = _client().get("/v1/kernel/state").json()

    assert body["engine"]["kind"] == "text"
    assert body["engine"]["online"] is True
    assert body["engine"]["occupiedTokens"] == 100  # 400 chars / 4
    assert body["engine"]["metrics"] == {"restoreSeconds": None}
    assert body["kernel"]["status"] == "loaded"
    by_id = {m["id"]: m for m in body["modules"]}
    assert {by_id["uv"]["status"], by_id["docker"]["status"]} == {"missing"}
    assert by_id["uv"]["artifactName"] is None and by_id["uv"]["sizeBytes"] == 0


def test_without_a_kernel_the_engine_is_not_online(repo):
    (repo / "corpora" / "kernel.json").unlink()
    assert _client().get("/v1/kernel/state").json()["engine"]["online"] is False


def test_kernel_is_not_listed_among_the_modules(repo):
    """El kernel va al centro del circuito; nunca como una punta más."""
    body = _client().get("/v1/kernel/state").json()

    assert body["kernel"]["role"] == "kernel"
    assert body["kernel"]["extra"] == {"facts": 3, "modulePointers": 2}
    assert all(m["role"] == "module" for m in body["modules"])
    assert not [m for m in body["modules"] if "kernel" in m["id"]]


def test_missing_kernel_json_degrades_without_breaking_the_panel(repo):
    """Sin `kernel.json` el panel sigue dibujando los módulos."""
    (repo / "corpora" / "kernel.json").unlink()
    body = _client().get("/v1/kernel/state").json()

    assert body["kernel"] is None
    assert len(body["modules"]) == 2


def test_prompt_modules_are_always_loaded_and_never_missing(repo):
    """`toolcalling_*` no son estados KV del router: van en el system prompt de
    un agente en cada turno. Mostrarlos como "falta artefacto" era mentira."""
    (repo / "corpora" / "toolcalling_browser_corpus.md").write_text("b" * 400, encoding="utf-8")
    body = _client().get("/v1/kernel/state").json()
    by_id = {m["id"]: m for m in body["modules"]}
    m = by_id["toolcalling_browser"]
    assert m["status"] == "loaded"
    assert m["artifactName"] is None
    assert m["extra"] == {"engine": "prompt", "agent": "browser_agent", "origin": "prompt"}
    assert m["enabled"] is True
    assert m["corpusTokens"] == 100


# ---- La previsualización y la prueba en vivo (30/9) -------------------------

_KERNEL_WITH_CONTENT = {
    "sections": [
        {
            "title": "Identidad y operador",
            "facts": [
                {
                    "key": "daimon.author.name",
                    "value": "Lucas Mella",
                    "is": "quien lo creó",
                    "ask": "¿Cómo se llama el operador de Daimon?",
                },
                {
                    "key": "daimon.rule1",
                    "value": "verificar el artefacto",
                    "is": "la regla 1",
                    "ask": "¿Qué dice la regla 1 de Daimon?",
                },
            ],
        }
    ],
    "modules": [["uv", "gestor de paquetes de Python"], ["idott", "el localizador Bluetooth"]],
}


@pytest.fixture
def kernel_content(repo):
    (repo / "corpora" / "kernel.json").write_text(json.dumps(_KERNEL_WITH_CONTENT), encoding="utf-8")
    return repo


def _asks(monkeypatch, answer, reason=None) -> list[str]:
    asked: list[str] = []
    monkeypatch.setattr(kernel_routes, "_ask_with_kernel", lambda q: asked.append(q) or (answer, reason))
    return asked


def test_state_carries_what_the_kernel_knows(kernel_content):
    """El panel muestra lo que Daimon sabe siempre: secciones, hechos y los módulos que conoce."""
    content = _client().get("/v1/kernel/state").json()["content"]

    assert content["sections"] == [
        {
            "title": "Identidad y operador",
            "facts": [
                {"key": "daimon.author.name", "value": "Lucas Mella", "is": "quien lo creó"},
                {"key": "daimon.rule1", "value": "verificar el artefacto", "is": "la regla 1"},
            ],
        }
    ]
    assert content["pointers"] == [
        {"id": "uv", "description": "gestor de paquetes de Python"},
        {"id": "idott", "description": "el localizador Bluetooth"},
    ]


def test_check_asks_the_kernel_and_grades_the_answer(kernel_content, monkeypatch):
    asked = _asks(monkeypatch, "El operador de Daimon se llama Lucas Mella.")
    body = _client().post("/v1/kernel/check", json={"key": "daimon.author.name"}).json()

    assert asked == ["¿Cómo se llama el operador de Daimon?"]
    assert body["ok"] is True
    assert body["expected"] == "Lucas Mella"
    assert body["answer"] == "El operador de Daimon se llama Lucas Mella."
    assert body["seconds"] >= 0


def test_check_fails_when_the_answer_misses_the_fact(kernel_content, monkeypatch):
    _asks(monkeypatch, "Revisar el log del comando.")
    assert _client().post("/v1/kernel/check", json={"key": "daimon.rule1"}).json()["ok"] is False


def test_check_does_not_count_an_abstention(kernel_content, monkeypatch):
    """ "No sé, verificar el artefacto quizás" no es saberlo."""
    _asks(monkeypatch, "No sé; ¿verificar el artefacto?")
    assert _client().post("/v1/kernel/check", json={"key": "daimon.rule1"}).json()["ok"] is False


def test_check_says_why_when_the_model_cannot_answer(kernel_content, monkeypatch):
    _asks(monkeypatch, None, "El modelo local no contestó.")
    body = _client().post("/v1/kernel/check", json={"key": "daimon.rule1"}).json()
    assert body["ok"] is False and body["answer"] is None
    assert body["reason"] == "El modelo local no contestó."


def test_check_without_key_picks_a_fact_of_the_kernel(kernel_content, monkeypatch):
    _asks(monkeypatch, "Lucas Mella")
    body = _client().post("/v1/kernel/check", json={}).json()
    assert body["key"] in {"daimon.author.name", "daimon.rule1"}


def test_check_unknown_fact_is_404(kernel_content):
    assert _client().post("/v1/kernel/check", json={"key": "no.existe"}).status_code == 404


class _Resp:
    def __init__(self, content):
        self._content = content

    def raise_for_status(self):
        pass

    def json(self):
        return {"choices": [{"message": {"content": self._content}}]}


def test_the_question_goes_with_the_kernel_in_front_like_a_chat_turn(monkeypatch):
    """Mismo prefijo que un turno local (`_lead_with_kernel`): así llama.cpp lo reusa."""
    monkeypatch.setattr(chat_pipeline, "_kernel_text", lambda: "KERNEL DE PRUEBA")
    sent = {}
    monkeypatch.setattr(kernel_routes.httpx, "post", lambda url, json, timeout: sent.update(json) or _Resp(" Lucas "))

    assert kernel_routes._ask_with_kernel("¿quién?") == ("Lucas", None)
    system, user = sent["messages"]
    assert system["role"] == "system" and system["content"].endswith("KERNEL DE PRUEBA")
    assert user == {"role": "user", "content": "¿quién?"}
    assert sent["temperature"] == 0


def test_a_model_that_is_down_is_a_reason_not_a_crash(monkeypatch):
    monkeypatch.setattr(chat_pipeline, "_kernel_text", lambda: "KERNEL")

    def down(*_a, **_kw):
        raise ConnectionError("no contesta")

    monkeypatch.setattr(kernel_routes.httpx, "post", down)
    assert kernel_routes._ask_with_kernel("¿quién?") == (None, "El modelo local no contestó.")


def test_without_a_kernel_file_it_says_so(monkeypatch):
    monkeypatch.setattr(chat_pipeline, "_kernel_text", lambda: None)
    answer, reason = kernel_routes._ask_with_kernel("¿quién?")
    assert answer is None and "kernel" in reason


def test_la_regla_de_idioma_va_antes_del_kernel():
    """Al principio es donde funciona (28/11: 48 de 48 contra 39; al final no cambia nada)."""
    from daimon_host.backends import ChatMessage

    [system, user] = chat_pipeline._lead_with_kernel([ChatMessage(role="user", content="hola")], "KERNEL")
    assert system.content.startswith("Idioma: respondé en el idioma en que te escribe la persona.")
    assert (
        system.content.index("Idioma:")
        < system.content.index("Manual interno de Daimon")
        < system.content.index("KERNEL")
    )
    # Lo que ya traía el system del cliente queda después, como antes.
    [junto, _] = chat_pipeline._lead_with_kernel(
        [ChatMessage(role="system", content="DEL CLIENTE"), ChatMessage(role="user", content="hola")], "KERNEL"
    )
    assert junto.content.startswith("Idioma:") and junto.content.endswith("DEL CLIENTE")


def test_el_encuadre_deja_el_kernel_como_material_de_consulta():
    """Con «hechos sobre vos… usalos» el modelo chico contestaba una receta con «no tengo acceso a
    módulos de recetas»: el encuadre dice para qué es el manual y que lo demás se hace."""
    from daimon_host.chat_pipeline import _KERNEL_LEAD

    assert "sólo material de consulta" in _KERNEL_LEAD
    assert "hacé lo que te piden" in _KERNEL_LEAD and "sin nombrar el manual" in _KERNEL_LEAD
    assert "sobre vos" not in _KERNEL_LEAD


def test_el_estado_dice_que_nube_puede_redactar_un_modulo_y_solo_si_hay(repo, monkeypatch):
    """El formulario ofrece la nube como redactora sólo si hay una configurada ahora."""
    monkeypatch.setenv("DAIMON_NATIVE_STATES_DIR", str(repo / "slots"))
    assert _client().get("/v1/kernel/state").json()["cloudWriter"] is None
    nube = {"hay": True}
    app = FastAPI()
    app.include_router(
        kernel_routes.build_router(
            cloud_writer=lambda: ("modelo-de-nube", lambda _m: ("", "")) if nube["hay"] else None
        )
    )
    cliente = TestClient(app)
    assert cliente.get("/v1/kernel/state").json()["cloudWriter"] == "modelo-de-nube"
    nube["hay"] = False  # se desconectó con la app abierta
    assert cliente.get("/v1/kernel/state").json()["cloudWriter"] is None
