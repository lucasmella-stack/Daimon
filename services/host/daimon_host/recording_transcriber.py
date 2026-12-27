"""Transcribe a call-recording audio file (Samsung's `.m4a` in /Call/) with the
local Whisper server.

The Android watcher uploads each new recording here; this converts it to the
16 kHz mono WAV whisper.cpp wants (via ffmpeg) and posts it to the whisper
`/inference` endpoint. Kept behind a seam (`transcribe_bytes`) so the route and
tests don't touch ffmpeg/whisper directly.
"""

from __future__ import annotations

import io
import logging
import math
import os
import shutil
import subprocess
import tempfile
import wave
from pathlib import Path

import httpx

log = logging.getLogger("daimon-host")

WHISPER_URL = os.environ.get("DAIMON_WHISPER_URL", "http://127.0.0.1:8001")


class TranscriptionError(RuntimeError):
    """Recording could not be decoded or transcribed."""


def _to_wav16k(audio: bytes, suffix: str) -> bytes:
    """Decode any ffmpeg-readable audio to 16 kHz mono 16-bit WAV."""
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise TranscriptionError("ffmpeg no está instalado")
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / f"in{suffix or '.m4a'}"
        dst = Path(tmp) / "out.wav"
        src.write_bytes(audio)
        proc = subprocess.run(  # noqa: S603 - fixed binary, temp paths
            # Sin la cabecera de la versión: el error que vuelve es sólo el motivo.
            [
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(src),
                "-ar",
                "16000",
                "-ac",
                "1",
                "-f",
                "wav",
                str(dst),
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        if proc.returncode != 0 or not dst.exists():
            raise TranscriptionError(f"ffmpeg falló: {proc.stderr.decode(errors='ignore')[:200]}")
        return dst.read_bytes()


def to_wav16k(audio: bytes, filename: str) -> bytes:
    """Lo que acepta Whisper (WAV 16 kHz mono) a partir de cualquier audio que lea ffmpeg."""
    return _to_wav16k(audio, Path(filename).suffix.lower() or ".m4a")


# Con la ventana justa de una frase corta Whisper small se pierde: con la voz del autor erraba el 57 % de las palabras
# («Daimon, qué reseña pantalla»). Con este piso, el 7 %, a 1,1 s por frase; sin tope, el 29 % y 3,4 s (17/12).
MIN_AUDIO_CTX = 500


def audio_ctx_for(seconds: float) -> int:
    """`audio_ctx` a la medida de la frase, con un piso para que las frases cortas se entiendan.

    Sin él Whisper procesa siempre 30 s: 3,3 s por frase corta en vez de 0,65 s (medido el 17/12). Por
    encima de 50 por segundo deja margen para no comerse el final.
    """
    return min(1500, max(MIN_AUDIO_CTX, math.ceil(seconds * 50) + 64))


def _wav_seconds(wav: bytes) -> float:
    """Cuánto dura un WAV; lo que no se puede leer cuenta como largo (se procesa entero)."""
    try:
        with wave.open(io.BytesIO(wav)) as handle:
            return handle.getnframes() / handle.getframerate()
    except (wave.Error, EOFError, ZeroDivisionError):
        return 30.0


def transcribe_wav(wav: bytes, language: str = "es") -> str:
    """El texto de un WAV ya convertido, por el whisper.cpp local."""
    data = {"response_format": "json", "temperature": "0.0", "language": language}
    data["audio_ctx"] = str(audio_ctx_for(_wav_seconds(wav)))
    try:
        res = httpx.post(
            f"{WHISPER_URL}/inference",
            files={"file": ("audio.wav", wav, "audio/wav")},
            data=data,
            timeout=300.0,
        )
        res.raise_for_status()
    except httpx.HTTPError as exc:
        raise TranscriptionError(f"whisper no respondió: {exc}") from exc
    return str(res.json().get("text", "")).strip()


async def transcribe_wav_async(
    wav: bytes, language: str = "es", timeout: float = 30.0, url: str | None = None, audio_ctx: int | None = None
) -> str:
    """El texto de un WAV ya convertido, por el whisper.cpp local (versión async del host)."""
    base = (url or WHISPER_URL).rstrip("/")
    data = {"response_format": "json", "temperature": "0.0", "language": language}
    if audio_ctx:
        data["audio_ctx"] = str(audio_ctx)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            res = await client.post(
                f"{base}/inference",
                files={"file": ("audio.wav", wav, "audio/wav")},
                data=data,
            )
            res.raise_for_status()
    except httpx.HTTPError as exc:
        # Un tiempo vencido no trae mensaje: sin el tipo, el aviso decía «whisper no respondió: » y nada más.
        raise TranscriptionError(f"whisper no respondió: {type(exc).__name__} {exc}".strip()) from exc
    try:
        return str(res.json().get("text", "")).strip()
    except ValueError as exc:
        raise TranscriptionError("whisper devolvió algo ilegible") from exc


def transcribe_bytes(audio: bytes, filename: str = "recording.m4a", language: str = "es") -> str:
    """Full transcript text of a recording, via ffmpeg → whisper.cpp /inference."""
    return transcribe_wav(to_wav16k(audio, filename), language)
