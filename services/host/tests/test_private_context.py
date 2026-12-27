"""Lo que la persona marcó con candado sólo llega a un modelo que corre en la máquina."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from daimon_host import chat_pipeline as cp
from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.server import create_app

PRIVATE = "Lo que sé de la persona con la que trabajo:\n- Quiere ayuda con: criar alpacas"


class _Recorder:
    """Un modelo de mentira: anota todo lo que recibe."""

    def __init__(self, name: str, model_id: str) -> None:
        self.name = name
        self.model_id = model_id
        self.seen: list[list[ChatMessage]] = []

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.seen.append(messages)
        return BackendResult(content=f"contestó {self.name}", model_id=self.model_id, confidence=0.9)

    def saw(self, needle: str) -> bool:
        return any(needle in str(message.content) for messages in self.seen for message in messages)


def _state():
    return SimpleNamespace(auto_router=None, tools=SimpleNamespace(match=lambda _q: None, detect=lambda _q: None))


def _quiet(monkeypatch) -> None:
    monkeypatch.setattr(cp, "_fetch_tool_knowledge", lambda _q: (None, None))
    monkeypatch.setattr(cp._MISMEM, "recall_hits", lambda _q, **_kw: [])
    # Estos tests miden la ficha privada; el kernel al frente tiene los suyos (test_kernel_resident.py).
    monkeypatch.setenv("DAIMON_KERNEL_RESIDENT", "0")


def _turn() -> list[ChatMessage]:
    return [
        ChatMessage(role="system", content="Me llamo Hesper."),
        ChatMessage(role="user", content="¿con qué te pedí ayuda?"),
    ]


def test_a_local_turn_carries_what_is_locked_in_the_single_system_message(monkeypatch):
    _quiet(monkeypatch)

    ctx = cp.build_prompt_context(_state(), _turn(), stays_local=True, private_context=PRIVATE)

    systems = [m for m in ctx.messages if m.role == "system"]
    assert len(systems) == 1, "llama-server sólo honra el primer system"
    assert systems[0].content.startswith("Me llamo Hesper."), "la identidad sigue primero"
    assert "criar alpacas" in systems[0].content
    assert ctx.private_context_used is True


def test_a_turn_that_can_leave_the_machine_never_carries_it(monkeypatch):
    _quiet(monkeypatch)

    ctx = cp.build_prompt_context(_state(), _turn(), stays_local=False, private_context=PRIVATE)

    assert all("alpacas" not in str(m.content) for m in ctx.messages)
    assert ctx.private_context_used is False


@pytest.mark.parametrize("blank", [None, "", "   \n "])
def test_nothing_locked_means_nothing_added(monkeypatch, blank):
    _quiet(monkeypatch)
    original = _turn()

    ctx = cp.build_prompt_context(_state(), original, stays_local=True, private_context=blank)

    assert [m.content for m in ctx.messages] == [m.content for m in original]
    assert ctx.private_context_used is False


@pytest.fixture()
def host(isolated_user_config, tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    local, cloud = _Recorder("el local", "qwen3-vl"), _Recorder("la nube", "deepseek-flash")
    return TestClient(create_app(local_backend=local, cloud_backend=cloud)), local, cloud


def _ask(client, routing_mode: str | None, **extra) -> dict:
    body = {"model": "x", "messages": [{"role": "user", "content": "¿con qué te pedí ayuda?"}], **extra}
    if routing_mode:
        body["routing_mode"] = routing_mode
    response = client.post("/v1/chat/completions", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def test_end_to_end_a_local_turn_gives_it_to_the_local_model_only(host):
    client, local, cloud = host

    _ask(client, "local", private_context=PRIVATE)

    assert local.saw("criar alpacas")
    assert cloud.seen == []


def test_end_to_end_a_cloud_turn_never_sends_it_anywhere(host):
    client, local, cloud = host

    _ask(client, "cloud", private_context=PRIVATE)

    assert cloud.seen, "el turno fue a la nube"
    assert not cloud.saw("alpacas")
    assert not local.saw("alpacas"), "tampoco al local de respaldo: el mismo prompt puede escalar"


# Review Focus 5: en «preguntar» contesta el local, pero el mismo prompt puede escalar.
def test_end_to_end_an_ask_turn_counts_as_one_that_can_leave(host):
    client, local, cloud = host
    client.put("/v1/policy", json={"mode": "ask"})

    _ask(client, None, private_context=PRIVATE)

    assert not local.saw("alpacas")
    assert not cloud.saw("alpacas")


# Review Focus 6.
def test_an_old_client_that_sends_nothing_still_gets_its_answer(host):
    client, _local, _cloud = host
    assert _ask(client, "local")["choices"][0]["message"]["content"]


def test_an_oversized_private_context_is_rejected_not_injected(host):
    client, local, _cloud = host

    response = client.post(
        "/v1/chat/completions",
        json={
            "model": "x",
            "routing_mode": "local",
            "messages": [{"role": "user", "content": "hola"}],
            "private_context": "a" * 2001,
        },
    )

    assert response.status_code == 422
    assert local.seen == []


class _Echo(_Recorder):
    """Un modelo que repite lo que le llegó en el system y en la pregunta: así se ve por dónde se escapa.

    La memoria viaja delante de la pregunta, no en el system (test_prompt_prefix_stable.py).
    """

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.seen.append(messages)
        system = " ".join(str(m.content) for m in messages if m.role == "system")
        question = next((str(m.content) for m in reversed(messages) if m.role == "user"), "")
        return BackendResult(content=f"Según lo que sé: {system} {question}", model_id=self.model_id, confidence=0.9)


@pytest.fixture()
def echo_host(isolated_user_config, tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    saved: list[tuple[str, str]] = []
    monkeypatch.setattr(cp._MISMEM, "recall_hits", lambda _q, **_kw: [])
    monkeypatch.setattr(cp._MISMEM, "remember_async", lambda title, content, **_kw: saved.append((title, content)))
    monkeypatch.setattr(cp, "should_remember", lambda _user, _reply: True)
    local, cloud = _Echo("el local", "qwen3-vl"), _Recorder("la nube", "deepseek-flash")
    return TestClient(create_app(local_backend=local, cloud_backend=cloud)), local, cloud, saved


def _post(client, routing_mode: str, messages: list[dict], **extra) -> dict:
    response = client.post(
        "/v1/chat/completions", json={"model": "x", "routing_mode": routing_mode, "messages": messages, **extra}
    )
    assert response.status_code == 200, response.text
    return response.json()


QUESTION = {"role": "user", "content": "¿con qué te pedí ayuda?"}


# Review Focus 2.
def test_a_reply_built_on_locked_facts_is_not_saved_to_memory(echo_host):
    client, _local, _cloud, saved = echo_host

    body = _post(client, "local", [QUESTION], private_context=PRIVATE)

    assert "alpacas" in body["choices"][0]["message"]["content"], "el modelo de mentira repite el dato"
    assert body["daimon"]["used_private"] is True
    assert saved == []


# Review Focus 4.
def test_a_local_turn_with_nothing_private_is_still_saved(echo_host):
    client, _local, _cloud, saved = echo_host

    body = _post(client, "local", [QUESTION])

    assert body["daimon"]["used_private"] is False
    assert len(saved) == 1


def test_what_is_saved_is_the_question_as_written_not_the_assembled_one(echo_host, monkeypatch):
    """El conocimiento viaja delante de la pregunta (test_prompt_prefix_stable.py): no se guarda."""
    client, local, _cloud, saved = echo_host
    monkeypatch.setattr(cp, "_fetch_tool_knowledge", lambda _q: ("MANUAL-DE-UV", "uv"))

    _post(client, "local", [QUESTION])

    assert local.saw("MANUAL-DE-UV"), "el modelo sí recibió el conocimiento"
    title, content = saved[0]
    assert title == QUESTION["content"]
    assert content.split("\nDaimon:")[0] == f"Usuario: {QUESTION['content']}"


# Review Focus 1.
def test_a_private_reply_in_the_history_never_reaches_the_cloud(echo_host):
    client, _local, cloud, _saved = echo_host
    private_reply = _post(client, "local", [QUESTION], private_context=PRIVATE)["choices"][0]["message"]["content"]
    assert "alpacas" in private_reply

    history = [
        QUESTION,
        {"role": "assistant", "content": private_reply, "private": True},
        {"role": "user", "content": "¿y cuánto sale el envío?"},
    ]
    _post(client, "cloud", history)

    assert cloud.seen, "el turno fue a la nube"
    assert not cloud.saw("alpacas")
    assert cloud.saw("no sale de esta máquina"), "en su lugar va la marca"
    assert cloud.saw("¿y cuánto sale el envío?"), "lo demás viaja"


def test_a_private_reply_in_the_history_stays_whole_for_a_local_turn(echo_host):
    client, local, _cloud, saved = echo_host
    history = [
        QUESTION,
        {"role": "assistant", "content": "Me pediste ayuda para criar alpacas.", "private": True},
        {"role": "user", "content": "¿y por dónde empiezo?"},
    ]

    body = _post(client, "local", history)

    assert local.saw("criar alpacas")
    # Lo que se contesta leyendo una respuesta privada también es privado.
    assert body["daimon"]["used_private"] is True
    assert saved == []


def test_a_cloud_turn_with_a_private_reply_in_the_history_is_not_private_itself(echo_host):
    """La nube recibió una marca, no el dato: lo que conteste no es privado."""
    client, _local, _cloud, saved = echo_host
    history = [
        QUESTION,
        {"role": "assistant", "content": "Me pediste ayuda para criar alpacas.", "private": True},
        {"role": "user", "content": "¿y cuánto sale el envío?"},
    ]

    body = _post(client, "cloud", history)

    assert body["daimon"]["used_private"] is False
    assert len(saved) == 1
    assert "alpacas" not in saved[0][1]


def test_only_a_reply_can_be_marked_private(echo_host):
    """La marca significa «respuesta»: una pregunta marcada no se pierde por el camino."""
    client, _local, cloud, _saved = echo_host
    history = [{"role": "user", "content": "¿cuánto sale el envío a Tandil?", "private": True}]

    body = _post(client, "cloud", history)

    assert cloud.saw("¿cuánto sale el envío a Tandil?")
    assert body["daimon"]["used_private"] is False


def test_an_ask_turn_does_not_carry_a_private_reply_either(echo_host):
    client, local, cloud, _saved = echo_host
    assert client.put("/v1/policy", json={"mode": "ask"}).status_code == 200
    history = [
        QUESTION,
        {"role": "assistant", "content": "Me pediste ayuda para criar alpacas.", "private": True},
        {"role": "user", "content": "¿y por dónde empiezo?"},
    ]

    response = client.post("/v1/chat/completions", json={"model": "x", "messages": history})

    assert response.status_code == 200, response.text
    assert not local.saw("alpacas")
    assert not cloud.saw("alpacas")
    assert local.saw("no sale de esta máquina"), "el local recibió la marca, no la respuesta"


# Review Focus 5: un historial de antes de este cambio no trae `private`.
def test_an_unmarked_reply_travels_as_always(echo_host):
    client, _local, cloud, _saved = echo_host
    history = [
        QUESTION,
        {"role": "assistant", "content": "Con el envío de las cajas."},
        {"role": "user", "content": "¿y cuánto sale?"},
    ]

    _post(client, "cloud", history)

    assert cloud.saw("Con el envío de las cajas.")


# Review Focus 3.
def test_a_reply_built_on_a_personal_memory_is_private_too(echo_host, monkeypatch):
    client, _local, _cloud, saved = echo_host
    monkeypatch.setattr(
        cp._MISMEM,
        "recall_hits",
        lambda _q, **kw: [{"text": "cría alpacas en Tandil", "scope": "personal/diario"}] if kw.get("private") else [],
    )

    body = _post(client, "local", [QUESTION])

    assert "alpacas" in body["choices"][0]["message"]["content"]
    assert body["daimon"]["used_private"] is True
    assert saved == []


def test_a_memory_from_a_shared_scope_does_not_make_the_reply_private(echo_host, monkeypatch):
    client, _local, _cloud, saved = echo_host
    monkeypatch.setattr(cp._MISMEM, "recall_hits", lambda _q, **_kw: [{"text": "usa pnpm", "scope": "daimon"}])

    body = _post(client, "local", [QUESTION])

    assert body["daimon"]["used_private"] is False
    assert len(saved) == 1


def _frames(text: str) -> list[dict]:
    return [json.loads(line[6:]) for line in text.splitlines() if line.startswith("data: ") and line != "data: [DONE]"]


def test_a_streamed_private_reply_says_so_in_its_last_chunk_and_is_not_saved(echo_host):
    """El shell pide el chat en stream: ahí es donde tiene que llegar el aviso."""
    client, _local, _cloud, saved = echo_host

    response = client.post(
        "/v1/chat/completions",
        json={
            "model": "x",
            "routing_mode": "local",
            "stream": True,
            "messages": [QUESTION],
            "private_context": PRIVATE,
        },
    )

    assert response.status_code == 200, response.text
    # Este modelo de mentira no streamea: la extensión completa va en el primer frame
    # de contenido, no en el cierre. El shell toma la que trae `source` (readChatStream).
    full = [
        frame["daimon"]
        for frame in _frames(response.text)
        if frame.get("daimon", {}).get("source") not in (None, "pending")
    ]
    assert len(full) == 1
    assert full[0]["used_private"] is True
    assert saved == []


def _streamed_phases(client, **extra) -> dict[str, dict]:
    response = client.post(
        "/v1/chat/completions",
        json={"model": "x", "routing_mode": "local", "stream": True, "messages": [QUESTION], **extra},
    )
    assert response.status_code == 200, response.text
    return {
        frame["daimon"]["phase"]: frame["daimon"]
        for frame in _frames(response.text)
        if frame.get("daimon", {}).get("phase")
    }


def test_a_private_turn_says_so_before_the_first_word(echo_host):
    """La voz decide con qué motor hablar antes de la primera frase: el aviso no puede esperar al cierre."""
    client, _local, _cloud, _saved = echo_host

    phases = _streamed_phases(client, private_context=PRIVATE)

    assert phases["local_thinking"]["used_private"] is True


def test_a_turn_with_nothing_private_says_so_before_the_first_word_too(echo_host):
    client, _local, _cloud, _saved = echo_host

    phases = _streamed_phases(client)

    assert phases["local_thinking"]["used_private"] is False
