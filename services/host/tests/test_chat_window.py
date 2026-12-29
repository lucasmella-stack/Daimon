"""Una charla que ya no entra en el modelo de la PC sigue contestando.

El historial viaja entero. Al pasarse de la ventana, llama-server rechaza el pedido, y desde ahí Daimon contestaba
«No lo sé con certeza» a todo: a los cien mensajes, o al pegar un texto largo.
"""

from __future__ import annotations

import json
import random
from collections import OrderedDict
from functools import partial

import httpx
import pytest
from fastapi.testclient import TestClient

from daimon_host import chat_window, reading_speed
from daimon_host.backends import ChatMessage
from daimon_host.backends.cloud import CloudBackendError, OpenAICompatBackend
from daimon_host.chat_window import TOO_LONG, ChatWindow, Overflow, overflow
from daimon_host.server import create_app

#: La más chica que pone la app. Con el kernel (unos 4.200 tokens con la consigna) queda menos de la mitad.
WINDOW = 8192
SHORT = "Sos Daimon."
WITH_KERNEL = "Sos Daimon. " + "k" * 4200 * 4


@pytest.fixture(autouse=True)
def _just_started(monkeypatch):
    """Cada prueba empieza como recién prendido: sin charlas anotadas."""
    monkeypatch.setattr(chat_window, "_outgrown", OrderedDict())


def _reads_at(tps: float) -> None:
    reading_speed.speeds_file().unlink(missing_ok=True)
    reading_speed.note("gemma", {"prompt_per_second": tps, "prompt_n": 3000})


class _Engine:
    """Un llama-server con ventana: cuenta de verdad y, si no entra, contesta el 400 que contesta él."""

    def __init__(self, letters_per_token: float = 4, rejection: dict | None = None) -> None:
        self.letters_per_token = letters_per_token
        self.rejection = rejection
        self.asked: list[list[dict]] = []

    def tokens(self, messages: list[dict]) -> int:
        """Lo que escribió el modelo rinde más letras por token que lo que escribe la persona, como en la vida."""
        share = {"user": 0.8, "assistant": 1.2}
        return sum(5 + int(len(m["content"]) / self.letters_per_token / share.get(m["role"], 1)) for m in messages)

    @staticmethod
    def _no(error: dict) -> httpx.Response:
        # Por la red el cuerpo llega después de los encabezados: quien no lo lee, no sabe el motivo.
        return httpx.Response(400, content=iter([json.dumps({"error": error}).encode()]))

    def __call__(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        self.asked.append(body["messages"])
        count = self.tokens(body["messages"])
        if self.rejection:
            return self._no(self.rejection)
        if count >= WINDOW:
            detail = f"request ({count} tokens) exceeds the available context size ({WINDOW} tokens), try increasing it"
            kind = "exceed_context_size_error"
            return self._no({"code": 400, "message": detail, "type": kind, "n_prompt_tokens": count, "n_ctx": WINDOW})
        if not body.get("stream"):
            return httpx.Response(200, json={"choices": [{"message": {"content": "Rojo."}, "finish_reason": "stop"}]})
        piece = {"choices": [{"index": 0, "delta": {"content": "Rojo."}, "finish_reason": None}]}
        return httpx.Response(200, content=f"data: {json.dumps(piece)}\n\ndata: [DONE]\n\n".encode())


@pytest.fixture
def ask(monkeypatch):
    """Un mensaje de la Charla con el modelo de la PC: lo que se leyó en pantalla y por qué terminó."""
    monkeypatch.setenv("DAIMON_KERNEL_RESIDENT", "0")

    def _ask(engine: _Engine, messages: list[dict], *, stream: bool) -> tuple[str, str]:
        monkeypatch.setattr(httpx, "Client", partial(httpx.Client, transport=httpx.MockTransport(engine)))
        client = TestClient(create_app(local_backend=OpenAICompatBackend("http://x/v1", "gemma"), cloud_backend=None))
        body = {"messages": messages, "stream": stream, "routing_mode": "local"}
        reply = client.post("/v1/chat/completions", json=body)
        if not stream:
            choice = reply.json()["choices"][0]
            return choice["message"]["content"], choice["finish_reason"]
        text, reason = "", None
        for line in reply.text.splitlines():
            if line.startswith("data: ") and line != "data: [DONE]":
                chunk = json.loads(line[6:])
                text += chunk["choices"][0]["delta"].get("content") or ""
                # En vivo, el motivo de verdad viaja con el resto de los datos del turno.
                reason = chunk.get("daimon", {}).get("finish_reason") or reason
        return text, reason

    return _ask


def _talk(turns: int, *, system: str = SHORT, question: str = "¿de qué color es una frutilla?") -> list[dict]:
    """Una charla de `turns` idas y vueltas, con mensajes de largo parejo a los de verdad: de una línea a un párrafo."""
    size = random.Random(28)
    history = [{"role": "system", "content": system}]
    for n in range(turns):
        history += [
            {"role": "user", "content": f"Pregunta {n}: " + "a" * size.randint(20, 400)},
            {"role": "assistant", "content": f"Respuesta {n}: " + "b" * size.randint(100, 900)},
        ]
    return [*history, {"role": "user", "content": f"Pregunta {turns}: {question}"}]


def _send(engine: _Engine, wire: list[dict]) -> tuple[list[dict] | None, int]:
    """Lo que termina leyendo el motor (None si el último solo ya no entra) y cuántas veces lo rechazó antes."""
    chat = ChatWindow([ChatMessage(role=m["role"], content=m["content"]) for m in wire], "gemma")
    rejected = 0
    while True:
        sent = [{"role": m.role, "content": m.content} for m in chat.messages]
        if engine.tokens(sent) < WINDOW:
            return sent, rejected
        rejected += 1
        if not chat.shrink(Overflow(window=WINDOW, prompt=engine.tokens(sent))):
            return None, rejected


@pytest.mark.parametrize("stream", [True, False])
@pytest.mark.parametrize("letters_per_token", [4, 1], ids=["castellano", "un token por letra"])
def test_a_long_chat_keeps_answering(ask, stream, letters_per_token):
    engine = _Engine(letters_per_token)
    talk = _talk(60)
    assert ask(engine, talk, stream=stream) == ("Rojo.", "stop")
    first, second = engine.asked
    assert len(first) == len(talk), "si entra, va entera: sólo se achica cuando el motor dice que no"
    # Sigue siendo una charla: empieza preguntando la persona y no falta nada en el medio.
    assert second[0] == first[0] and second[1]["role"] == "user" and second[1:] == first[-len(second[1:]) :]
    assert len(second) > 4, "no se olvida de todo"


def test_a_chat_that_fits_goes_whole_and_once(ask):
    engine = _Engine()
    ask(engine, _talk(5), stream=True)
    assert len(engine.asked) == 1 and len(engine.asked[0]) == 12


@pytest.mark.parametrize("stream", [True, False])
def test_the_next_turn_goes_short_from_the_start(ask, stream):
    """Mandarla entera otra vez le hacía perder al motor lo que ya había leído de la recortada."""
    engine = _Engine()
    ask(engine, _talk(60), stream=stream)
    ask(engine, _talk(61), stream=stream)
    first, second, third = engine.asked
    assert len(second) < len(first) and third[: len(second) - 1] == second[:-1] and len(third) == len(second) + 2


def _window(talk: list[dict], model: str = "gemma") -> list[dict]:
    return [
        {"role": m.role, "content": m.content} for m in ChatWindow([ChatMessage(**m) for m in talk], model).messages
    ]


def test_it_is_remembered_by_chat_and_by_model(ask):
    long = _talk(60)
    ask(_Engine(), long, stream=True)
    assert len(_window(long)) < len(long)
    assert _window(long, "uno más grande") == long
    # Dos que empiezan con el mismo «hola» son dos charlas.
    for n in (1, 2):
        other = [*long[:n], {**long[n], "content": "Otra. " + long[n]["content"]}, *long[n + 1 :]]
        assert _window(other) == other
    # Si borró mensajes y volvió a entrar, va entera.
    assert _window(_talk(30)) == _talk(30)


@pytest.mark.parametrize("system", [SHORT, WITH_KERNEL], ids=["sola", "con el kernel"])
def test_a_chat_that_arrives_already_long_does_not_reread_for_minutes(system):
    """La que se venía hablando con la nube, o la de ayer: el corte no la agarra justo cuando se llena."""
    _reads_at(31)
    engine = _Engine()
    for turns in range(60, 250, 7):
        chat_window._outgrown.clear()
        sent, _rejected = _send(engine, _talk(turns, system=system))
        assert engine.tokens(sent[1:]) / 31 < 75 and len(sent) >= 10, turns
        assert sent[1]["role"] == "user", "sigue siendo una charla: empieza la persona"


def test_the_text_just_pasted_is_still_there_for_the_next_question(ask):
    """Lo pegado llena casi todo lo que entra: cortar otra vez en la pregunta que sigue lo dejaba afuera."""
    engine = _Engine()
    ask(engine, _talk(60), stream=True)
    pasted = {"role": "user", "content": "Resumime esto: " + "a" * int(WINDOW * 0.68 * 3.2)}
    talk = [*_talk(60)[:-1], pasted]
    ask(engine, talk, stream=True)
    ask(engine, [*talk, {"role": "assistant", "content": "b" * 500}, _talk(0)[-1]], stream=True)
    assert [m["role"] for m in engine.asked[-1]] == ["system", "user", "assistant", "user"]
    assert engine.asked[-1][1] == pasted


@pytest.mark.parametrize(("left", "letters"), [(211, 20), (41, int(WINDOW * 2.4))], ids=["después del corte", "antes"])
@pytest.mark.parametrize("missing", [0, 1], ids=["entera", "sin una respuesta"])
def test_going_back_to_an_older_message_starts_over_from_there(ask, left, letters, missing):
    """Editar uno viejo, o borrar una respuesta, corre los lugares: el corte anotado puede apuntar a cualquiera."""
    engine = _Engine()
    ask(engine, _talk(120), stream=True)
    talk = [*_talk(120)[:left], {"role": "user", "content": "Mejor: " + "a" * letters}]
    del talk[4 : 4 + missing]
    sent = _window(talk)
    assert sent[0] == talk[0] and sent[1]["role"] == "user" and sent[-1] == talk[-1]
    assert len(sent) < len(talk) and engine.tokens(sent) < WINDOW


def test_it_does_not_remember_chats_forever():
    for n in range(200):
        talk = [ChatMessage(role="user", content=f"{n} " + "a" * 999)] * 90
        assert ChatWindow(talk, "gemma").shrink(Overflow(WINDOW, WINDOW * 2))
    assert len(chat_window._outgrown) == 64


@pytest.mark.parametrize("system", [SHORT, WITH_KERNEL], ids=["sola", "con el kernel"])
@pytest.mark.parametrize("letters_per_token", [4, 3], ids=["prosa", "código"])
@pytest.mark.parametrize("tps", [580, 31], ids=["con placa", "sin placa"])
def test_it_never_forgets_everything_nor_rereads_for_minutes(system, letters_per_token, tps):
    """Al cambiar el comienzo, el motor relee todo lo que sigue: en una PC sin placa eran cuatro minutos."""
    _reads_at(tps)
    engine = _Engine(letters_per_token)
    system = system[: len(system) * letters_per_token // 4]
    in_use, cuts, rejections = None, 0, 0
    for turns in range(1, 250):
        wire = _talk(turns, system=system)
        sent, rejected = _send(engine, wire)
        rejections += rejected
        if len(sent) < len(wire):
            assert engine.tokens(sent) <= WINDOW * 0.92, "queda lugar para contestar"
            assert len(sent) >= 10, "se acuerda de las últimas cuatro idas y vueltas, por lo menos"
        same = 0
        while in_use and same < min(len(in_use), len(sent)) and in_use[same] == sent[same]:
            same += 1
        if in_use and same < len(in_use) - 1:
            cuts += 1
            assert engine.tokens(sent[1:]) / tps < 75, (turns, engine.tokens(sent[1:]))
        in_use = sent
    # El comienzo se queda quieto varios turnos: si se corriera en cada uno, releería siempre.
    assert 0 < cuts < 250 / 3
    assert rejections == 1, "después de la primera vez ya se sabe"


@pytest.mark.parametrize("stream", [True, False])
@pytest.mark.parametrize("before", [0, 60])
def test_a_message_that_does_not_fit_by_itself_says_so(ask, stream, before):
    engine = _Engine()
    huge = {"role": "user", "content": "Resumime esto: " + "a" * WINDOW * 5}
    assert ask(engine, [*_talk(before)[:-1], huge], stream=stream) == (TOO_LONG, "admit_unsure")
    assert len(engine.asked) == 1, "achicar no alcanza: no se pide de nuevo"


@pytest.mark.parametrize(
    ("system", "question"),
    [(SHORT, "Resumime esto: " + "a" * int(WINDOW * 0.9 * 3.2)), ("k" * int(WINDOW * 0.87 * 4), "¿de qué color es?")],
    ids=["mensaje largo", "consigna casi llena"],
)
def test_when_there_is_no_room_for_the_past_the_question_goes_alone(system, question):
    engine = _Engine()
    sent, _rejected = _send(engine, _talk(60, system=system, question=question))
    assert [m["role"] for m in sent] == ["system", "user"] and sent[-1]["content"].endswith(question)


@pytest.mark.parametrize("stream", [True, False])
def test_when_the_recent_part_weighs_more_it_is_cut_again(ask, stream):
    """La cuenta reparte parejo: si lo último es puro número, el primer corte puede quedarse corto."""

    class _Dense(_Engine):
        def tokens(self, messages: list[dict]) -> int:
            return super().tokens(messages) + sum(m["content"].count("7") for m in messages) * 4

    engine = _Dense()
    talk = _talk(60)
    for message in talk[-14:-1]:
        message["content"] = message["content"].replace("b", "7")
    assert ask(engine, talk, stream=stream) == ("Rojo.", "stop")
    assert len(engine.asked) > 2 and len(engine.asked[-1]) < len(engine.asked[-2])
    # Y el turno que sigue ya parte de lo que costó de verdad.
    before = len(engine.asked)
    ask(engine, talk, stream=stream)
    assert len(engine.asked) == before + 1


@pytest.mark.parametrize("stream", [True, False])
def test_another_rejection_is_not_called_too_long(ask, stream):
    engine = _Engine(rejection={"code": 400, "message": "Conversation roles must alternate"})
    text, _reason = ask(engine, _talk(3), stream=stream)
    assert text != TOO_LONG and len(engine.asked) == 2 and engine.asked[0] == engine.asked[1]


def test_how_fast_it_reads_decides_how_much_stays(ask):
    lengths = []
    just_filled = next(talk for talk in map(_talk, range(200)) if _Engine().tokens(talk) > WINDOW)
    for tps in (580, 10):
        _reads_at(tps)
        chat_window._outgrown.clear()
        engine = _Engine()
        ask(engine, just_filled, stream=True)
        lengths.append(len(engine.asked[-1]))
    assert lengths[1] < lengths[0] / 2, lengths


@pytest.mark.parametrize("seen", [Overflow(0, 0), Overflow(WINDOW, 0)], ids=["nada", "sólo la ventana"])
def test_an_engine_that_says_little_still_gets_less(seen):
    talk = [ChatMessage(**m) for m in _talk(60)]
    chat = ChatWindow(talk, "gemma")
    assert chat.shrink(seen) and 2 < len(chat.messages) < len(talk) * 0.6
    # Y nunca se le manda lo mismo que ya rechazó: con la pregunta sola, se termina.
    assert not ChatWindow([talk[0], talk[-1]], "gemma").shrink(seen)


def test_only_that_rejection_is_an_overflow():
    assert overflow(ValueError("exceeds the available context size")) is None
    answer = httpx.Response(500, text="exceed_context_size_error", request=httpx.Request("POST", "http://x"))
    assert overflow(httpx.HTTPStatusError("x", request=answer.request, response=answer)) is None


def test_the_reason_is_read_even_when_the_request_has_no_temperature(monkeypatch):
    """Con temperatura lo leía otro, para ver si era por eso."""
    monkeypatch.setattr(httpx, "Client", partial(httpx.Client, transport=httpx.MockTransport(_Engine())))
    backend = OpenAICompatBackend("http://x/v1", "gemma")
    backend._omit_temperature = True
    text = "a" * WINDOW * 5
    with pytest.raises(CloudBackendError) as failed:
        list(backend.generate_stream([ChatMessage(role="user", content=text)]))
    assert overflow(failed.value) == Overflow(WINDOW, _Engine().tokens([{"role": "user", "content": text}]))
