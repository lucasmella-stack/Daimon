"""Cuando el que escucha se va, lo que escribía se corta en el acto.

Starlette suelta el generador sin cerrarlo: el pedido al motor quedaba abierto hasta que Python juntaba la
basura. Con el botón de parar, el modelo de la PC seguía escribiendo hasta 10 s para nadie —y el mensaje
siguiente esperaba—; con la nube, lo que nadie leía se cobraba. Por eso acá la recolección va apagada.
"""

from __future__ import annotations

import asyncio
import gc
import json
import time
from types import SimpleNamespace

import anyio
import httpx
import pytest
from fastapi import FastAPI
from silent_engine import SilentEngine

from daimon_host import senses
from daimon_host.backends import ChatMessage
from daimon_host.backends.cloud import OpenAICompatBackend
from daimon_host.backends.llama_server import LlamaServerBackend
from daimon_host.live_response import LiveResponse
from daimon_host.project_rag import RagToken
from daimon_host.provider_connections import ProviderConnectionStore
from daimon_host.routes.models_routes import build_models_router
from daimon_host.routes.projects_routes import build_projects_router
from daimon_host.routes.senses_routes import build_senses_router
from daimon_host.server import create_app

MESSAGES = [{"role": "user", "content": "haceme una página"}]


@pytest.fixture(autouse=True)
def no_collection():
    """Apagada hasta el final: con la recolección prendida antes de mirar, lo de antes también pasaba."""
    gc.collect()
    gc.disable()
    yield
    gc.enable()


class _Source:
    sent = 0

    async def writing(self) -> None:
        """Espera a que ya venga escribiendo; si nunca se le pidió nada, falla en vez de colgarse."""
        async with asyncio.timeout(10):
            while self.sent < 5:
                await asyncio.sleep(0.001)


class _Upstream(_Source, httpx.SyncByteStream):
    """El otro lado: escribe hasta que le cierran la puerta."""

    LIMIT = 3000

    def __init__(self, piece=b"data: {}\n\n") -> None:
        self.piece = piece
        self.sent = 0
        self.closed = False

    def pieces(self, *_args, **_kwargs):
        try:
            while self.sent < self.LIMIT:
                self.sent += 1
                yield self.piece
        finally:
            self.closed = True

    def __iter__(self):
        return self.pieces()

    def close(self) -> None:
        self.closed = True

    def answer(self, _request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=self)


class _Thinking(_Source):
    """La respuesta HTTP de un modelo que piensa: manda líneas todo el tiempo, y ninguna es para mostrar."""

    LIMIT = 3000
    is_error = False

    def __init__(self, line: str) -> None:
        self.line = line
        self.sent = 0
        self.closed = False

    def __enter__(self):
        return self

    def __exit__(self, *_exc) -> None:
        self.closed = True

    def raise_for_status(self) -> None:
        return None

    def iter_lines(self):
        while self.sent < self.LIMIT:
            self.sent += 1
            time.sleep(0.001)
            yield self.line


class _Reading:
    """Un motor que todavía lee el pedido: no llegó ni la primera línea."""

    LIMIT = 1
    sent = 0

    def __init__(self, *first: bytes) -> None:
        self.engine = SilentEngine(*first)

    async def writing(self) -> None:
        assert await asyncio.to_thread(self.engine.reading.wait, 10)

    @property
    def closed(self) -> bool:
        return self.engine.hung_up


def _leaving_stops(upstream: _Upstream | _Thinking | _Reading, app, path: str, body: dict) -> None:
    """Pide una respuesta en vivo, se va cuando el otro lado ya venía escribiendo —el botón de parar— y mira."""

    async def visit() -> None:
        asked = False

        async def receive() -> dict:
            nonlocal asked
            if not asked:
                asked = True
                return {"type": "http.request", "body": json.dumps(body).encode(), "more_body": False}
            await upstream.writing()
            return {"type": "http.disconnect"}

        async def send(message: dict) -> None:
            assert message.get("status", 200) == 200

        scope = {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": path,
            "raw_path": path.encode(),
            "root_path": "",
            "query_string": b"",
            "headers": [(b"host", b"127.0.0.1"), (b"content-type", b"application/json")],
            "client": ("127.0.0.1", 50000),
            "server": ("127.0.0.1", 80),
        }
        await asyncio.wait_for(app(scope, receive, send), 20)
        # Acá adentro: al terminar, `asyncio.run` cierra lo que quedó suelto y lo de antes también pasaba.
        assert upstream.closed and upstream.sent < upstream.LIMIT

    asyncio.run(visit())


@pytest.mark.parametrize("where", ["local", "cloud"])
def test_stopping_the_chat_stops_the_model(where):
    upstream = _Upstream({"model": "m", "choices": [{"delta": {"content": "a"}, "finish_reason": None}]})
    never = OpenAICompatBackend("http://otro/v1", "otro", stream_fn=lambda *_a: iter(()), post_fn=lambda *_a: {})
    asked = OpenAICompatBackend("http://x/v1", "m", stream_fn=upstream.pieces)
    app = create_app(
        local_backend=asked if where == "local" else never,
        cloud_backend=asked if where == "cloud" else None,
    )
    _leaving_stops(upstream, app, "/v1/chat/completions", {"messages": MESSAGES, "stream": True, "routing_mode": where})


THOUGHT = "data: " + json.dumps({"model": "m", "choices": [{"delta": {"reasoning_content": "mmm"}}]})


@pytest.mark.parametrize("where", ["local", "cloud"])
@pytest.mark.parametrize("line", [THOUGHT, ": keep-alive"], ids=["pensando", "en espera"])
def test_stopping_while_it_thinks_stops_the_model_and_asks_nobody_else(monkeypatch, where, line):
    """Mientras piensa no sale ni una palabra: sin mirar en cada línea, parar esperaba a la primera."""
    asked = []
    thinking = _Thinking(line)
    monkeypatch.setattr(OpenAICompatBackend, "_open_stream", lambda *_a: asked.append("en vivo") or thinking)
    monkeypatch.setattr(OpenAICompatBackend, "_http_post", lambda *_a: asked.append("entera") or {})
    app = create_app(
        local_backend=OpenAICompatBackend("http://x/v1", "m"),
        cloud_backend=OpenAICompatBackend("http://nube/v1", "n") if where == "cloud" else None,
    )
    _leaving_stops(thinking, app, "/v1/chat/completions", {"messages": MESSAGES, "stream": True, "routing_mode": where})
    assert asked == ["en vivo"], "irse no es una falla: no se reintenta ni contesta el respaldo"


NOTHING_SAID = b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\ndata: [DONE]\n\n"


@pytest.mark.parametrize(
    ("where", "first"),
    [("local", []), ("cloud", []), ("cloud", [NOTHING_SAID])],
    ids=["en la PC", "en la nube", "en la nube, pedida entera"],
)
def test_stopping_while_it_reads_the_request_hangs_up_on_the_model(where, first):
    """Leer un pedido largo tarda, sin placa, hasta minutos: el motor seguía hasta el final para nadie."""
    reading = _Reading(*first)
    asked = OpenAICompatBackend(reading.engine.url, "m")
    others: list[str] = []
    never = OpenAICompatBackend(
        "http://otro/v1",
        "otro",
        stream_fn=lambda *_a: others.append("en vivo") or iter(()),
        post_fn=lambda *_a: others.append("entera") or {},
    )
    app = create_app(
        local_backend=asked if where == "local" else never,
        cloud_backend=asked if where == "cloud" else None,
    )
    started = time.monotonic()
    _leaving_stops(reading, app, "/v1/chat/completions", {"messages": MESSAGES, "stream": True, "routing_mode": where})
    assert time.monotonic() - started < 2, "y sin esperarlo"
    assert others == [], "irse no es una falla: no contesta el respaldo"


def test_closing_the_program_that_uses_the_model_bridge_stops_the_model():
    upstream = _Upstream()
    app = FastAPI()
    app.include_router(
        build_models_router(
            SimpleNamespace(local=LlamaServerBackend("http://llama.test/v1", "gemma"), cloud_backend=None),
            client_factory=lambda: httpx.Client(transport=httpx.MockTransport(upstream.answer)),
        )
    )
    _leaving_stops(
        upstream, app, "/v1/models/chat/completions", {"model": "local", "messages": MESSAGES, "stream": True}
    )


def test_stopping_a_project_answer_stops_its_engine():
    upstream = _Upstream(RagToken("a"))
    app = FastAPI()
    app.include_router(build_projects_router(SimpleNamespace(), SimpleNamespace(answer=upstream.pieces)))
    _leaving_stops(upstream, app, "/v1/projects/p1/ask", {"question": "¿qué dice?"})


def test_silencing_a_cloud_voice_stops_asking_for_audio(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    connection = store.create(
        provider="openai", label="OpenAI", base_url=None, default_model=None, api_key="sk-de-mentira"
    )
    senses.save_sense_route("tts", senses.SenseRoute(target=connection["id"], model="tts-1", voice="nova"))
    upstream = _Upstream(b"\x01\x02" * 2048)
    app = FastAPI()
    app.include_router(build_senses_router(None, store, audio_transport=httpx.MockTransport(upstream.answer)))
    _leaving_stops(upstream, app, "/v1/senses/tts/v1/tts/stream", {"text": "Hola."})


@pytest.mark.parametrize("cancelled", ["el pedido", "todo"])
def test_turning_the_host_off_while_it_thinks_also_stops_the_model(monkeypatch, cancelled):
    """Ahí no hay despedida: se cancela de golpe, con un hilo a mitad de una línea."""
    thinking = _Thinking(THOUGHT)
    monkeypatch.setattr(OpenAICompatBackend, "_open_stream", lambda *_a: thinking)
    model = OpenAICompatBackend("http://x/v1", "m")

    async def visit() -> None:
        async def never(*_message) -> dict:
            await asyncio.Event().wait()
            return {}

        async def send(_message: dict) -> None:
            return None

        pieces = model.generate_stream([ChatMessage(role="user", content="hola")])
        turn = asyncio.create_task(LiveResponse(pieces)({"type": "http", "asgi": {"spec_version": "2.3"}}, never, send))
        await thinking.writing()
        for task in [turn] if cancelled == "el pedido" else asyncio.all_tasks() - {asyncio.current_task()}:
            task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await turn
        await asyncio.sleep(0.1)
        assert thinking.closed and thinking.sent < thinking.LIMIT

    asyncio.run(visit())


def test_when_whoever_wraps_it_is_cancelled_it_still_closes():
    """Cerrar pide un hilo, y en una tarea ya cancelada pedirlo falla: por eso va protegido."""
    upstream = _Upstream("a")

    async def visit() -> None:
        async def never() -> dict:
            await asyncio.Event().wait()
            return {}

        async def send(_message: dict) -> None:
            return None

        async with anyio.create_task_group() as wrapper:
            wrapper.start_soon(
                LiveResponse(upstream.pieces()), {"type": "http", "asgi": {"spec_version": "2.3"}}, never, send
            )
            await upstream.writing()
            wrapper.cancel_scope.cancel()
        assert upstream.closed and upstream.sent < upstream.LIMIT

    asyncio.run(visit())


def test_a_whole_answer_arrives_whole():
    got = []

    async def visit() -> None:
        async def receive() -> dict:
            await asyncio.Event().wait()
            return {}

        async def send(message: dict) -> None:
            got.append(message.get("body", b""))

        await LiveResponse(iter(["uno ", "dos ", "tres"]))(
            {"type": "http", "asgi": {"spec_version": "2.3"}}, receive, send
        )

    asyncio.run(visit())
    assert b"".join(got) == b"uno dos tres"
