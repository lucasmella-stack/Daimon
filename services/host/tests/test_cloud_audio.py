"""Voz y transcripción por nube: el host adapta el proveedor al contrato de los servidores locales.

El shell ya sabe hablar con `whisper-server` (`POST /inference`) y con el servidor
de voz (`POST /v1/tts/stream`). Con un motor de nube elegido en Modelos, el host
expone esos mismos contratos y por detrás llama a `/audio/transcriptions` y
`/audio/speech` del proveedor (OpenAI-compatible), con la credencial de la
conexión. Acá el proveedor es de mentira: ninguna cuenta real lo probó todavía.
"""

from __future__ import annotations

import json

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import senses
from daimon_host.provider_connections import ProviderConnectionStore
from daimon_host.routes.senses_routes import build_senses_router

WAV = b"RIFF....WAVEfmt fake-audio"


class _SeesTheProbe:
    """La vista también se prueba al elegirla (test_vision_probe.py): acá no toca la red."""

    def __init__(self, _base_url, model, **_kwargs):
        self.model_id = model

    def generate(self, _messages, **_kwargs):
        from daimon_host.backends import BackendResult

        return BackendResult(content="magenta", model_id=self.model_id)


@pytest.fixture()
def setup(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    connection = store.create(
        provider="openai", label="OpenAI", base_url=None, default_model=None, api_key="sk-secreta-123"
    )
    seen: list[httpx.Request] = []
    behavior = {"status": 200}

    def provider(request: httpx.Request) -> httpx.Response:
        request.read()
        seen.append(request)
        if behavior["status"] != 200:
            return httpx.Response(behavior["status"], json={"error": {"message": "sk-secreta-123 inválida"}})
        if request.url.path.endswith("/audio/transcriptions"):
            return httpx.Response(200, json={"text": " hola desde la nube "})
        if request.url.path.endswith("/audio/speech"):
            return httpx.Response(200, content=b"\x01\x02" * 6000)
        return httpx.Response(404)

    app = FastAPI()
    app.include_router(
        build_senses_router(
            senses.WhisperManager(running=lambda: None, running_file=lambda: None),
            store,
            audio_transport=httpx.MockTransport(provider),
            vision_backend=_SeesTheProbe,
        )
    )
    return TestClient(app), connection["id"], seen, behavior, store


def _use(client, sense: str, connection: str, model: str, seen: list | None = None, **extra):
    response = client.put(f"/v1/senses/{sense}", json={"target": connection, "model": model, **extra})
    assert response.status_code == 200, response.text
    # Elegir un motor lo prueba contra el proveedor: ese pedido no es el que mira cada test.
    if seen is not None:
        seen.clear()
    return response.json()


@pytest.mark.parametrize("sense", ["stt", "tts"])
def test_both_senses_are_local_until_chosen_and_validate_the_target(setup, sense):
    client, connection, _seen, _behavior, store = setup

    assert client.get(f"/v1/senses/{sense}").json()["target"] == "local"
    assert client.put(f"/v1/senses/{sense}", json={"target": "pc_inventada", "model": "x"}).status_code == 404
    assert client.put(f"/v1/senses/{sense}", json={"target": connection}).status_code == 400
    chosen = _use(client, sense, connection, "modelo-de-audio")
    assert chosen["target"] == connection and chosen["model"] == "modelo-de-audio" and chosen["available"] is True
    store.delete(connection)
    assert client.get(f"/v1/senses/{sense}").json()["available"] is False
    assert client.put(f"/v1/senses/{sense}", json={"target": "local"}).json()["target"] == "local"


def test_transcription_speaks_whisper_server_to_the_shell_and_openai_to_the_provider(setup):
    client, connection, seen, _behavior, _store = setup
    _use(client, "stt", connection, "whisper-large-v3-turbo", seen=seen)

    response = client.post(
        "/v1/senses/stt/inference",
        files={"file": ("audio.wav", WAV, "audio/wav")},
        data={"language": "es", "prompt": "Dictado en español.", "temperature": "0.0", "response_format": "json"},
    )

    assert response.status_code == 200
    assert response.json() == {"text": " hola desde la nube "}
    sent = seen[0]
    assert str(sent.url) == "https://api.openai.com/v1/audio/transcriptions"
    assert sent.headers["authorization"] == "Bearer sk-secreta-123"
    body = sent.content
    assert WAV in body
    assert b'name="model"\r\n\r\nwhisper-large-v3-turbo' in body
    assert b'name="language"\r\n\r\nes' in body
    assert "Dictado en español.".encode() in body


def test_with_local_transcription_the_host_does_not_send_audio_anywhere(setup):
    client, _connection, seen, _behavior, _store = setup

    response = client.post("/v1/senses/stt/inference", files={"file": ("audio.wav", WAV, "audio/wav")})

    assert response.status_code == 409
    assert seen == []


def test_the_probe_of_the_shell_sees_the_cloud_ear_as_alive(setup):
    # El shell sondea con un POST vacío y da por vivo todo lo que no sea 5xx.
    client, connection, seen, _behavior, _store = setup
    _use(client, "stt", connection, "whisper-1", seen=seen)

    response = client.post("/v1/senses/stt/inference")

    assert response.status_code < 500
    assert seen == []


def test_a_provider_failure_is_reported_without_leaking_its_body_or_the_key(setup):
    client, connection, _seen, behavior, _store = setup
    _use(client, "stt", connection, "whisper-1")
    behavior["status"] = 401

    response = client.post("/v1/senses/stt/inference", files={"file": ("audio.wav", WAV, "audio/wav")})

    assert response.status_code == 502
    assert "401" in response.json()["detail"]
    assert "sk-secreta-123" not in response.text


def test_speech_streams_pcm_with_the_sample_rate_the_shell_reads(setup):
    client, connection, seen, _behavior, _store = setup
    _use(client, "tts", connection, "gpt-4o-mini-tts", voice="alloy", seen=seen)

    response = client.post(
        "/v1/senses/tts/v1/tts/stream", json={"text": "Hola, soy tu daimon.", "voice_id": "cloud", "language": "es"}
    )

    assert response.status_code == 200
    assert response.headers["x-daimon-sample-rate"] == "24000"
    assert response.headers["x-daimon-format"] == "pcm_s16le"
    assert response.content == b"\x01\x02" * 6000
    sent = json.loads(seen[0].content)
    assert str(seen[0].url) == "https://api.openai.com/v1/audio/speech"
    assert sent == {
        "model": "gpt-4o-mini-tts",
        "input": "Hola, soy tu daimon.",
        "voice": "alloy",
        "response_format": "pcm",
    }


def test_speech_wav_fallback_asks_the_provider_for_wav(setup):
    client, connection, seen, _behavior, _store = setup
    _use(client, "tts", connection, "tts-1", voice="nova", seen=seen)

    response = client.post("/v1/senses/tts/v1/tts", json={"text": "Hola.", "voice_id": "cloud"})

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("audio/wav")
    assert json.loads(seen[0].content)["response_format"] == "wav"


def test_speech_needs_text_and_a_cloud_engine(setup):
    client, connection, seen, behavior, _store = setup

    assert client.post("/v1/senses/tts/v1/tts/stream", json={"text": "Hola."}).status_code == 409
    _use(client, "tts", connection, "tts-1", seen=seen)
    assert client.post("/v1/senses/tts/v1/tts/stream", json={"text": "  "}).status_code == 400
    behavior["status"] = 500
    failed = client.post("/v1/senses/tts/v1/tts/stream", json={"text": "Hola."})
    assert failed.status_code == 502
    assert "sk-secreta-123" not in failed.text
    # Sin voz elegida, la de fábrica del contrato de OpenAI.
    assert json.loads(seen[-1].content)["voice"] == "alloy"


def test_a_voice_only_belongs_to_the_speech_route(setup):
    client, connection, _seen, _behavior, _store = setup

    assert "voice" not in _use(client, "stt", connection, "whisper-1", voice="alloy")
    assert _use(client, "tts", connection, "tts-1", voice="nova")["voice"] == "nova"
    # La vista y el oído guardados no se pisan entre sí.
    _use(client, "vision", connection, "gpt-4o")
    assert client.get("/v1/senses/tts").json()["voice"] == "nova"
    assert client.get("/v1/senses/stt").json()["model"] == "whisper-1"


@pytest.mark.parametrize("sense", ["stt", "tts"])
def test_a_connection_without_credential_does_not_get_any_audio(setup, monkeypatch, sense):
    client, connection, seen, _behavior, _store = setup
    _use(client, sense, connection, "modelo", seen=seen)
    monkeypatch.setattr(ProviderConnectionStore, "api_key", lambda self, connection_id: None)

    if sense == "stt":
        response = client.post("/v1/senses/stt/inference", files={"file": ("audio.wav", WAV, "audio/wav")})
    else:
        response = client.post("/v1/senses/tts/v1/tts/stream", json={"text": "Hola."})

    assert response.status_code == 409
    assert seen == []


def test_a_provider_that_dies_mid_audio_is_a_502_not_a_crash(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    connection = store.create(
        provider="openai", label="OpenAI", base_url=None, default_model=None, api_key="sk-secreta-123"
    )

    class Dying(httpx.SyncByteStream):
        def __iter__(self):
            yield b"\x01\x02" * 10
            raise httpx.ReadError("conexión cortada sk-secreta-123")

    app = FastAPI()
    app.include_router(
        build_senses_router(
            senses.WhisperManager(running=lambda: None, running_file=lambda: None),
            store,
            audio_transport=httpx.MockTransport(lambda request: httpx.Response(200, stream=Dying())),
        )
    )
    client = TestClient(app, raise_server_exceptions=False)
    client.put("/v1/senses/tts", json={"target": connection["id"], "model": "tts-1"})

    response = client.post("/v1/senses/tts/v1/tts", json={"text": "Hola."})

    assert response.status_code == 502
    assert "sk-secreta-123" not in response.text


# El 5/10/2026 Lucas eligió DeepSeek para la voz y para el oído: DeepSeek no tiene
# `/audio/speech` ni `/audio/transcriptions`, el host lo guardó igual y la voz y el
# dictado quedaron dando 502. Un motor se prueba antes de aceptarlo.
@pytest.mark.parametrize(("sense", "service"), [("stt", "transcripción"), ("tts", "voz")])
def test_a_provider_without_audio_cannot_be_chosen(setup, sense, service):
    client, connection, seen, behavior, _store = setup
    behavior["status"] = 404

    response = client.put(f"/v1/senses/{sense}", json={"target": connection, "model": "deepseek-flash"})

    assert response.status_code == 422
    assert response.json()["detail"] == f"openai no ofrece {service} (respondió 404)."
    assert "sk-secreta" not in response.text
    # Y no quedó elegido: sigue el motor que había.
    assert client.get(f"/v1/senses/{sense}").json()["target"] == "local"
    assert len(seen) == 1


@pytest.mark.parametrize("sense", ["stt", "tts"])
def test_a_working_engine_is_not_replaced_by_one_that_fails_the_probe(setup, sense):
    client, connection, _seen, behavior, _store = setup
    _use(client, sense, connection, "modelo-que-anda")
    behavior["status"] = 400

    response = client.put(f"/v1/senses/{sense}", json={"target": connection, "model": "modelo-de-chat"})

    assert response.status_code == 422
    assert "no acepta ese modelo" in response.json()["detail"]
    assert client.get(f"/v1/senses/{sense}").json()["model"] == "modelo-que-anda"


def test_the_probe_asks_for_real_audio_with_the_chosen_model_and_voice(setup):
    client, connection, seen, _behavior, _store = setup

    client.put("/v1/senses/tts", json={"target": connection, "model": "tts-1", "voice": "nova"})
    speech = json.loads(seen[0].content)
    assert seen[0].url.path.endswith("/audio/speech")
    assert speech["model"] == "tts-1" and speech["voice"] == "nova" and speech["input"]

    client.put("/v1/senses/stt", json={"target": connection, "model": "whisper-1"})
    assert seen[1].url.path.endswith("/audio/transcriptions")
    assert b"whisper-1" in seen[1].content and b"RIFF" in seen[1].content
    assert len(seen) == 2


@pytest.mark.parametrize("sense", ["stt", "tts"])
def test_a_connection_without_credential_cannot_be_chosen(setup, monkeypatch, sense):
    client, connection, seen, _behavior, _store = setup
    monkeypatch.setattr(ProviderConnectionStore, "api_key", lambda self, connection_id: None)

    response = client.put(f"/v1/senses/{sense}", json={"target": connection, "model": "modelo"})

    assert response.status_code == 422 and seen == []
    assert client.get(f"/v1/senses/{sense}").json()["target"] == "local"


def test_going_back_to_local_never_asks_the_provider(setup):
    client, _connection, seen, behavior, _store = setup
    behavior["status"] = 500

    assert client.put("/v1/senses/tts", json={"target": "local"}).status_code == 200
    assert seen == []


# Xiaomi MiMo trae modelos de voz y de oído en su catálogo, pero la cuenta de Lucas responde 402.
def test_a_provider_that_asks_for_payment_says_so(setup):
    client, connection, _seen, behavior, _store = setup
    behavior["status"] = 402

    response = client.put("/v1/senses/tts", json={"target": connection, "model": "tts-1"})

    assert response.status_code == 422
    assert response.json()["detail"] == "openai pide saldo o un plan pago para voz (respondió 402)."
