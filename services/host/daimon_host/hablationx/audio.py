"""Oído en vivo de Hablationx: VAD simple + transcripción parcial con Whisper local.

El navegador (o quien llame a la API) manda trozos de PCM 16 kHz mono por `POST .../audio`.
Acá se detecta voz por energía, se transcriben parciales cada ~0.5 s con el `whisper-server`
que Daimon ya tiene en :8001 y, cuando hay silencio, se emite el texto final como si la persona
lo hubiera escrito. Así se puede interrumpir hablando, igual que en Hablationx, sin sumar
dependencias al host (`numpy` ya está; Whisper se llama por HTTP).
"""

from __future__ import annotations

import asyncio
import contextlib
import io
import logging
import math
import re
import time
import wave
from collections import deque
from collections.abc import Awaitable, Callable
from typing import Any

from ..recording_transcriber import TranscriptionError, audio_ctx_for, transcribe_wav_async

logger = logging.getLogger("daimon-host.hablationx")


class Transcriber:
    async def transcribe(self, pcm: bytes, sample_rate: int = 16000) -> str:  # pragma: no cover - protocolo
        raise NotImplementedError


def pcm_to_wav(pcm: bytes, sample_rate: int = 16000) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(pcm)
    return buffer.getvalue()


class WhisperTranscriber(Transcriber):
    """Manda un WAV al `whisper-server` local (mismo cliente async que `recording_transcriber`)."""

    def __init__(self, url: str | None = None, language: str = "es", timeout: float = 30.0) -> None:
        self.url = url
        self.language = language
        self.timeout = timeout

    async def transcribe(self, pcm: bytes, sample_rate: int = 16000) -> str:
        wav = pcm_to_wav(pcm, sample_rate)
        try:
            return await transcribe_wav_async(
                wav,
                language=self.language,
                timeout=self.timeout,
                url=self.url,
                audio_ctx=audio_ctx_for(len(pcm) / (2 * sample_rate)),
            )
        except TranscriptionError as exc:
            logger.warning("hablationx: falló Whisper: %s", exc)
            return ""


class EmptyTranscriber(Transcriber):
    """Sin Whisper disponible: no inventa texto; el VAD sigue funcionando para probar el flujo."""

    async def transcribe(self, pcm: bytes, sample_rate: int = 16000) -> str:
        return ""


def _rms(pcm: bytes) -> float:
    if not pcm:
        return 0.0
    try:
        import numpy as np

        samples = np.frombuffer(pcm[: len(pcm) - (len(pcm) % 2)], dtype=np.int16).astype("float32")
        if samples.size == 0:
            return 0.0
        return float(np.sqrt(np.mean(samples * samples)) / 32768.0)
    except Exception:  # noqa: BLE001 - sin numpy, RMS a mano
        count = len(pcm) // 2
        if count == 0:
            return 0.0
        total = 0.0
        for i in range(0, count * 2, 2):
            value = int.from_bytes(pcm[i : i + 2], "little", signed=True) / 32768.0
            total += value * value
        return math.sqrt(total / count)


# Qué cuenta como habla y no como ruido (medido el 17/12 con la voz del autor y el ruido de su escritorio: 21 de 25
# tramos eran golpes y zumbidos, con la energía en los graves). Un cuadro es habla si tiene nivel, la mayor parte
# de su energía en la banda de la voz y un tono (autocorrelación con pico entre 70 y 400 Hz).
SPEECH_FRAME = 512
SPEECH_HOP = 320
SPEECH_BAND_HZ = (300.0, 3400.0)
SPEECH_BAND_MIN = 0.45
SPEECH_PITCH_HZ = (70.0, 400.0)
SPEECH_PERIODIC_MIN = 0.45


def speech_seconds(pcm: bytes, sample_rate: int = 16000, threshold: float = 0.012) -> float:
    """Cuántos segundos de este PCM16 tienen forma de habla. Sin numpy, cuenta todo lo que tenga nivel."""
    try:
        import numpy as np
    except ImportError:  # pragma: no cover - el host trae numpy
        return len(pcm) / (2 * sample_rate) if _rms(pcm) >= threshold else 0.0
    samples = np.frombuffer(pcm[: len(pcm) - (len(pcm) % 2)], dtype=np.int16).astype("float32") / 32768.0
    if samples.size < SPEECH_FRAME:
        return 0.0
    starts = range(0, samples.size - SPEECH_FRAME + 1, SPEECH_HOP)
    frames = np.stack([samples[i : i + SPEECH_FRAME] for i in starts])
    loud = np.sqrt(np.mean(frames * frames, axis=1)) >= threshold
    if not loud.any():
        return 0.0
    frames = frames[loud]
    power = np.abs(np.fft.rfft(frames * np.hanning(SPEECH_FRAME), axis=1)) ** 2
    freqs = np.fft.rfftfreq(SPEECH_FRAME, 1 / sample_rate)
    in_band = (freqs >= SPEECH_BAND_HZ[0]) & (freqs <= SPEECH_BAND_HZ[1])
    band = power[:, in_band].sum(axis=1) / (power.sum(axis=1) + 1e-12)
    centered = frames - frames.mean(axis=1, keepdims=True)
    spectrum = np.abs(np.fft.rfft(centered, n=2 * SPEECH_FRAME, axis=1)) ** 2
    autocorr = np.fft.irfft(spectrum, axis=1)[:, :SPEECH_FRAME]
    low_lag = int(sample_rate / SPEECH_PITCH_HZ[1])
    high_lag = int(sample_rate / SPEECH_PITCH_HZ[0])
    periodic = autocorr[:, low_lag:high_lag].max(axis=1) / (autocorr[:, 0] + 1e-12)
    speechy = (band >= SPEECH_BAND_MIN) & (periodic >= SPEECH_PERIODIC_MIN)
    return float(speechy.sum()) * SPEECH_HOP / sample_rate


EventSink = Callable[[dict[str, Any]], Awaitable[None]]
Clock = Callable[[], float]


# El umbral se ajusta al micrófono: con el del sistema al 16 % el ruido daba 0,0032 y su voz
# entre 0,005 y 0,014; el umbral fijo de 0,012 no la oía nunca. Se toma el piso de ruido de los últimos ~5 s sin
# voz y el umbral queda en 1,6 veces ese piso, sin bajar de 0,0045 (ahí el ruido empieza a parecer voz, medido
# con su grabación) ni subir del fijo: en un cuarto ruidoso o con el micrófono alto queda como estaba.
NOISE_WINDOW = 20
NOISE_WINDOW_MIN = 4
NOISE_FACTOR = 1.6
ADAPTIVE_FLOOR = 0.0045
# Desde qué nivel un sonido es fuerte y se le exige forma de voz: la voz del autor con el micrófono al 16 % llega a
# 0,014 de pico; los golpes y zumbidos que el filtro sacaba el 17/12 van muy por arriba.
LOUD_SOUND = 0.03


# Un golpe suave pasa el umbral apenas un par de cuadros (0,04 s medidos) y Whisper lo «oye» como una despedida de
# subtítulos que el filtro de alucinaciones no siempre caza (20/12: «¡Adiós!», «¡Muchas gracias!»). La voz más
# baja de Lucas que dijo algo estuvo más tiempo arriba; las despedidas no son pedidos a Hablationx.
BRIEF_SOUND_S = 0.1
_FAREWELLS = re.compile(r"^\W*(?:muchas\s+)?(?:gracias|adi[oó]s|chau)\W*$", re.IGNORECASE)


def loud_seconds(pcm: bytes, threshold: float, sample_rate: int = 16000) -> float:
    """Cuánto de este PCM16 estuvo sobre el umbral, en cuadros de 20 ms."""
    import numpy as np

    frame = sample_rate // 50
    samples = np.frombuffer(pcm[: len(pcm) - (len(pcm) % 2)], dtype=np.int16).astype("float32") / 32768.0
    usable = samples.size // frame * frame
    if usable == 0:
        return 0.0
    rms = np.sqrt(np.mean(samples[:usable].reshape(-1, frame) ** 2, axis=1))
    return float((rms >= threshold).sum()) * frame / sample_rate


class StreamingEar:
    """Detecta voz y transcribe en vivo; emite `heard.partial` y `heard`."""

    def __init__(
        self,
        transcriber: Transcriber | None = None,
        *,
        emit: EventSink | None = None,
        sample_rate: int = 16000,
        threshold: float = 0.012,
        silence_s: float = 0.65,
        partial_interval_s: float | None = 0.5,
        min_speech_s: float = 0.18,
        min_voiced_s: float = 0.08,
        max_utterance_s: float = 20.0,
        clock: Clock = time.monotonic,
    ) -> None:
        self.transcriber = transcriber or WhisperTranscriber()
        self._emit_cb = emit
        self.sample_rate = sample_rate
        self.threshold = threshold
        self.silence_s = silence_s
        self.partial_interval_s = partial_interval_s
        self.min_speech_s = min_speech_s
        # Segundos con forma de habla que necesita una frase para ir a Whisper: el ruido no pasa de 0,04 y un
        # «Cortá» sintético llega a 0,10 (medido el 17/12).
        self.min_voiced_s = min_voiced_s
        self._voiced_s = 0.0
        self.max_utterance_s = max_utterance_s
        self._clock = clock
        self._active = False
        self._buffer = bytearray()
        self._preroll: deque[bytes] = deque(maxlen=6)
        self._started_at = 0.0
        self._last_voice_at = 0.0
        self._last_partial_at = 0.0
        self._last_partial_text = ""
        self._partial_task: asyncio.Task[Any] | None = None
        self._tasks: set[asyncio.Task[Any]] = set()
        self._generation = 0
        self._whisper_turn = asyncio.Lock()
        self._remainder = b""
        self._max_buffer_bytes = int(max_utterance_s * sample_rate * 2)
        self._noise: deque[float] = deque(maxlen=NOISE_WINDOW)
        self._peak = 0.0

    @property
    def needs_speech_shape(self) -> bool:
        """Si a lo que se está oyendo se le exige forma de voz. Lo que suena bajo, bajo `LOUD_SOUND`, queda apenas
        sobre el ruido y el filtro no lo distingue: tres frases de Lucas con el micrófono al 16 % dieron 0,00 s y se
        tiraron (19/12). Eso lo decide Whisper, como en el dictado de la caja. Lo fuerte (un zumbido, un golpe)
        sigue necesitando forma de voz."""
        return self._peak >= LOUD_SOUND

    @property
    def effective_threshold(self) -> float:
        """El umbral para este micrófono: el fijo, o menos si el piso de ruido muestra que el micrófono está bajo."""
        if len(self._noise) < NOISE_WINDOW_MIN:
            return self.threshold
        floor = sorted(self._noise)[len(self._noise) // 2]
        return min(self.threshold, max(ADAPTIVE_FLOOR, floor * NOISE_FACTOR))

    def reset(self) -> None:
        self._generation += 1
        self._active = False
        self._voiced_s = 0.0
        self._buffer.clear()
        self._preroll.clear()
        self._last_partial_text = ""
        self._remainder = b""
        self._partial_task = None
        for task in list(self._tasks):
            task.cancel()

    async def emit(self, event: dict[str, Any]) -> None:
        if self._emit_cb is not None:
            await self._emit_cb(event)

    def _duration(self, ts: float) -> float:
        return ts - self._started_at

    def _spawn(self, coro: Awaitable[Any]) -> asyncio.Task[Any]:
        task = asyncio.ensure_future(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    async def feed(self, pcm: bytes, *, sample_rate: int | None = None, ts: float | None = None) -> bool:
        """Recibe un trozo PCM16 mono. Devuelve True si sigue habiendo voz activa."""
        if sample_rate and sample_rate != self.sample_rate:
            self.sample_rate = sample_rate
            self.reset()
        now = self._clock() if ts is None else ts
        data = self._remainder + pcm
        if len(data) % 2:
            self._remainder = data[-1:]
            data = data[:-1]
        else:
            self._remainder = b""
        if not data:
            return self._active
        threshold = self.effective_threshold
        level = _rms(data)
        voiced = level >= threshold
        if not voiced and not self._active:
            self._noise.append(level)
        if voiced:
            if not self._active:
                self._peak = 0.0
                self._active = True
                self._buffer = bytearray(b"".join(self._preroll))
                self._started_at = now - (len(self._buffer) / (2 * self.sample_rate))
                self._last_partial_at = now
                self._last_partial_text = ""
                self._voiced_s = speech_seconds(self._buffer, self.sample_rate, threshold)
                await self.emit({"kind": "listening", "active": True})
            self._buffer.extend(data)
            self._peak = max(self._peak, level)
            self._voiced_s += speech_seconds(data, self.sample_rate, threshold)
            self._last_voice_at = now
        elif self._active:
            self._buffer.extend(data)
            self._preroll.append(data)
            silent_for = now - self._last_voice_at
            if silent_for >= self.silence_s:
                await self._finish(now)
                return self._active
        if not self._active:
            self._preroll.append(data)
            return self._active
        duration = self._duration(now)
        if duration >= self.max_utterance_s or len(self._buffer) >= self._max_buffer_bytes:
            await self._finish(now)
            return self._active
        partial_running = self._partial_task is not None and not self._partial_task.done()
        wants_partial = self.partial_interval_s is not None and now - self._last_partial_at >= self.partial_interval_s
        sounds_like_speech = self._voiced_s >= self.min_voiced_s or not self.needs_speech_shape
        if wants_partial and duration >= 0.3 and not partial_running and sounds_like_speech:
            self._last_partial_at = now
            snapshot = bytes(self._buffer)
            generation = self._generation
            task = self._spawn(self._transcribe(snapshot, final=False, end_ts=now, generation=generation))
            self._partial_task = task

            def _clear_partial(done: asyncio.Task[Any]) -> None:
                if self._partial_task is done:
                    self._partial_task = None

            task.add_done_callback(_clear_partial)
        return self._active

    async def _transcribe(
        self, pcm: bytes, *, final: bool, end_ts: float, generation: int, brief: bool = False
    ) -> None:
        try:
            # De a una: Whisper en la CPU no cancela lo que ya empezó, y en paralelo se apilaban (17/12).
            async with self._whisper_turn:
                text = (await self.transcriber.transcribe(pcm, self.sample_rate)).strip()
        except Exception as exc:  # noqa: BLE001 - un fallo de Whisper no corta la escucha
            logger.warning("hablationx: falló la transcripción: %s", exc)
            text = ""
        # Un parcial viejo se tira; un final, no: que otra frase termine mientras Whisper trabaja no la borra.
        if not text or (not final and generation != self._generation):
            return
        if brief and _FAREWELLS.match(text):
            logger.warning(
                "hablationx: descarto un golpe que Whisper oyó como despedida (%d palabras)", len(text.split())
            )
            return
        if final:
            await self.emit({"kind": "heard", "text": text, "final": True, "ts": end_ts})
        elif text != self._last_partial_text:
            self._last_partial_text = text
            await self.emit({"kind": "heard.partial", "text": text, "final": False, "ts": end_ts})

    async def _finish(self, now: float) -> None:
        pcm = bytes(self._buffer)
        duration = len(pcm) / (2 * self.sample_rate)
        voiced_s = self._voiced_s
        self._active = False
        self._voiced_s = 0.0
        self._buffer = bytearray()
        self._preroll.clear()
        partial = self._partial_task
        self._partial_task = None
        if partial is not None and not partial.done():
            partial.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await partial
        self._generation += 1
        await self.emit({"kind": "listening", "active": False})
        if duration < self.min_speech_s or (self.needs_speech_shape and voiced_s < self.min_voiced_s):
            if duration >= self.min_speech_s:
                # Sin el texto: sólo cuánto duró y por qué no fue a Whisper, para ver si el filtro se come la voz.
                logger.warning(
                    "hablationx: descarto %.1f s de sonido: %.2f s con forma de voz (pide %.2f), umbral %.4f",
                    duration,
                    voiced_s,
                    self.min_voiced_s,
                    self.effective_threshold,
                )
            return
        brief = loud_seconds(pcm, self.effective_threshold, self.sample_rate) < BRIEF_SOUND_S
        self._spawn(self._transcribe(pcm, final=True, end_ts=now, generation=self._generation, brief=brief))

    async def drain(self) -> None:
        """Espera las transcripciones lanzadas (útil en tests y al cerrar la sesión)."""
        while self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)
