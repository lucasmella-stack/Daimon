"""La voz de los bots en el teléfono: lo dicho pasa a texto, y la respuesta, a audio.

El teléfono sólo habla con el host. Whisper local corre aparte (puerto 8001) y la
transcripción de nube va por `cloud_audio`; acá se elige igual que en el escritorio,
por lo que dice Stack (`senses.sense_route("stt")`), y se convierte antes lo que
graba el teléfono (m4a en iOS y Android, webm en el navegador) al WAV que espera
Whisper. El audio se convierte en un temporal de `/tmp` y se borra enseguida: no
se guarda.

Para hablar, lo mismo al revés: la voz local (el servidor de voz, puerto 7869) o la
de nube que eligió Stack. Una respuesta de un turno local la dice siempre la voz
local: lo dicho en local no sale de la máquina, tampoco para leerlo en voz alta.
"""

from __future__ import annotations

import logging
import os
import re
from collections.abc import Callable
from typing import Any

import httpx

from .. import cloud_audio
from ..recording_transcriber import TranscriptionError, to_wav16k, transcribe_wav
from ..senses import phone_stt_route, sense_route

logger = logging.getLogger(__name__)

#: Lo más largo que se acepta grabar: unos minutos de habla en m4a.
MAX_AUDIO_BYTES = 15 * 1024 * 1024
#: Lo más largo que se dice en voz alta; el resto queda escrito en la charla.
MAX_SPEECH_CHARS = 2000
VOICE_URL = os.environ.get("DAIMON_VOICE_URL", "http://127.0.0.1:7869")
#: La voz local de los bots: la de Daimon en el escritorio (Marvin en Piper).
DEFAULT_BOT_VOICE = "marvin-piper"


class DictationError(RuntimeError):
    """No se pudo transcribir: el motor no contestó, el audio no se pudo leer, o no hay motor."""


def transcribe_for_bots(
    audio: bytes,
    filename: str,
    *,
    connections: Any,
    convert: Callable[[bytes, str], bytes] = to_wav16k,
    local: Callable[[bytes], str] = transcribe_wav,
    cloud: Callable[..., str] = cloud_audio.transcribe,
) -> str:
    """El texto de lo que se grabó en el teléfono, con el motor que eligió Stack.

    Raises:
        DictationError: Audio vacío o demasiado grande, que no se pudo convertir, o un
            motor que no contestó.
    """
    if not audio:
        raise DictationError("no llegó audio")
    if len(audio) > MAX_AUDIO_BYTES:
        raise DictationError("el audio es demasiado largo")
    try:
        wav = convert(audio, filename)
    except TranscriptionError as exc:
        # El detalle de ffmpeg queda en el log; al teléfono, en palabras.
        logger.warning("dictado: no se pudo convertir %s: %s", filename, exc)
        raise DictationError("no se pudo leer el audio grabado (ffmpeg)") from exc
    # El teléfono puede tener su propio oído; sin elegir nada, el de la PC.
    route = phone_stt_route() or sense_route("stt")
    if not route.is_cloud:
        try:
            return local(wav)
        except TranscriptionError as exc:
            raise DictationError(str(exc)) from exc
    connection = connections.get(route.target) if connections is not None else None
    api_key = connections.api_key(route.target) if connection is not None else None
    if connection is None or not api_key:
        raise DictationError("el dictado está en un motor de nube que ya no está conectado")
    try:
        return cloud(
            connection,
            api_key,
            route.model or connection.default_model,
            audio=wav,
            filename="audio.wav",
            language="es",
        )
    except cloud_audio.CloudAudioError as exc:
        raise DictationError(str(exc)) from exc


class SpeechError(RuntimeError):
    """No se pudo decir en voz alta: el servidor de voz o el proveedor no contestaron."""


def _local_speech(text: str) -> bytes:
    """El WAV de la voz local, del servidor de voz."""
    voice = os.environ.get("DAIMON_BOTS_VOICE") or DEFAULT_BOT_VOICE
    try:
        res = httpx.post(f"{VOICE_URL}/v1/tts", json={"text": text, "voice_id": voice, "language": "es"}, timeout=60.0)
        res.raise_for_status()
    except httpx.HTTPError as exc:
        raise SpeechError(f"la voz local no contestó: {exc}") from exc
    return res.content


def speakable(text: str) -> str:
    """Lo que se dice de una respuesta: sin las marcas de formato, que se leerían letra por letra."""
    clean = re.sub(r"```.*?```", " ", text, flags=re.DOTALL)  # el código no se lee en voz alta
    clean = re.sub(r"[*_#`>|~]+", "", clean)
    clean = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", clean)  # [texto](enlace) → texto
    clean = re.sub(r"\s+", " ", clean).strip()
    return clean[:MAX_SPEECH_CHARS]


def speak_for_bots(
    text: str,
    *,
    private: bool,
    connections: Any,
    local: Callable[[str], bytes] = _local_speech,
    cloud: Callable[..., Any] = cloud_audio.speech,
) -> bytes:
    """El audio (WAV) de una respuesta de bot.

    Args:
        text: Lo que se dice.
        private: La respuesta salió de un turno local: va siempre con la voz local.
        connections: Registro de conexiones (para la voz de nube elegida en Modelos).

    Raises:
        SpeechError: No hay nada para decir, o el motor no contestó.
    """
    said = speakable(text)
    if not said:
        raise SpeechError("no hay nada para decir")
    route = sense_route("tts")
    if private or not route.is_cloud:
        return local(said)
    connection = connections.get(route.target) if connections is not None else None
    api_key = connections.api_key(route.target) if connection is not None else None
    if connection is None or not api_key:
        # La voz de nube ya no está conectada: la local siempre está a mano.
        logger.warning("voz de bots: la de nube elegida no está conectada; habla la local")
        return local(said)
    try:
        chunks = cloud(
            connection,
            api_key,
            route.model or connection.default_model,
            text=said,
            voice=route.voice,
            response_format="wav",
        )
        return b"".join(chunks)
    except cloud_audio.CloudAudioError as exc:
        raise SpeechError(str(exc)) from exc
