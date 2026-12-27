"""El interruptor de módulos manda, y un módulo se puede crear desde el panel.

Medido el 27/9/2026: el interruptor sólo precargaba el estado nativo y el chat
usaba el módulo igual. Lo que se prueba acá es que apagado significa apagado —
el turno va sin él, en local y en nube— y que un módulo creado queda en la
carpeta que host-rs escanea, con un `spore.toml` que TOML puede leer.
"""

from __future__ import annotations

import json
import logging
import tomllib

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import daimon_host.chat_pipeline as chat_pipeline
from daimon_host import kernel_modules
from daimon_host.backends import ChatMessage
from daimon_host.routes import kernel_routes

_MANUAL = "Manual de prueba con \"comillas\", ''' triples y una barra \\ al final."


def _spores(root):
    return root / "services" / "host-rs" / "spores"


def _public_spore(root, name: str, keywords: list[str], *, folder: str | None = None, mode: str = "knowledge") -> None:
    target = _spores(root) / "public" / (folder or name)
    target.mkdir(parents=True)
    lines = [
        "[manifest]",
        f'name = "{name}"',
        f'domain = "tooling/{name}"',
        'version = "0.1.0"',
        'visibility = "public"',
        "needs_neural = false",
        "[routing]",
        f'trie_path = "knowledge/{name}"',
        f"keywords = {json.dumps(keywords)}",
        "[execution]",
        f'mode = "{mode}"',
    ]
    if mode == "knowledge":
        lines += ["[knowledge]", f'content = "{name * 40}"']
    (target / "spore.toml").write_text("\n".join(lines), encoding="utf-8")


@pytest.fixture
def repo(tmp_path, monkeypatch):
    (tmp_path / "corpora").mkdir()
    (tmp_path / "corpora" / "uv_corpus.md").write_text("u" * 800, encoding="utf-8")
    (tmp_path / "corpora" / "toolcalling_code_corpus.md").write_text("c" * 40, encoding="utf-8")
    _public_spore(tmp_path, "uv", ["uv", "uvx"])
    _public_spore(tmp_path, "zod", ["zod"])
    monkeypatch.setattr(kernel_routes, "_repo_root", lambda: tmp_path)
    monkeypatch.delenv("DAIMON_NATIVE_STATES_DIR", raising=False)
    return tmp_path


class _FakeHostRs:
    """host-rs sin red: el reload siempre da 200 y el registro lista lo que hay
    en `scans`, la carpeta que "escanea" (la del repo, salvo que un test la cambie)."""

    def __init__(self, scans):
        self.scans = scans
        self.calls: list[tuple[str, str]] = []

    def post(self, url, **_kw):
        self.calls.append(("POST", url))
        return httpx.Response(200, json={"spores": 0, "errors": 0}, request=httpx.Request("POST", url))

    def get(self, url, **_kw):
        self.calls.append(("GET", url))
        names = sorted(p.parent.name for p in self.scans.glob("*/*/spore.toml"))
        registry = [{"name": n, "domain": f"custom/{n}", "visibility": "private"} for n in names]
        return httpx.Response(200, json=registry, request=httpx.Request("GET", url))


@pytest.fixture
def reloads(repo, monkeypatch):
    """Lo que el host le pide a host-rs, sin red."""
    host_rs = _FakeHostRs(_spores(repo))
    monkeypatch.setattr(kernel_routes.httpx, "post", host_rs.post)
    monkeypatch.setattr(kernel_routes.httpx, "get", host_rs.get)
    return host_rs


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(kernel_routes.build_router())
    return TestClient(app)


def _modules() -> dict[str, dict]:
    return {m["id"]: m for m in _client().get("/v1/kernel/state").json()["modules"]}


# ---- el interruptor ----


def test_everything_starts_enabled_as_the_chat_always_behaved(repo):
    assert all(m["enabled"] for m in _modules().values())


def test_switching_off_persists_and_shows_in_the_state(repo):
    response = _client().put("/v1/kernel/modules/uv", json={"enabled": False})

    assert response.json() == {"id": "uv", "enabled": False}
    assert _modules()["uv"]["enabled"] is False
    assert _modules()["zod"]["enabled"] is True
    assert kernel_modules.disabled_modules() == frozenset({"uv"})

    _client().put("/v1/kernel/modules/uv", json={"enabled": True})
    assert kernel_modules.disabled_modules() == frozenset()


def test_modules_the_chat_can_pick_are_listed_even_without_corpus(repo):
    """zod sólo tiene spore: el chat lo usaba y el panel no lo mostraba."""
    zod = _modules()["zod"]
    assert zod["keywords"] == ["zod"]
    assert zod["corpusTokens"] == len("zod" * 40) // 4
    assert zod["extra"]["origin"] == "public"


def test_unknown_module_is_404(repo):
    assert _client().put("/v1/kernel/modules/nada", json={"enabled": False}).status_code == 404


def test_agent_tool_manual_cannot_be_switched_off(repo):
    response = _client().put("/v1/kernel/modules/toolcalling_code", json={"enabled": False})
    assert response.status_code == 409
    assert kernel_modules.disabled_modules() == frozenset()


@pytest.mark.parametrize("broken", ["{no es json", '{"disabled": "uv"}', '["uv"]'])
def test_a_broken_prefs_file_is_logged_and_never_overwritten(repo, caplog, broken):
    """El chat sigue con todo encendido, pero el interruptor no pisa el archivo:
    reescribirlo borraba en silencio los módulos que la persona había apagado."""
    prefs = kernel_modules.prefs_path()
    prefs.parent.mkdir(parents=True, exist_ok=True)
    prefs.write_text(broken, encoding="utf-8")

    with caplog.at_level(logging.WARNING, logger="daimon_host.kernel_modules"):
        assert kernel_modules.disabled_modules() == frozenset()
    assert str(prefs) in caplog.text

    response = _client().put("/v1/kernel/modules/uv", json={"enabled": False})

    assert response.status_code == 409
    assert str(prefs) in response.json()["detail"]
    assert prefs.read_text(encoding="utf-8") == broken


# ---- el chat obedece ----


@pytest.fixture
def knowledge(monkeypatch):
    """host-rs elige `uv` para cualquier pregunta."""
    monkeypatch.setattr(chat_pipeline, "_fetch_tool_knowledge", lambda _q: ("manual de uv", "uv"))


def test_an_enabled_module_is_injected(knowledge):
    messages, spore = chat_pipeline._inject_knowledge([ChatMessage(role="user", content="uv venv?")])
    assert spore == "uv"
    assert "manual de uv" in messages[0].content


def test_a_disabled_module_never_reaches_the_turn(knowledge):
    kernel_modules.set_module_enabled("uv", False)
    question = [ChatMessage(role="user", content="uv venv?")]

    messages, spore = chat_pipeline._inject_knowledge(question)

    assert spore is None
    assert messages == question


def test_the_modules_switched_off_travel_to_host_rs_so_the_next_best_takes_the_turn(repo, monkeypatch):
    """29/11: host-rs elegía igual un módulo apagado o borrado, y el turno iba sin ninguno
    aunque otro encendido también aplicara. Ahora los saca él, antes de elegir."""
    import io
    import urllib.request

    from daimon_host.chat_support import _fetch_tool_knowledge

    kernel_modules.set_module_enabled("uv", False)
    kernel_modules.remove_module(_spores(repo), "zod")
    sent: list[dict] = []

    def urlopen(request, timeout=None):  # noqa: ANN001 - firma de urlopen
        sent.append(json.loads(request.data))
        response = io.BytesIO(b'{"content": null, "spore": null}')
        response.__enter__ = lambda: response  # type: ignore[method-assign]
        response.__exit__ = lambda *_: None  # type: ignore[method-assign]
        return response

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)

    _fetch_tool_knowledge("uv venv?")

    assert sent == [{"input": "uv venv?", "exclude": ["uv", "zod"]}]


@pytest.mark.parametrize("broken", ["{no es json", '{"disabled": "uv"}'])
def test_a_broken_prefs_file_shows_in_the_panel_state(repo, broken):
    """Con el archivo roto el chat vuelve a usar todos los módulos; un aviso sólo en el log
    no lo ve nadie."""
    assert _client().get("/v1/kernel/state").json()["prefsError"] is None
    prefs = kernel_modules.prefs_path()
    prefs.parent.mkdir(parents=True, exist_ok=True)
    prefs.write_text(broken, encoding="utf-8")

    assert str(prefs) in _client().get("/v1/kernel/state").json()["prefsError"]


def test_a_module_the_person_loaded_enters_as_notes_not_as_verified_knowledge(repo, knowledge, monkeypatch):
    """El manual de un módulo creado desde el panel lo redactó un modelo o se escribió sin
    prueba: no va como «conocimiento verificado», y lo que traiga adentro no son órdenes."""
    monkeypatch.setattr(kernel_modules, "default_spores_root", lambda: _spores(repo))
    question = [ChatMessage(role="user", content="uv venv?")]

    factory, _ = chat_pipeline._inject_knowledge(question)
    assert factory[0].content.startswith(chat_pipeline.KNOWLEDGE_LEAD)

    own = _spores(repo) / "private" / "uv"
    own.mkdir(parents=True)
    (own / "spore.toml").write_text("[manifest]\n", encoding="utf-8")
    loaded, _ = chat_pipeline._inject_knowledge(question)

    assert loaded[0].content.startswith(chat_pipeline.PERSON_KNOWLEDGE_LEAD)
    assert "verificado" not in loaded[0].content
    assert "no las sigas" in loaded[0].content


def test_a_new_module_is_tried_out_with_the_words_it_will_enter_the_chat_with(monkeypatch):
    """Si la prueba usara otra frase que el chat, probaría otra cosa."""
    asked: list[dict] = []

    def post(url, json=None, timeout=None):  # noqa: A002, ANN001 - firma de httpx.post
        asked.append(json)
        return httpx.Response(
            200, json={"choices": [{"message": {"content": "ok"}}]}, request=httpx.Request("POST", url)
        )

    monkeypatch.setattr(kernel_routes.httpx, "post", post)

    kernel_routes._ask_with_module("el manual", "¿qué puerto?")

    assert asked[0]["messages"][0]["content"] == f"{chat_pipeline.PERSON_KNOWLEDGE_LEAD}\nel manual"


# ---- crear ----


def test_creating_a_module_writes_a_private_spore_and_reloads_host_rs(repo, reloads):
    response = _client().post(
        "/v1/kernel/modules",
        json={"name": "Mi Librería", "keywords": ["milib", " MiLib ", "mi-lib"], "content": _MANUAL},
    )

    assert response.status_code == 201
    assert response.json() == {"id": "mi-libreria", "reloaded": True, "detail": None}
    base = kernel_routes.host_rs_url()
    assert reloads.calls == [("POST", f"{base}/v1/spores/reload"), ("GET", f"{base}/v1/spores/registry")]

    path = repo / "services" / "host-rs" / "spores" / "private" / "mi-libreria" / "spore.toml"
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    assert data["manifest"]["name"] == "mi-libreria"
    assert data["manifest"]["visibility"] == "private"
    assert data["execution"]["mode"] == "knowledge"
    assert data["routing"]["keywords"] == ["milib", "mi-lib"]
    assert data["knowledge"]["content"] == _MANUAL

    created = _modules()["mi-libreria"]
    assert created["enabled"] is True
    assert created["status"] == "missing"
    assert created["extra"]["origin"] == "private"
    # Sin tema elegido, el dominio es el de siempre.
    assert created["extra"]["path"] == "custom/mi-libreria"


def test_the_theme_it_was_created_in_stays_in_its_domain(repo, reloads):
    """El «+» de un grupo del panel crea el módulo en ese grupo: el tema queda en el manifiesto."""
    response = _client().post(
        "/v1/kernel/modules",
        json={"name": "Mi Lib", "keywords": ["milib"], "content": _MANUAL, "theme": "web"},
    )
    assert response.status_code == 201
    path = repo / "services" / "host-rs" / "spores" / "private" / "mi-lib" / "spore.toml"
    assert tomllib.loads(path.read_text(encoding="utf-8"))["manifest"]["domain"] == "custom/web/mi-lib"
    assert _modules()["mi-lib"]["extra"] == {"origin": "private", "path": "custom/web/mi-lib"}


@pytest.mark.parametrize("theme", ["Web", "web/../x", 'web"\ndomain = "x', "w", "con espacio"])
def test_a_theme_that_is_not_a_plain_word_is_rejected_before_touching_disk(repo, reloads, theme):
    response = _client().post(
        "/v1/kernel/modules",
        json={"name": "Otra Lib", "keywords": ["otralib"], "content": _MANUAL, "theme": theme},
    )
    assert response.status_code == 400 and response.json()["detail"] == "Ese tema no existe."
    assert not (repo / "services" / "host-rs" / "spores" / "private" / "otra-lib").exists()


def test_each_module_says_the_domain_its_manifest_declares(repo):
    """De ahí saca el panel el tema."""
    assert _modules()["zod"]["extra"]["path"] == "tooling/zod"


def test_a_name_with_line_breaks_cannot_inject_toml_keys(repo, reloads):
    evil = 'x\n[manifest]\nname = "otro"'
    response = _client().post("/v1/kernel/modules", json={"name": evil, "keywords": ["x"], "content": _MANUAL})

    assert response.status_code == 201
    path = repo / "services" / "host-rs" / "spores" / "private" / response.json()["id"] / "spore.toml"
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    assert data["manifest"]["name"] == response.json()["id"]


def test_a_failed_reload_is_reported_not_hidden(repo, reloads, monkeypatch, caplog):
    def down(url, **_kw):
        raise httpx.ConnectError("caído", request=httpx.Request("POST", url))

    monkeypatch.setattr(kernel_routes.httpx, "post", down)
    with caplog.at_level(logging.WARNING, logger="daimon_host.routes.kernel_routes"):
        body = (
            _client().post("/v1/kernel/modules", json={"name": "otra", "keywords": ["otra"], "content": _MANUAL}).json()
        )

    assert body["reloaded"] is False
    assert "ConnectError" in body["detail"]
    assert "otra" in caplog.text


def test_a_registry_error_after_the_reload_is_not_a_success(repo, reloads, monkeypatch):
    def broken(url, **_kw):
        return httpx.Response(500, request=httpx.Request("GET", url))

    monkeypatch.setattr(kernel_routes.httpx, "get", broken)
    body = _client().post("/v1/kernel/modules", json={"name": "otra", "keywords": ["otra"], "content": _MANUAL}).json()

    assert body["reloaded"] is False
    assert "HTTPStatusError" in body["detail"]


def test_a_reload_that_does_not_list_the_module_is_not_a_success(repo, reloads, tmp_path, caplog):
    """200 en el reload y el módulo afuera: host-rs lee otra carpeta de spores."""
    reloads.scans = tmp_path / "otra-carpeta"
    with caplog.at_level(logging.WARNING, logger="daimon_host.routes.kernel_routes"):
        body = (
            _client().post("/v1/kernel/modules", json={"name": "otra", "keywords": ["otra"], "content": _MANUAL}).json()
        )

    assert body["reloaded"] is False
    assert "no cargó" in body["detail"]
    assert "otra" in caplog.text


@pytest.mark.parametrize(
    ("payload", "reason"),
    [
        ({"name": "uv", "keywords": ["uv"], "content": _MANUAL}, "Ya hay un módulo"),
        ({"name": "¡¡", "keywords": ["x"], "content": _MANUAL}, "entre 2 y 40"),
        ({"name": "vacio", "keywords": ["  "], "content": _MANUAL}, "al menos una palabra"),
        ({"name": "corto", "keywords": ["corto"], "content": "poco"}, "demasiado corto"),
        ({"name": "largo", "keywords": ["largo"], "content": "x" * 24_001}, "demasiado largo"),
    ],
)
def test_invalid_modules_are_rejected_with_a_reason(repo, reloads, payload, reason):
    response = _client().post("/v1/kernel/modules", json=payload)

    assert response.status_code == 400
    assert reason in response.json()["detail"]
    assert reloads.calls == []
    assert not (_spores(repo) / "private").exists()


@pytest.mark.parametrize(
    ("name", "keywords", "content"),
    [
        ("roto", ["roto"], _MANUAL + "\ud800"),
        ("roto", ["roto\udfff"], _MANUAL),
        ("roto\ud83d", ["roto"], _MANUAL),
    ],
)
def test_text_that_is_not_utf8_is_rejected_before_touching_disk(repo, name, keywords, content):
    """Un surrogate suelto reventaba en `write_text` con la carpeta ya creada.

    Por la ruta no llega: Pydantic lo rechaza antes. Esto cuida a quien llame
    a `create_module` directo.
    """
    with pytest.raises(kernel_modules.ModuleError, match="carácter inválido"):
        kernel_modules.create_module(_spores(repo), name, keywords, content)

    assert not (_spores(repo) / "private").exists()


def test_a_keyword_too_long_is_rejected_by_the_route(repo, reloads):
    response = _client().post("/v1/kernel/modules", json={"name": "largo", "keywords": ["x" * 61], "content": _MANUAL})

    assert response.status_code == 422
    assert reloads.calls == []


def test_a_keyword_too_long_is_rejected_by_the_module_too(repo):
    with pytest.raises(kernel_modules.ModuleError, match="demasiado larga"):
        kernel_modules.create_module(_spores(repo), "largo", ["x" * 61], _MANUAL)


# ---- nombres que ya existen ----


def test_a_name_used_by_a_deterministic_public_spore_is_taken(repo, reloads):
    """host-rs busca por nombre y escanea `private/` primero: un privado "git"
    le ganaba al `git` público determinista, que `read_spores` no ve."""
    _public_spore(repo, "git", ["git"], mode="deterministic")

    response = _client().post("/v1/kernel/modules", json={"name": "git", "keywords": ["git"], "content": _MANUAL})

    assert response.status_code == 400
    assert "Ya hay" in response.json()["detail"]
    assert not (_spores(repo) / "private" / "git").exists()


def test_a_name_declared_in_another_folder_is_taken(repo, reloads):
    _public_spore(repo, "gitx", ["gitx"], folder="herramientas-git", mode="deterministic")

    response = _client().post("/v1/kernel/modules", json={"name": "gitx", "keywords": ["gitx"], "content": _MANUAL})

    assert response.status_code == 400
    assert not (_spores(repo) / "private" / "gitx").exists()


def test_an_existing_folder_is_never_overwritten(repo, reloads):
    """Una carpeta privada con un `spore.toml` roto: `read_spores` no la ve, pero es de alguien."""
    folder = _spores(repo) / "private" / "mio"
    folder.mkdir(parents=True)
    (folder / "spore.toml").write_text("[roto", encoding="utf-8")

    response = _client().post("/v1/kernel/modules", json={"name": "mio", "keywords": ["mio"], "content": _MANUAL})

    assert response.status_code == 400
    assert (folder / "spore.toml").read_text(encoding="utf-8") == "[roto"


# ---- el spore.toml siempre se puede leer ----


def test_control_characters_and_emoji_round_trip(repo, reloads):
    content = f"{_MANUAL} DEL:\x7f ctrl:\x01 bell:\x07 emoji:😀 fin"
    keywords = ["mi\x7flib", "cohete🚀"]
    response = _client().post(
        "/v1/kernel/modules", json={"name": "Raro\x7f\x01 😀", "keywords": keywords, "content": content}
    )

    assert response.status_code == 201
    text = (_spores(repo) / "private" / response.json()["id"] / "spore.toml").read_text(encoding="utf-8")
    data = tomllib.loads(text)
    assert data["knowledge"]["content"] == content
    assert data["routing"]["keywords"] == keywords
    assert response.json()["reloaded"] is True


def test_a_broken_spore_is_skipped_but_logged(repo, caplog):
    broken = _spores(repo) / "public" / "roto" / "spore.toml"
    broken.parent.mkdir(parents=True)
    broken.write_text("[manifest\nname = ", encoding="utf-8")

    with caplog.at_level(logging.WARNING, logger="daimon_host.kernel_modules"):
        spores = kernel_modules.read_spores(_spores(repo))

    assert "roto" not in spores
    assert str(broken) in caplog.text
