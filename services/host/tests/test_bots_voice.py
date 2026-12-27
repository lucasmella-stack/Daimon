"""La voz de los bots: lo grabado en el teléfono, en texto, y la respuesta en voz alta."""

from __future__ import annotations

import io
import json
import wave
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import cloud_audio, recording_transcriber
from daimon_host.bots import routes as bot_routes
from daimon_host.bots.routes import build_bots_router
from daimon_host.bots.store import BotStore
from daimon_host.bots.voice import (
    MAX_AUDIO_BYTES,
    MAX_SPEECH_CHARS,
    DictationError,
    SpeechError,
    speak_for_bots,
    speakable,
    transcribe_for_bots,
)
from daimon_host.recording_transcriber import TranscriptionError


@pytest.fixture(autouse=True)
def senses(tmp_path, monkeypatch):
    path = tmp_path / "senses.json"
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(path))
    return path


class Connections:
    def __init__(self, present: bool = True) -> None:
        self.present = present

    def get(self, connection_id):
        return SimpleNamespace(id=connection_id, default_model="whisper-1") if self.present else None

    def api_key(self, connection_id):
        return "k" if self.present else None


def test_con_whisper_local_convierte_y_transcribe_acá():
    converted: list[tuple[bytes, str]] = []

    text = transcribe_for_bots(
        b"m4a",
        "nota.m4a",
        connections=None,
        convert=lambda audio, name: converted.append((audio, name)) or b"wav",
        local=lambda wav: f"oí {wav!r}",
        cloud=lambda *a, **k: pytest.fail("no tenía que ir a la nube"),
    )

    assert converted == [(b"m4a", "nota.m4a")]
    assert text == "oí b'wav'"


def test_con_un_motor_de_nube_elegido_en_stack_va_a_la_nube(senses):
    senses.write_text(json.dumps({"stt": {"target": "pc_1", "model": "whisper-1"}}), encoding="utf-8")
    sent = {}

    def cloud(connection, api_key, model, *, audio, filename, language):
        sent.update(model=model, audio=audio, filename=filename, language=language, key=api_key)
        return "hola desde la nube"

    text = transcribe_for_bots(
        b"webm",
        "nota.webm",
        connections=Connections(),
        convert=lambda audio, name: b"wav",
        local=lambda wav: pytest.fail("no tenía que ir al local"),
        cloud=cloud,
    )

    assert text == "hola desde la nube"
    assert sent == {"model": "whisper-1", "audio": b"wav", "filename": "audio.wav", "language": "es", "key": "k"}


def test_una_nube_que_ya_no_está_conectada_lo_dice(senses):
    senses.write_text(json.dumps({"stt": {"target": "pc_1", "model": "whisper-1"}}), encoding="utf-8")

    with pytest.raises(DictationError, match="ya no está conectado"):
        transcribe_for_bots(b"x", "a.m4a", connections=Connections(present=False), convert=lambda a, n: b"wav")


@pytest.mark.parametrize(
    ("audio", "kwargs", "motivo"),
    [
        (b"", {}, "no llegó audio"),
        (b"x" * (MAX_AUDIO_BYTES + 1), {}, "demasiado largo"),
        (b"x", {"convert": lambda a, n: (_ for _ in ()).throw(TranscriptionError("ffmpeg falló"))}, "ffmpeg"),
        (b"x", {"local": lambda wav: (_ for _ in ()).throw(TranscriptionError("whisper no respondió"))}, "whisper"),
    ],
)
def test_lo_que_no_se_puede_transcribir_vuelve_con_su_motivo(audio, kwargs, motivo):
    options = {"convert": lambda a, n: b"wav", "local": lambda wav: "ok", **kwargs}

    with pytest.raises(DictationError, match=motivo):
        transcribe_for_bots(audio, "a.m4a", connections=None, **options)


def test_un_error_del_proveedor_de_nube_vuelve_como_error_de_dictado(senses):
    senses.write_text(json.dumps({"stt": {"target": "pc_1", "model": "whisper-1"}}), encoding="utf-8")

    def cloud(*args, **kwargs):
        raise cloud_audio.CloudAudioError("401 del proveedor")

    with pytest.raises(DictationError, match="401"):
        transcribe_for_bots(b"x", "a.m4a", connections=Connections(), convert=lambda a, n: b"wav", cloud=cloud)


class NoMemory:
    def recall_hits(self, query, limit=5, *, private=False):
        return []

    def remember_async(self, title, content, *, scope=None):
        pass


def test_la_ruta_recibe_el_archivo_y_devuelve_el_texto(tmp_path, monkeypatch):
    seen = {}

    def fake(audio, filename, *, connections):
        seen.update(audio=audio, filename=filename)
        return "regá el ficus"

    monkeypatch.setattr(bot_routes, "transcribe_for_bots", fake)
    app = FastAPI()
    app.include_router(build_bots_router(BotStore(tmp_path / "bots.db"), connections=None, memory=NoMemory()))
    client = TestClient(app)

    ok = client.post("/v1/bots/stt", files={"file": ("nota.m4a", b"audio", "audio/mp4")})
    assert ok.status_code == 200
    assert ok.json() == {"text": "regá el ficus"}
    assert seen == {"audio": b"audio", "filename": "nota.m4a"}

    def failing(audio, filename, *, connections):
        raise DictationError("whisper no respondió")

    monkeypatch.setattr(bot_routes, "transcribe_for_bots", failing)
    bad = client.post("/v1/bots/stt", files={"file": ("nota.m4a", b"audio", "audio/mp4")})
    assert bad.status_code == 502
    assert "whisper" in bad.json()["detail"]
    assert client.post("/v1/bots/stt").status_code == 400


# --- hablar ------------------------------------------------------------------

_CLOUD_TTS = {"tts": {"target": "pc_1", "model": "tts-1", "voice": "nova"}}


def test_sin_voz_de_nube_elegida_habla_la_local():
    audio = speak_for_bots(
        "Hola.",
        private=False,
        connections=Connections(),
        local=lambda text: f"local:{text}".encode(),
        cloud=lambda *a, **k: pytest.fail("no tenía que ir a la nube"),
    )
    assert audio == b"local:Hola."


def test_con_voz_de_nube_elegida_habla_la_nube(senses):
    senses.write_text(json.dumps(_CLOUD_TTS), encoding="utf-8")
    sent = {}

    def cloud(connection, api_key, model, *, text, voice, response_format):
        sent.update(model=model, text=text, voice=voice, format=response_format)
        return iter([b"RIFF", b"..."])

    audio = speak_for_bots(
        "Regá el ficus.",
        private=False,
        connections=Connections(),
        local=lambda text: pytest.fail("no tenía que ir al local"),
        cloud=cloud,
    )

    assert audio == b"RIFF..."
    assert sent == {"model": "tts-1", "text": "Regá el ficus.", "voice": "nova", "format": "wav"}


def test_lo_dicho_en_local_lo_dice_la_voz_local_aunque_la_elegida_sea_de_nube(senses):
    senses.write_text(json.dumps(_CLOUD_TTS), encoding="utf-8")

    audio = speak_for_bots(
        "Lucas vive en la calle Tal.",
        private=True,
        connections=Connections(),
        local=lambda text: b"local",
        cloud=lambda *a, **k: pytest.fail("lo privado no sale de la máquina"),
    )
    assert audio == b"local"


def test_una_voz_de_nube_desconectada_cae_en_la_local(senses):
    senses.write_text(json.dumps(_CLOUD_TTS), encoding="utf-8")

    audio = speak_for_bots("Hola.", private=False, connections=Connections(present=False), local=lambda text: b"local")
    assert audio == b"local"


def test_un_error_del_proveedor_vuelve_como_error_de_voz(senses):
    senses.write_text(json.dumps(_CLOUD_TTS), encoding="utf-8")

    def failing(*args, **kwargs):
        raise cloud_audio.CloudAudioError("sin saldo")

    with pytest.raises(SpeechError, match="sin saldo"):
        speak_for_bots("Hola.", private=False, connections=Connections(), local=lambda text: b"", cloud=failing)


def test_lo_que_se_dice_va_sin_marcas_de_formato():
    assert speakable("**Regá** el _ficus_ hoy. Mirá [la guía](https://x.test).") == "Regá el ficus hoy. Mirá la guía."
    assert speakable("Así:\n```py\nprint(1)\n```\nListo.") == "Así: Listo."
    assert len(speakable("a" * (MAX_SPEECH_CHARS + 50))) == MAX_SPEECH_CHARS
    with pytest.raises(SpeechError):
        speak_for_bots("```\ncódigo\n```", private=True, connections=None, local=lambda text: b"")


def test_la_ruta_dice_una_respuesta_del_bot_por_su_id(tmp_path, monkeypatch):
    store = BotStore(tmp_path / "bots.db")
    bot = store.create_bot(name="Ecobot", mission="Cuidar las plantas.", eye_style="daimon", shell_color="crema")
    asked = store.add_message(bot["id"], role="user", content="¿riego?")
    reply = store.add_message(bot["id"], role="assistant", content="Sí, hoy.")
    failed = store.add_message(bot["id"], role="assistant", content="", status="failed", error="x")
    seen = {}

    def fake(text, *, private, connections):
        seen.update(text=text, private=private)
        return b"RIFFwav"

    monkeypatch.setattr(bot_routes, "speak_for_bots", fake)
    app = FastAPI()
    app.include_router(build_bots_router(store, connections=None, memory=NoMemory()))
    client = TestClient(app)
    path = f"/v1/bots/{bot['id']}/messages"

    ok = client.get(f"{path}/{reply['id']}/speech")
    assert ok.status_code == 200
    assert ok.headers["content-type"] == "audio/wav"
    assert ok.content == b"RIFFwav"
    # El bot nace en local: lo dice la voz local.
    assert seen == {"text": "Sí, hoy.", "private": True}

    assert client.get(f"{path}/{asked['id']}/speech").status_code == 404  # lo de la persona no se lee
    assert client.get(f"{path}/{failed['id']}/speech").status_code == 404
    assert client.get(f"/v1/bots/bot_otro/messages/{reply['id']}/speech").status_code == 404

    def failing(text, *, private, connections):
        raise SpeechError("la voz local no contestó")

    monkeypatch.setattr(bot_routes, "speak_for_bots", failing)
    assert client.get(f"{path}/{reply['id']}/speech").status_code == 502


# --- parciales del dictado en vivo (20/12: 33 min de audio trabaron a Whisper) ----------


def _stt_client(tmp_path):
    app = FastAPI()
    app.include_router(build_bots_router(BotStore(tmp_path / "bots.db"), connections=None, memory=NoMemory()))
    return TestClient(app)


def test_un_parcial_con_otro_en_curso_se_rechaza_sin_llegar_a_whisper(tmp_path, monkeypatch):
    import threading

    started, release = threading.Event(), threading.Event()
    calls = []

    def slow(audio, filename, *, connections):
        calls.append(audio)
        started.set()
        release.wait(5)
        return "hola"

    monkeypatch.setattr(bot_routes, "transcribe_for_bots", slow)
    client = _stt_client(tmp_path)
    first = {}
    worker = threading.Thread(
        target=lambda: first.update(
            res=client.post("/v1/bots/stt", files={"file": ("d.aac", b"uno", "audio/aac")}, data={"partial": "1"})
        )
    )
    worker.start()
    assert started.wait(5)
    second = client.post("/v1/bots/stt", files={"file": ("d.aac", b"dos", "audio/aac")}, data={"partial": "1"})
    assert second.status_code == 429
    # El texto final no espera a los parciales: se pide al cortar y tiene que llegar.
    final = client.post("/v1/bots/stt", files={"file": ("d.aac", b"fin", "audio/aac")})
    assert final.status_code == 200
    release.set()
    worker.join(5)
    assert first["res"].status_code == 200
    assert calls == [b"uno", b"fin"]
    # Terminado el primero, otro parcial vuelve a entrar.
    assert (
        client.post("/v1/bots/stt", files={"file": ("d.aac", b"tres", "audio/aac")}, data={"partial": "1"}).status_code
        == 200
    )


def test_un_parcial_demasiado_largo_no_llega_a_whisper(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(
        bot_routes, "transcribe_for_bots", lambda audio, filename, *, connections: calls.append(1) or "x"
    )
    client = _stt_client(tmp_path)
    big = b"a" * (bot_routes.PARTIAL_MAX_BYTES + 1)
    res = client.post("/v1/bots/stt", files={"file": ("d.aac", big, "audio/aac")}, data={"partial": "1"})
    assert res.status_code == 413
    assert calls == []
    # El mismo audio como texto final sí se transcribe.
    assert client.post("/v1/bots/stt", files={"file": ("d.aac", big, "audio/aac")}).status_code == 200


def _wav(seconds: float) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(16000)
        handle.writeframes(b"\0\0" * int(16000 * seconds))
    return out.getvalue()


@pytest.mark.parametrize(
    ("wav", "window"), [(_wav(1.2), "500"), (_wav(14), "764"), (_wav(40), "1500"), (b"esto no es un wav", "1500")]
)
def test_el_oido_del_telefono_procesa_lo_que_dura_la_frase(
    monkeypatch: pytest.MonkeyPatch, wav: bytes, window: str
) -> None:
    """22/12: un «hola» tardaba como 30 s de audio (3,3 s en vez de 1)."""
    sent: dict[str, str] = {}

    def post(url: str, *, files: Any, data: dict[str, str], timeout: float) -> httpx.Response:
        sent.update(data)
        return httpx.Response(200, json={"text": " hola "}, request=httpx.Request("POST", url))

    monkeypatch.setattr(recording_transcriber.httpx, "post", post)
    assert recording_transcriber.transcribe_wav(wav) == "hola"
    assert sent["audio_ctx"] == window
