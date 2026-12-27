"""El Observador: mira en qué está la persona, consulta misMEM y propone una idea concreta.

Vive en el host porque ahí están misMEM y los modelos. El shell le manda lo que
ve (sección, lo que hay en pantalla) y recibe una sugerencia breve, o nada: si
no hay algo útil que decir, el Observador se calla.
"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import observer
from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.provider_connections import ProviderConnectionStore
from daimon_host.routes.observer_routes import build_observer_router


class Local:
    name = "local"
    model_id = "qwen3-vl"
    supports_vision = True

    def __init__(self, answer: str = "Probá correr los tests del lanzador antes de mergear.") -> None:
        self.answer = answer
        self.seen: list[list[ChatMessage]] = []

    def generate(self, messages, **kwargs):
        self.seen.append(messages)
        self.kwargs = kwargs
        return BackendResult(content=self.answer, model_id=self.model_id)


class Memory:
    """Los textos sueltos llegan como hallados por palabras; los dicts, tal cual."""

    def __init__(self, hits: list[str | dict]) -> None:
        self.hits = hits
        self.queries: list[str] = []
        self.private: list[bool] = []

    def recall_hits(self, query: str, limit: int = 5, *, private: bool = False) -> list[dict]:
        self.queries.append(query)
        self.private.append(private)
        return [h if isinstance(h, dict) else {"text": h, "via": None} for h in self.hits[:limit]]


@pytest.fixture()
def setup(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    local = Local()
    memory = Memory(["El 27/9 git checkout borró cambios sin commitear: restaurar desde copia."])
    built: list[dict] = []

    def cloud_backend(base_url, model, **kwargs):
        backend = Local("Idea desde la nube.")
        backend.model_id = model
        built.append({"base_url": base_url, "model": model, **kwargs})
        return backend

    app = FastAPI()
    app.include_router(build_observer_router(lambda: local, store, memory, cloud_backend=cloud_backend))
    return TestClient(app), local, memory, store, built


CONTEXT = {
    "section": "Editor",
    "screen": "tests/test_daimon_launcher.py — 2 tests fallando\ngit status: 3 archivos con cambios sin commitear",
    "trigger": "manual",
}


def test_it_is_off_and_local_until_the_person_turns_it_on(setup):
    client, local, _memory, _store, _built = setup

    assert client.get("/v1/observer").json() == {"enabled": False, "target": "local", "model": None, "available": True}
    response = client.post("/v1/observer/suggest", json={**CONTEXT, "trigger": "error"})

    # Apagado no observa por su cuenta: ni consulta la memoria ni le pregunta al modelo.
    assert response.status_code == 409
    assert local.seen == []


def test_asked_by_hand_it_answers_even_when_off(setup):
    client, local, _memory, _store, _built = setup

    response = client.post("/v1/observer/suggest", json=CONTEXT)

    assert response.status_code == 200
    assert response.json()["suggestion"] == "Probá correr los tests del lanzador antes de mergear."


def test_the_idea_is_built_from_what_is_on_screen_and_what_mismem_knows(setup):
    client, local, memory, _store, _built = setup

    body = client.post("/v1/observer/suggest", json=CONTEXT).json()

    assert body == {
        "suggestion": "Probá correr los tests del lanzador antes de mergear.",
        "source": "local",
        "model": "qwen3-vl",
        "memories": 1,
        "saw_screen": False,
    }
    # misMEM se consulta por lo que la persona tiene delante, no por una frase fija.
    assert "test_daimon_launcher" in memory.queries[0] and "Editor" in memory.queries[0]
    prompt = "\n".join(str(m.content) for m in local.seen[0])
    assert "test_daimon_launcher.py — 2 tests fallando" in prompt
    assert "git checkout borró cambios" in prompt
    # Una idea corta: no un ensayo que tarde medio minuto en local.
    assert local.kwargs["max_tokens"] <= 400


@pytest.mark.parametrize("answer", ["NADA", "nada.", "  NADA  ", ""])
def test_when_the_model_has_nothing_useful_the_observer_stays_quiet(setup, answer):
    client, local, _memory, _store, _built = setup
    local.answer = answer

    body = client.post("/v1/observer/suggest", json=CONTEXT).json()

    assert body["suggestion"] is None


def test_without_mismem_it_still_suggests_from_the_screen(setup):
    client, local, memory, _store, _built = setup
    memory.hits = []

    body = client.post("/v1/observer/suggest", json=CONTEXT).json()

    assert body["suggestion"] and body["memories"] == 0


def test_it_can_be_pointed_at_a_cloud_model_and_says_so(setup):
    client, local, _memory, store, built = setup
    connection = store.create(
        provider="zhipu", label=None, base_url=None, default_model=None, api_key="clave-secreta-123456"
    )

    chosen = client.put("/v1/observer", json={"enabled": True, "target": connection["id"], "model": "glm-5.2"})
    assert chosen.json() == {"enabled": True, "target": connection["id"], "model": "glm-5.2", "available": True}
    body = client.post("/v1/observer/suggest", json={**CONTEXT, "trigger": "error"}).json()

    assert body["suggestion"] == "Idea desde la nube."
    assert body["source"] == "cloud" and body["model"] == "glm-5.2"
    assert built[0]["model"] == "glm-5.2" and built[0]["api_key"] == "clave-secreta-123456"
    assert local.seen == []
    # Lo que va a un modelo de nube no lleva recuerdos personales.
    assert _memory.private == [False]


def test_the_local_observer_may_use_personal_memories(setup):
    client, _local, memory, _store, _built = setup
    client.post("/v1/observer/suggest", json=CONTEXT)
    assert memory.private == [True]


def test_a_cloud_connection_that_is_gone_falls_back_to_local_and_reports_it(setup):
    client, local, _memory, store, built = setup
    connection = store.create(
        provider="zhipu", label=None, base_url=None, default_model=None, api_key="clave-secreta-123456"
    )
    client.put("/v1/observer", json={"enabled": True, "target": connection["id"], "model": "glm-5.2"})
    store.delete(connection["id"])

    assert client.get("/v1/observer").json()["available"] is False
    body = client.post("/v1/observer/suggest", json=CONTEXT).json()

    # Lo que la persona tiene en pantalla no sale a otro proveedor por descarte.
    assert body["source"] == "local"
    assert built == []


def test_put_validates_the_target(setup):
    client, _local, _memory, _store, _built = setup

    assert client.put("/v1/observer", json={"enabled": True, "target": "pc_inventada", "model": "x"}).status_code == 404
    assert client.put("/v1/observer", json={"enabled": True, "target": "pc_x"}).status_code in (400, 404)
    assert client.put("/v1/observer", json={"enabled": True, "target": "local"}).json()["enabled"] is True
    assert client.get("/v1/observer").json()["enabled"] is True


def test_a_model_failure_is_a_502_without_the_exception_text(setup):
    client, local, _memory, _store, _built = setup

    def boom(messages, **kwargs):
        raise RuntimeError("clave-secreta-123456 rechazada")

    local.generate = boom

    response = client.post("/v1/observer/suggest", json=CONTEXT)

    assert response.status_code == 502
    assert "clave-secreta" not in response.text


def test_the_screen_text_is_capped_before_it_reaches_the_model(setup):
    client, local, _memory, _store, _built = setup

    client.post("/v1/observer/suggest", json={**CONTEXT, "screen": "x" * 50_000})

    assert len("\n".join(str(m.content) for m in local.seen[0])) < observer.MAX_SCREEN_CHARS + 3000


def test_turning_it_off_is_remembered(setup):
    client, local, _memory, _store, _built = setup
    client.put("/v1/observer", json={"enabled": True, "target": "local"})
    assert client.post("/v1/observer/suggest", json={**CONTEXT, "trigger": "stuck"}).status_code == 200

    client.put("/v1/observer", json={"enabled": False, "target": "local"})

    assert client.get("/v1/observer").json()["enabled"] is False
    assert client.post("/v1/observer/suggest", json={**CONTEXT, "trigger": "stuck"}).status_code == 409


def test_a_connection_without_credential_is_not_used(setup, monkeypatch):
    client, local, _memory, store, built = setup
    connection = store.create(
        provider="zhipu", label=None, base_url=None, default_model=None, api_key="clave-secreta-123456"
    )
    client.put("/v1/observer", json={"enabled": True, "target": connection["id"], "model": "glm-5.2"})
    monkeypatch.setattr(ProviderConnectionStore, "api_key", lambda self, connection_id: None)

    assert client.get("/v1/observer").json()["available"] is False
    assert client.post("/v1/observer/suggest", json=CONTEXT).json()["source"] == "local"
    assert built == []


# ─── Lo que mostró la primera corrida real (3/10) ───────────────────────────


def test_a_screen_with_nothing_on_it_is_not_worth_a_model_call(setup):
    """Un chat vacío ("Nueva conversación / Escribí un mensaje") devolvía relleno:
    el modelo chico no obedece el "respondé NADA". Sin nada que mirar, ni se le pregunta."""
    client, local, memory, _store, _built = setup

    body = client.post(
        "/v1/observer/suggest", json={**CONTEXT, "screen": "Nueva conversación\nEscribí un mensaje"}
    ).json()

    assert body["suggestion"] is None
    assert local.seen == [] and memory.queries == []


def test_memories_that_have_nothing_to_do_with_the_screen_are_dropped(setup):
    """misMEM devuelve lo más parecido aunque no se parezca: con recuerdos de otro
    proyecto en el prompt, el modelo los mezclaba en la idea."""
    client, local, memory, _store, _built = setup
    memory.hits = [
        "Engram supports multiple MCP-compatible agents with one-liner setup commands.",
        "El test del lanzador (test_daimon_launcher) mata el llama-server real si se rompe la guarda.",
    ]

    body = client.post("/v1/observer/suggest", json=CONTEXT).json()

    prompt = "\n".join(str(m.content) for m in local.seen[0])
    assert "mata el llama-server real" in prompt
    assert "Engram supports" not in prompt
    assert body["memories"] == 1


def _by_words(*texts: str) -> list[dict]:
    return [{"text": t, "via": None} for t in texts]


def test_relevant_keeps_word_hits_only_if_they_share_words_with_the_screen():
    screen = "tests/test_daimon_launcher.py — 2 tests fallando en el lanzador"
    assert observer.relevant(
        _by_words("el lanzador falla si el puerto está ocupado", "receta de pan con masa madre"), screen
    ) == ["el lanzador falla si el puerto está ocupado"]
    # Las palabras cortas no cuentan: "el", "si", "en" están en todo.
    assert observer.relevant(_by_words("si el en la de"), screen) == []


def test_relevant_trusts_what_mismem_found_by_meaning_even_in_another_language():
    # misMEM ya les aplicó su corte de parecido; el 72 % de las memorias está en inglés.
    screen = "Error: las fechas de postgres se corren un día por la zona horaria"
    hits = [
        {"text": "Configured PostgreSQL DATE type parsing to prevent timezone conversion issues", "via": "semantic"}
    ]
    assert observer.relevant(hits, screen) == [hits[0]["text"]]


def test_a_memory_found_by_meaning_reaches_the_prompt(setup):
    client, local, memory, _store, _built = setup
    memory.hits = [{"text": "Launcher tests kill the real llama-server if the guard breaks", "via": "semantic"}]

    body = client.post("/v1/observer/suggest", json=CONTEXT).json()

    prompt = "\n".join(str(m.content) for m in local.seen[0])
    assert "kill the real llama-server" in prompt
    assert body["memories"] == 1


# La captura de la pantallita (modo acompañante): el shell la manda sólo si la
# persona está compartiendo en vivo; acá llega como JPEG en base64.
FRAME = "/9j/4AAQSkZJRgABAQAAAQABAAD" + "A" * 64


def _images(messages: list[ChatMessage]) -> list[str]:
    return [
        part["image_url"]["url"]
        for message in messages
        if isinstance(message.content, list)
        for part in message.content
        if isinstance(part, dict) and part.get("type") == "image_url"
    ]


def test_with_the_companion_frame_the_model_sees_the_screen(setup):
    client, local, _memory, _store, _built = setup

    body = client.post("/v1/observer/suggest", json={**CONTEXT, "image": FRAME}).json()

    assert body["saw_screen"] is True
    assert _images(local.seen[0]) == [f"data:image/jpeg;base64,{FRAME}"]
    # El texto sigue yendo: la imagen se suma, no lo reemplaza.
    assert "test_daimon_launcher.py" in str(local.seen[0][-1].content)


def test_with_a_frame_a_window_without_text_is_still_worth_looking_at(setup):
    client, local, _memory, _store, _built = setup

    body = client.post("/v1/observer/suggest", json={**CONTEXT, "screen": "", "image": FRAME}).json()

    assert body["saw_screen"] is True and len(local.seen) == 1


def test_with_only_a_frame_misMEM_is_not_asked_by_the_section_name_alone(setup):
    client, local, memory, _store, _built = setup
    memory.hits = ["Terminal: el 47/47 en verde después del merge M1-M4"]

    body = client.post(
        "/v1/observer/suggest", json={**CONTEXT, "section": "Terminal", "screen": "", "image": FRAME}
    ).json()

    # Con la sección sola no hay cómo saber si una memoria habla de lo mismo: en vivo coló una ajena.
    assert body["memories"] == 0 and memory.queries == []
    assert "47/47" not in str(local.seen[0][-1].content)


def test_a_local_model_that_cannot_see_gets_only_the_text(setup):
    client, local, _memory, _store, _built = setup
    local.supports_vision = False

    body = client.post("/v1/observer/suggest", json={**CONTEXT, "image": FRAME}).json()

    assert body["saw_screen"] is False
    assert _images(local.seen[0]) == []


def test_a_model_that_rejects_the_image_is_asked_again_with_text_only(setup):
    client, local, _memory, _store, _built = setup
    calls: list[list[ChatMessage]] = []

    def picky(messages, **kwargs):
        calls.append(messages)
        if _images(messages):
            raise RuntimeError("400 this model does not support images")
        return BackendResult(content="Idea sin mirar la captura.", model_id="deepseek-flash")

    local.generate = picky

    body = client.post("/v1/observer/suggest", json={**CONTEXT, "image": FRAME}).json()

    assert body["suggestion"] == "Idea sin mirar la captura." and body["saw_screen"] is False
    assert len(calls) == 2 and _images(calls[1]) == []


def test_without_screen_text_a_rejected_frame_does_not_become_a_text_only_call(setup):
    client, local, _memory, _store, _built = setup
    calls: list[list[ChatMessage]] = []

    def picky(messages, **kwargs):
        calls.append(messages)
        raise RuntimeError("400 this model does not support images")

    local.generate = picky

    response = client.post("/v1/observer/suggest", json={**CONTEXT, "screen": "", "image": FRAME})

    # Sin la imagen no queda nada que mirar: no se insiste con una pantalla vacía.
    assert response.status_code == 502 and len(calls) == 1


# Largos de sobra: lo que los frena es el formato, no el tamaño.
@pytest.mark.parametrize(
    "image",
    ["data:image/jpeg;base64," + FRAME, "/9j/ no es base64 <script>" + "A" * 64, "iVBORw0KGgo" + "A" * 64, "/9j/AAAA"],
)
def test_the_frame_must_be_bare_jpeg_base64(setup, image):
    client, local, _memory, _store, _built = setup

    response = client.post("/v1/observer/suggest", json={**CONTEXT, "image": image})

    assert response.status_code == 422 and local.seen == []


# El globo muestra texto plano: el 5/10 una idea salió con `**daimon**` y los asteriscos se veían.
def test_the_idea_reaches_the_bubble_without_markdown_marks():
    assert observer.clean_idea("Podrías activar el módulo de **daimon** y revisar `git status`.") == (
        "Podrías activar el módulo de daimon y revisar git status."
    )
    assert observer.clean_idea("- Corré los tests.\n") == "Corré los tests."
    # Un asterisco suelto o una multiplicación no son formato.
    assert observer.clean_idea("Probá 2 * 3 y el glob *.py") == "Probá 2 * 3 y el glob *.py"
