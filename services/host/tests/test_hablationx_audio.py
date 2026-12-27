"""Oído en vivo: VAD por energía, parciales y texto final con un transcritor de mentira."""

from __future__ import annotations

import asyncio
import math
import struct

from daimon_host.hablationx.audio import StreamingEar


class FakeTranscriber:
    def __init__(self, answers: list[str] | None = None) -> None:
        self.answers = answers or []
        self.calls: list[tuple[int, int]] = []

    async def transcribe(self, pcm: bytes, sample_rate: int = 16000) -> str:
        self.calls.append((len(pcm), sample_rate))
        if self.answers:
            return self.answers.pop(0)
        return f"texto de {len(pcm)} bytes"


def _tone(seconds: float, rate: int, partials: list[tuple[float, float]]) -> bytes:
    count = int(seconds * rate)
    samples = (sum(amp * math.sin(2 * math.pi * freq * i / rate) for freq, amp in partials) for i in range(count))
    return b"".join(struct.pack("<h", max(-32767, min(32767, int(value)))) for value in samples)


def loud(seconds: float = 0.1, rate: int = 16000) -> bytes:
    """Una vocal de mentira: fundamental de 150 Hz y armónicos reforzados donde están los formantes (300–3000 Hz)."""
    return _tone(seconds, rate, [(150 * k, 3000 if 300 <= 150 * k <= 3000 else 800) for k in range(1, 24)])


def hum(seconds: float = 0.1, rate: int = 16000) -> bytes:
    """Ruido de la compu sobre el micrófono: un zumbido grave y fuerte, sin nada en la banda de la voz."""
    return _tone(seconds, rate, [(60, 12000), (120, 6000)])


def silent(seconds: float = 0.1, rate: int = 16000) -> bytes:
    return b"\x00\x00" * int(seconds * rate)


def test_hay_parcial_mientras_habla_y_final_cuando_se_calla():
    events: list[dict] = []

    async def emit(event):
        events.append(event)

    transcriber = FakeTranscriber(["hola", "hola cómo estás"])
    ear = StreamingEar(transcriber, emit=emit, silence_s=0.35)

    async def scenario():
        await ear.feed(loud(0.2), ts=0.0)
        await ear.drain()
        await ear.feed(loud(0.1), ts=0.4)
        await ear.drain()
        await ear.feed(loud(0.1), ts=0.6)
        await ear.drain()
        await ear.feed(silent(0.1), ts=0.8)
        await ear.feed(silent(0.1), ts=1.0)
        await ear.drain()

    asyncio.run(scenario())
    kinds = [e["kind"] for e in events]
    assert "listening" in kinds
    partials = [e for e in events if e["kind"] == "heard.partial"]
    finals = [e for e in events if e["kind"] == "heard"]
    assert partials and partials[0]["text"] == "hola"
    assert finals and finals[-1]["text"] == "hola cómo estás" and finals[-1]["final"] is True
    assert len(transcriber.calls) >= 2


def test_silencio_solo_no_transcribe_nada():
    events: list[dict] = []

    async def emit(event):
        events.append(event)

    ear = StreamingEar(FakeTranscriber(), emit=emit)
    asyncio.run(ear.feed(silent(1.0), ts=0.0))
    asyncio.run(ear.drain())
    assert not any(e["kind"] in ("heard", "heard.partial") for e in events)


class SlowPartialTranscriber:
    def __init__(self) -> None:
        self.calls = 0

    async def transcribe(self, pcm: bytes, sample_rate: int = 16000) -> str:
        self.calls += 1
        if self.calls == 1:
            await asyncio.sleep(0.15)  # parcial viejo: si no se cancela, llega tarde
            return "parcial viejo"
        return "texto final"


def test_el_final_cancela_el_parcial_y_no_queda_un_parcial_tardio():
    events: list[dict] = []

    async def emit(event):
        events.append(event)

    ear = StreamingEar(SlowPartialTranscriber(), emit=emit, silence_s=0.35)

    async def scenario():
        await ear.feed(loud(0.2), ts=0.0)
        await ear.feed(loud(0.1), ts=0.6)  # dispara parcial (0.6s desde el arranque, > 0.5s)
        await asyncio.sleep(0)
        await ear.feed(silent(0.1), ts=0.8)
        await ear.feed(silent(0.1), ts=1.0)  # silencio suficiente: final
        await ear.drain()
        await asyncio.sleep(0.25)

    asyncio.run(scenario())
    kinds = [e["kind"] for e in events if e["kind"] in ("heard", "heard.partial")]
    assert kinds == ["heard"], f"no debería quedar parcial viejo: {events}"


def test_reset_descarta_parcial_en_vuelo():
    events: list[dict] = []

    async def emit(event):
        events.append(event)

    ear = StreamingEar(SlowPartialTranscriber(), emit=emit, silence_s=0.5)

    async def scenario():
        await ear.feed(loud(0.2), ts=0.0)
        await ear.feed(loud(0.1), ts=0.6)
        await asyncio.sleep(0)
        ear.reset()
        await ear.drain()
        await asyncio.sleep(0.25)

    asyncio.run(scenario())
    assert not any(e["kind"] in ("heard", "heard.partial") for e in events)


class FailingTranscriber:
    async def transcribe(self, pcm: bytes, sample_rate: int = 16000) -> str:
        raise RuntimeError("whisper caído")


def test_transcriptor_que_falla_no_tumba_el_oido():
    events: list[dict] = []

    async def emit(event):
        events.append(event)

    ear = StreamingEar(FailingTranscriber(), emit=emit, silence_s=0.35)

    async def scenario():
        await ear.feed(loud(0.2), ts=0.0)
        await ear.feed(silent(0.1), ts=0.4)
        await ear.feed(silent(0.1), ts=0.6)
        await ear.drain()

    asyncio.run(scenario())
    assert not any(e["kind"] == "heard" for e in events)
    assert any(e["kind"] == "listening" for e in events)


def test_tope_de_buffer_corta_una_utterancia_larga():
    events: list[dict] = []

    async def emit(event):
        events.append(event)

    ear = StreamingEar(FakeTranscriber(["final"]), emit=emit, max_utterance_s=0.2)

    async def scenario():
        await ear.feed(loud(0.1), ts=0.0)
        await ear.feed(loud(0.1), ts=0.0)
        await ear.drain()

    asyncio.run(scenario())
    finals = [e for e in events if e["kind"] == "heard"]
    assert len(finals) == 1 and finals[0]["text"] == "final"


# 17/12, en la app del autor: hablaba y no pasaba nada. Cada medio segundo el oído pedía un parcial de toda la
# frase; Whisper small en la CPU tarda más que eso, los pedidos se apilaron (541 % de CPU) y vencían todos.
# Hablationx no muestra parciales: sin ellos hay una sola transcripción por frase.
def test_sin_parciales_hay_una_sola_transcripcion_por_frase():
    events: list[dict] = []

    async def emit(event):
        events.append(event)

    transcriber = FakeTranscriber(["qué hora es"])
    ear = StreamingEar(transcriber, emit=emit, silence_s=0.35, partial_interval_s=None)

    async def scenario():
        for i in range(10):
            await ear.feed(loud(0.25), ts=i * 0.25)
            await ear.drain()
        await ear.feed(silent(0.25), ts=2.6)
        await ear.feed(silent(0.25), ts=3.0)
        await ear.drain()

    asyncio.run(scenario())
    assert len(transcriber.calls) == 1
    assert [e["text"] for e in events if e["kind"] == "heard"] == ["qué hora es"]
    assert not [e for e in events if e["kind"] == "heard.partial"]


def test_las_transcripciones_van_de_a_una():
    class Slow(FakeTranscriber):
        def __init__(self):
            super().__init__()
            self.running = 0
            self.most = 0

        async def transcribe(self, pcm, sample_rate=16000):
            self.running += 1
            self.most = max(self.most, self.running)
            await asyncio.sleep(0.05)
            self.running -= 1
            return await super().transcribe(pcm, sample_rate)

    async def emit(_event):
        return None

    transcriber = Slow()
    ear = StreamingEar(transcriber, emit=emit, silence_s=0.2, partial_interval_s=None)

    async def scenario():
        # Dos frases seguidas: la segunda termina mientras Whisper sigue con la primera.
        await ear.feed(loud(0.5), ts=0.0)
        await ear.feed(silent(0.1), ts=0.8)
        await ear.feed(loud(0.5), ts=0.9)
        await ear.feed(silent(0.1), ts=1.6)
        await ear.drain()

    asyncio.run(scenario())
    assert len(transcriber.calls) == 2 and transcriber.most == 1


def test_whisper_recibe_audio_ctx_a_la_medida_de_la_frase(monkeypatch):
    from daimon_host.hablationx import audio

    seen: dict = {}

    async def fake(wav, **kwargs):
        seen.update(kwargs)
        return "hola"

    monkeypatch.setattr(audio, "transcribe_wav_async", fake)
    text = asyncio.run(audio.WhisperTranscriber().transcribe(silent(2.0)))
    # Sin audio_ctx Whisper procesa siempre 30 s: 3,3 s por frase en vez de 0,65 s (medido el 17/12).
    assert text == "hola" and seen["audio_ctx"] == 500


# 17/12, con la voz del autor grabada en su micrófono: de 25 tramos que cortaba el detector, 21 eran ruido (golpes,
# el ventilador) y Whisper los volvía frases: «¡Para!» cerraba la sesión y «¡Abrí!» era un pedido.
def test_el_ruido_grave_no_llega_a_whisper():
    events: list[dict] = []

    async def emit(event):
        events.append(event)

    transcriber = FakeTranscriber()
    ear = StreamingEar(transcriber, emit=emit, silence_s=0.2)

    async def scenario():
        for k in range(8):
            await ear.feed(hum(0.125), ts=k * 0.125)
        for k in range(4):
            await ear.feed(silent(0.125), ts=1.0 + k * 0.125)
        await ear.drain()

    asyncio.run(scenario())
    assert transcriber.calls == []
    assert not [e for e in events if e["kind"] in ("heard", "heard.partial")]


def test_la_voz_sigue_llegando_a_whisper():
    events: list[dict] = []

    async def emit(event):
        events.append(event)

    ear = StreamingEar(FakeTranscriber(["cortá"]), emit=emit, silence_s=0.2, partial_interval_s=None)

    async def scenario():
        # Una orden corta, como «Cortá»: unos 0,4 s de voz.
        for k in range(3):
            await ear.feed(loud(0.125), ts=k * 0.125)
        for k in range(4):
            await ear.feed(silent(0.125), ts=0.375 + k * 0.125)
        await ear.drain()

    asyncio.run(scenario())
    assert [e["text"] for e in events if e["kind"] == "heard"] == ["cortá"]


# 17/12: una frase se tiraba si otra terminaba mientras Whisper todavía la transcribía (con ruido de fondo pasa
# todo el tiempo): la persona hablaba y Daimon no se enteraba.
def test_una_frase_no_se_pierde_si_otra_termina_mientras_se_transcribe():
    class Slow(FakeTranscriber):
        async def transcribe(self, pcm, sample_rate=16000):
            await asyncio.sleep(0.05)
            return await super().transcribe(pcm, sample_rate)

    events: list[dict] = []

    async def emit(event):
        events.append(event)

    ear = StreamingEar(Slow(["abrí el navegador", "buscá el clima"]), emit=emit, silence_s=0.2, partial_interval_s=None)

    async def scenario():
        await ear.feed(loud(0.5), ts=0.0)
        await ear.feed(silent(0.1), ts=0.8)
        await ear.feed(loud(0.5), ts=0.9)
        await ear.feed(silent(0.1), ts=1.6)
        await ear.drain()

    asyncio.run(scenario())
    assert [e["text"] for e in events if e["kind"] == "heard"] == ["abrí el navegador", "buscá el clima"]


# 17/12, medido con la voz del autor: con `audio_ctx` a la medida exacta de la frase Whisper small erraba el 57 % de
# las palabras («Daimon, qué reseña pantalla»); con un piso de 500, el 7 % y 1,1 s por frase.
def test_audio_ctx_tiene_un_piso_para_no_romper_frases_cortas(monkeypatch):
    from daimon_host.hablationx import audio

    seen: list[int] = []

    async def fake(wav, **kwargs):
        seen.append(kwargs["audio_ctx"])
        return "hola"

    monkeypatch.setattr(audio, "transcribe_wav_async", fake)
    asyncio.run(audio.WhisperTranscriber().transcribe(silent(2.0)))
    asyncio.run(audio.WhisperTranscriber().transcribe(silent(12.0)))
    assert seen == [500, 12 * 50 + 64]


# Lucas, 19/12: con el micrófono del sistema al 16 % (-48 dB) Hablationx no lo oía nunca: el ruido del cuarto
# daba 0,0032 de nivel y su voz entre 0,005 y 0,014, bajo el umbral fijo de 0,012 («no pasó nada»). El dictado
# de la caja sí andaba. El umbral se ajusta solo al piso de ruido del micrófono, sin tocar el volumen.
def _scaled(pcm: bytes, rms: float) -> bytes:
    import numpy as np

    samples = np.frombuffer(pcm, dtype=np.int16).astype("float64")
    current = float(np.sqrt(np.mean(samples * samples)))
    return np.clip(samples * (rms * 32768.0 / current), -32767, 32767).astype(np.int16).tobytes()


def _noise(seconds: float, rms: float, seed: int, rate: int = 16000) -> bytes:
    import numpy as np

    samples = np.random.default_rng(seed).normal(0.0, rms * 32768.0, int(seconds * rate))
    return np.clip(samples, -32767, 32767).astype(np.int16).tobytes()


def _feed_chunks(ear: StreamingEar, chunks: list[bytes], start: float = 0.0) -> float:
    async def scenario() -> float:
        ts = start
        for chunk in chunks:
            await ear.feed(chunk, ts=ts)
            ts += len(chunk) / 32000
            await ear.drain()
        return ts

    return asyncio.run(scenario())


def test_con_el_microfono_bajo_igual_oye_la_voz():
    events: list[dict] = []

    async def emit(event):
        events.append(event)

    transcriber = FakeTranscriber(["entrá a youtube"] * 6)
    ear = StreamingEar(transcriber, emit=emit)
    room = [_noise(0.25, 0.0032, seed) for seed in range(12)]
    voice = [_scaled(loud(0.25), 0.007) for _ in range(5)]
    quiet_after = [_noise(0.25, 0.0032, 100 + seed) for seed in range(6)]
    _feed_chunks(ear, room + voice + quiet_after)
    finals = [e for e in events if e["kind"] == "heard"]
    assert finals and finals[-1]["text"] == "entrá a youtube"


def test_el_ruido_del_cuarto_solo_nunca_va_a_whisper():
    transcriber = FakeTranscriber()
    ear = StreamingEar(transcriber)
    _feed_chunks(ear, [_noise(0.25, 0.0032, seed) for seed in range(40)])
    assert transcriber.calls == []


def test_en_un_cuarto_ruidoso_el_umbral_no_baja():
    ear = StreamingEar(FakeTranscriber())
    _feed_chunks(ear, [_noise(0.25, 0.02, seed) for seed in range(12)])
    assert ear.effective_threshold == ear.threshold
    quiet = StreamingEar(FakeTranscriber())
    _feed_chunks(quiet, [_noise(0.25, 0.0032, seed) for seed in range(12)])
    assert 0.0045 <= quiet.effective_threshold < 0.006


# Lucas, 19/12, con el umbral ya ajustado: tres frases suyas de 2,6 a 4,1 s llegaron con nivel pero con 0,00 s
# de «forma de voz» y se descartaron. Con el micrófono tan bajo la voz queda apenas sobre el ruido y el filtro
# de forma (pensado para el umbral fijo) no la distingue: ahí decide Whisper, como en el dictado de la caja.
def test_con_el_microfono_bajo_no_se_exige_la_forma_de_voz():
    events: list[dict] = []

    async def emit(event):
        events.append(event)

    transcriber = FakeTranscriber(["entrá a youtube"] * 6)
    ear = StreamingEar(transcriber, emit=emit, partial_interval_s=None)
    room = [_noise(0.25, 0.0032, seed) for seed in range(12)]
    murmur = [_noise(0.25, 0.007, 200 + seed) for seed in range(6)]  # nivel de voz, sin forma de voz
    after = [_noise(0.25, 0.0032, 300 + seed) for seed in range(6)]
    _feed_chunks(ear, room + murmur + after)
    assert transcriber.calls, "con el micrófono bajo lo que tiene nivel va a Whisper"


def test_con_el_microfono_normal_el_zumbido_sigue_sin_ir_a_whisper():
    transcriber = FakeTranscriber()
    ear = StreamingEar(transcriber, partial_interval_s=None)
    _feed_chunks(ear, [silent(0.25)] * 8 + [hum(0.25)] * 6 + [silent(0.25)] * 6)
    assert transcriber.calls == []


def test_una_voz_baja_con_picos_sobre_el_umbral_fijo_igual_va_a_whisper():
    transcriber = FakeTranscriber(["entrá a youtube"] * 6)
    ear = StreamingEar(transcriber, partial_interval_s=None)
    room = [_noise(0.25, 0.0032, seed) for seed in range(12)]
    murmur = [_noise(0.25, 0.007, 400), _noise(0.25, 0.014, 401), _noise(0.25, 0.008, 402)]
    after = [_noise(0.25, 0.0032, 500 + seed) for seed in range(6)]
    _feed_chunks(ear, room + murmur + after)
    assert transcriber.calls


def _knock(rms_peak: float, seed: int, rate: int = 16000) -> bytes:
    """Un golpe suave en la mesa: un impulso grave que se apaga en ~20 ms, sobre el ruido del cuarto."""
    import numpy as np

    rng = np.random.default_rng(seed)
    t = np.arange(int(0.25 * rate)) / rate
    burst = rms_peak * np.exp(-t / 0.02) * (np.sin(2 * np.pi * 120 * t) + 0.5 * rng.standard_normal(t.size))
    room = 0.0032 * rng.standard_normal(t.size)
    return (np.clip(burst + room, -1, 1) * 32767).astype(np.int16).tobytes()


# 20/12: con el micrófono bajo no se exige forma de voz, y un golpe suave llegaba a Whisper, que inventa «¡Adiós!»
# o «¡Muchas gracias!» (medido: 12 golpes sintéticos, 4 pasaban el filtro de alucinaciones). Un sonido que estuvo
# sobre el umbral menos de 0,1 s y sólo «dice» una despedida es un golpe.
def _heard_after(sound: list[bytes], answer: str) -> list[dict]:
    events: list[dict] = []

    async def emit(event):
        events.append(event)

    ear = StreamingEar(FakeTranscriber([answer] * 6), emit=emit, partial_interval_s=None)
    room = [_noise(0.25, 0.0032, seed) for seed in range(12)]
    after = [_noise(0.25, 0.0032, 600 + seed) for seed in range(6)]
    _feed_chunks(ear, room + sound + after)
    return [e for e in events if e["kind"] == "heard"]


def test_un_golpe_suave_no_llega_como_una_despedida_inventada():
    for seed, answer in enumerate(["¡Adiós!", "¡Muchas gracias!", "Gracias."]):
        assert _heard_after([_knock(0.03, seed)], answer) == []


def test_una_despedida_dicha_de_verdad_si_llega():
    murmur = [_noise(0.25, 0.007, 700 + seed) for seed in range(3)]
    assert [e["text"] for e in _heard_after(murmur, "¡Adiós!")] == ["¡Adiós!"]


def test_un_golpe_que_whisper_oye_como_un_pedido_igual_llega():
    # Sólo se tiran las despedidas: un pedido corto nunca se pierde por ser breve.
    assert [e["text"] for e in _heard_after([_knock(0.03, 9)], "pará")] == ["pará"]
