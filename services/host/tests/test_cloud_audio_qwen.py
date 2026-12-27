"""La voz de Qwen (DashScope): no habla el `/audio/speech` de OpenAI, habla el suyo.

`POST {origen}/api/v1/services/aigc/multimodal-generation/generation` con
`X-DashScope-SSE: enable`; el audio llega en eventos SSE, cada uno con PCM de
16 bits, mono, 24 kHz en base64 (`output.audio.data`), y el último trae
`finish_reason: "stop"`. Acá Qwen es de mentira, armado según la documentación
de Alibaba Cloud Model Studio (14/10/2026).
"""

from __future__ import annotations

import base64
import io
import json
import wave

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import senses
from daimon_host.provider_connections import ProviderConnectionStore, ProviderGateway
from daimon_host.routes.senses_routes import build_senses_router

KEY = "sk-qwen-secreta-123"
PCM = [b"\x01\x02" * 300, b"\x03\x04" * 500]


def _event(payload: dict) -> str:
    return f"id:1\nevent:result\ndata:{json.dumps(payload)}\n\n"


def _audio(data: bytes, *, last: bool = False) -> dict:
    return {
        "status_code": 200,
        "output": {
            "finish_reason": "stop" if last else None,
            "audio": {"data": base64.b64encode(data).decode(), "url": "https://x/a.wav" if last else ""},
        },
    }


@pytest.fixture()
def qwen(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    seen: list[httpx.Request] = []
    behavior: dict = {"status": 200, "events": None}

    def provider(request: httpx.Request) -> httpx.Response:
        request.read()
        seen.append(request)
        if behavior["status"] != 200:
            return httpx.Response(behavior["status"], json={"code": "InvalidApiKey", "message": f"{KEY} inválida"})
        events = behavior["events"] or [_audio(PCM[0]), _audio(PCM[1]), _audio(b"", last=True)]
        body = "".join(_event(event) for event in events)
        return httpx.Response(200, content=body.encode(), headers={"content-type": "text/event-stream"})

    app = FastAPI()
    app.include_router(
        build_senses_router(
            senses.WhisperManager(running=lambda: None, running_file=lambda: None),
            store,
            audio_transport=httpx.MockTransport(provider),
        )
    )
    return TestClient(app), store, seen, behavior


def _connect(store, base_url: str | None = None) -> str:
    return store.create(provider="qwen", label="Qwen", base_url=base_url, default_model=None, api_key=KEY)["id"]


def _use(client, connection: str, seen: list, **extra) -> None:
    response = client.put("/v1/senses/tts", json={"target": connection, "model": "qwen3-tts-flash", **extra})
    assert response.status_code == 200, response.text
    seen.clear()


def _speak(client, text: str = "Hola, soy tu daimon.") -> httpx.Response:
    return client.post("/v1/senses/tts/v1/tts/stream", json={"text": text, "voice_id": "cloud", "language": "es"})


def test_qwen_speaks_its_own_api_and_the_shell_gets_the_pcm_it_reads(qwen):
    client, store, seen, _behavior = qwen
    _use(client, _connect(store), seen)

    response = _speak(client)

    assert response.status_code == 200, response.text
    assert response.headers["x-daimon-sample-rate"] == "24000"
    assert response.headers["x-daimon-format"] == "pcm_s16le"
    assert response.content == PCM[0] + PCM[1]
    request = seen[0]
    assert str(request.url) == "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation"
    assert request.headers["authorization"] == f"Bearer {KEY}"
    assert request.headers["x-dashscope-sse"] == "enable"
    assert json.loads(request.content) == {
        "model": "qwen3-tts-flash",
        "input": {"text": "Hola, soy tu daimon.", "voice": "Ethan", "language_type": "Spanish"},
    }


def test_an_international_account_goes_to_its_own_region(qwen):
    client, store, seen, _behavior = qwen
    _use(client, _connect(store, "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"), seen)

    _speak(client)

    assert str(seen[0].url) == (
        "https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation"
    )


def test_the_voice_chosen_in_stack_is_the_one_that_speaks(qwen):
    client, store, seen, _behavior = qwen
    _use(client, _connect(store), seen, voice="Bodega")

    _speak(client)

    assert json.loads(seen[0].content)["input"]["voice"] == "Bodega"


def test_the_wav_fallback_is_a_real_wav_with_the_same_audio(qwen):
    client, store, seen, _behavior = qwen
    _use(client, _connect(store), seen)

    response = client.post("/v1/senses/tts/v1/tts", json={"text": "Hola.", "voice_id": "cloud"})

    assert response.status_code == 200, response.text
    with wave.open(io.BytesIO(response.content)) as audio:
        assert (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) == (24000, 1, 2)
        assert audio.readframes(audio.getnframes()) == PCM[0] + PCM[1]


def test_a_long_reply_goes_in_pieces_qwen_accepts_and_comes_back_in_order(qwen):
    """Qwen corta en 600 caracteres; Daimon puede decir hasta 1200 de una vez."""
    client, store, seen, _behavior = qwen
    _use(client, _connect(store), seen)
    sentences = [f"Esta es la oración número {n} de una respuesta larga." for n in range(30)]
    text = " ".join(sentences)
    assert len(text) > 1200

    response = _speak(client, text)

    assert response.status_code == 200, response.text
    pieces = [json.loads(request.content)["input"]["text"] for request in seen]
    assert len(pieces) >= 3
    assert all(len(piece) <= 600 for piece in pieces)
    assert " ".join(pieces) == text, "no se pierde ni se reordena nada"
    assert response.content == (PCM[0] + PCM[1]) * len(pieces)


def test_an_error_inside_the_stream_is_a_502_without_the_key_or_the_body(qwen):
    client, store, seen, behavior = qwen
    _use(client, _connect(store), seen)
    behavior["events"] = [{"status_code": 400, "code": "InvalidParameter", "message": f"{KEY} no sirve"}]

    response = _speak(client)

    assert response.status_code == 502
    assert KEY not in response.text
    assert "InvalidParameter" not in response.text


def test_a_rejected_key_cannot_be_chosen_and_says_why(qwen):
    client, store, _seen, behavior = qwen
    connection = _connect(store)
    behavior["status"] = 401

    response = client.put("/v1/senses/tts", json={"target": connection, "model": "qwen3-tts-flash"})

    assert response.status_code == 422
    assert "rechazó la credencial" in response.json()["detail"]
    assert KEY not in response.text


def test_the_qwen_voice_model_is_offered_even_if_its_catalog_does_not_list_it(tmp_path):
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    connection = _connect(store)

    def catalog(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"data": [{"id": "qwen-plus"}, {"id": "qwen-max"}]})

    models = ProviderGateway(store, transport=httpx.MockTransport(catalog)).models(connection)["models"]

    assert "qwen3-tts-flash" in models
    assert {"qwen-plus", "qwen-max"} <= set(models)


def test_other_providers_keep_speaking_openai(tmp_path):
    """El adaptador es sólo para Qwen: OpenAI sigue yendo a `/audio/speech`."""
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    connection = store.create(provider="openai", label="OpenAI", base_url=None, default_model=None, api_key=KEY)

    def catalog(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"data": [{"id": "gpt-4o-mini-tts"}]})

    models = ProviderGateway(store, transport=httpx.MockTransport(catalog)).models(connection["id"])["models"]

    assert "qwen3-tts-flash" not in models


def test_choosing_qwen_tries_a_real_qwen_voice_request_first(qwen):
    client, store, seen, _behavior = qwen
    connection = _connect(store)

    response = client.put("/v1/senses/tts", json={"target": connection, "model": "qwen3-tts-flash", "voice": "Bodega"})

    assert response.status_code == 200, response.text
    assert [request.url.path for request in seen] == ["/api/v1/services/aigc/multimodal-generation/generation"]
    assert json.loads(seen[0].content)["input"]["voice"] == "Bodega"
