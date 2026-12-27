"""Pluggable TTS engines for the Daimon local voice server.

Two engines share one HTTP surface, selected per voice pack via its manifest
``engine`` field:

- ``piper``   -> Piper (ONNX, CPU real-time, RTF ~0.3). Default for live chat.
- ``xtts-v2`` -> Coqui XTTS-v2 (zero-shot voice cloning, heavier, CPU ~RTF 3).

Both yield raw PCM s16le mono so the server frames them identically; each engine
reports its own native sample rate (Piper 22050, XTTS 24000) via the stream header.
"""

from __future__ import annotations

import importlib.util
import os
import re
import tempfile
import threading
import wave
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import Any, Iterator, Protocol, cast

ROOT = Path(__file__).resolve().parents[1]

PCM_BYTES_PER_SAMPLE = 2
XTTS_SAMPLE_RATE = 24000
MIN_VALID_STREAM_SECONDS = float(os.environ.get("DAIMON_TTS_MIN_VALID_STREAM_SECONDS", "0.25"))

_resolved_device: str | None = None


def resolve_device() -> str:
    """Resolve the torch device once. CPU-only torch (the voice pin) always lands on cpu."""
    global _resolved_device
    if _resolved_device is not None:
        return _resolved_device
    requested = os.environ.get("DAIMON_TTS_DEVICE", "auto").lower()
    if requested == "cpu":
        _resolved_device = "cpu"
    else:
        try:
            import torch

            _resolved_device = "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:
            _resolved_device = "cpu"
    return _resolved_device


@dataclass(frozen=True)
class VoicePack:
    """A resolved voice pack: its manifest plus the directory it lives in."""

    id: str
    label: str
    language: str
    engine: str
    directory: Path
    manifest: dict[str, Any]

    @classmethod
    def from_manifest(cls, directory: Path, manifest: dict[str, Any]) -> "VoicePack":
        engine = _opt_str(manifest, "engine") or "xtts-v2"
        return cls(
            id=directory.name,
            label=_opt_str(manifest, "label") or directory.name,
            language=_opt_str(manifest, "language") or "es",
            engine=engine,
            directory=directory,
            manifest=manifest,
        )


class TtsEngine(Protocol):
    """A synthesis backend. Engines own their model lifecycle and robustness."""

    name: str

    def sample_rate(self, voice: VoicePack) -> int:
        """Native output sample rate for this voice (Hz)."""

    def warmup(self, voice: VoicePack) -> None:
        """Pre-load model + per-voice state so the first request is not cold."""

    def open_stream(self, *, text: str, language: str, voice: VoicePack) -> tuple[Iterator[bytes], str]:
        """Return (PCM s16le mono chunks, source-label) for incremental playback."""

    def synthesize_wav(self, *, text: str, language: str, voice: VoicePack) -> bytes:
        """Return a complete WAV file (used by the non-streaming endpoint)."""


def float_audio_to_pcm(audio: Any, np_module: Any) -> bytes:
    flattened = np_module.asarray(audio, dtype=np_module.float32).reshape(-1)
    clipped = np_module.clip(flattened, -1.0, 1.0)
    return (clipped * 32767.0).astype("<i2").tobytes()


def pcm_to_wav_bytes(pcm: bytes, sample_rate: int) -> bytes:
    buffer = BytesIO()
    with wave.open(buffer, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(PCM_BYTES_PER_SAMPLE)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(pcm)
    return buffer.getvalue()


def split_sentences(text: str) -> list[str]:
    import re

    parts = [chunk.strip() for chunk in re.split(r"(?<=[\.!?¿¡])\s+", text) if chunk.strip()]
    return parts or [text]


# --------------------------------------------------------------------------- #
# Piper: lightweight ONNX engine, real-time on CPU. Default for live chat.
# --------------------------------------------------------------------------- #


# Mismo patron que piper.download_voices.VOICE_PATTERN (piper-tts 1.4.2): solo
# nombres asi existen en huggingface.co/rhasspy/piper-voices. Cualquier otro nombre
# (una voz fine-tuneada propia) tiene que estar ya en disco.
PIPER_DOWNLOADABLE_VOICE = re.compile(r"^[^-]+_[^-]+-[^-]+-.+$")


def piper_voice_is_downloadable(voice_name: str) -> bool:
    return PIPER_DOWNLOADABLE_VOICE.match(voice_name.strip()) is not None


class PiperEngine:
    name = "piper"

    def __init__(self) -> None:
        self._voices: dict[str, Any] = {}
        self._lock = threading.Lock()
        self._download_lock = threading.Lock()
        self._models_dir = Path(
            os.environ.get("DAIMON_PIPER_MODELS_DIR", ROOT / "scripts" / "voice-models" / "piper")
        )

    def _voice_name(self, voice: VoicePack) -> str:
        name = _opt_str(voice.manifest, "voice") or _opt_str(voice.manifest, "model")
        if not name:
            raise ValueError(f"piper voice pack {voice.id} is missing a 'voice' name in its manifest")
        return name.removesuffix(".onnx")

    def _local_model_path(self, voice: VoicePack) -> Path | None:
        """A manifest can point straight at an .onnx bundled inside its own pack
        (e.g. `marvin-piper`: fine-tuned in-house, never published to
        rhasspy/piper-voices, so the downloadable-name path below can't find it).
        Relative paths resolve against the pack's own directory."""
        relative = _opt_str(voice.manifest, "model_path")
        if not relative:
            return None
        candidate = Path(relative)
        return candidate if candidate.is_absolute() else voice.directory / candidate

    def _ensure_model(self, voice: VoicePack) -> Path:
        local = self._local_model_path(voice)
        if local is not None:
            if not local.exists():
                raise FileNotFoundError(
                    f"piper voice pack {voice.id}: model_path {local} no existe"
                )
            config_path = Path(f"{local}.json")
            if not config_path.exists():
                raise FileNotFoundError(
                    f"piper voice pack {voice.id}: falta {config_path} junto al modelo"
                )
            return local

        voice_name = self._voice_name(voice)
        model_path = self._models_dir / f"{voice_name}.onnx"
        if model_path.exists():
            return model_path
        if not piper_voice_is_downloadable(voice_name):
            raise FileNotFoundError(
                f"piper voice {voice_name!r}: no existe {model_path} y el nombre no es una voz "
                "descargable de rhasspy/piper-voices (formato lang_REGION-nombre-calidad, "
                "p. ej. es_AR-daniela-high). Copia el .onnx + .onnx.json a esa carpeta."
            )
        # La app pide varias frases a la vez: la primera la baja y las demás la esperan.
        with self._download_lock:
            if not model_path.exists():
                self._download(voice_name)
        return model_path

    def _download(self, voice_name: str) -> None:
        self._models_dir.mkdir(parents=True, exist_ok=True)
        from piper.download_voices import download_voice

        print(f"[piper] downloading voice {voice_name} -> {self._models_dir}")
        # Aparte y al final a su lugar, el modelo último: una descarga cortada no queda como una voz lista.
        with tempfile.TemporaryDirectory(prefix=".bajando-", dir=self._models_dir) as partial:
            download_voice(voice_name, Path(partial))
            for name in (f"{voice_name}.onnx.json", f"{voice_name}.onnx"):
                if not (Path(partial) / name).is_file():
                    raise FileNotFoundError(f"piper voice download did not produce {name}")
                os.replace(Path(partial) / name, self._models_dir / name)

    def _load(self, voice: VoicePack) -> Any:
        model_path = self._ensure_model(voice)
        cache_key = str(model_path)
        with self._lock:
            cached = self._voices.get(cache_key)
            if cached is not None:
                return cached
            from piper import PiperVoice

            loaded = PiperVoice.load(str(model_path))
            self._voices[cache_key] = loaded
            print(f"[piper] loaded {model_path.name} @ {loaded.config.sample_rate}Hz")
            return loaded

    def sample_rate(self, voice: VoicePack) -> int:
        return int(self._load(voice).config.sample_rate)

    def warmup(self, voice: VoicePack) -> None:
        loaded = self._load(voice)
        for _ in loaded.synthesize("Daimon."):
            pass
        print(f"[piper] warmup complete for {voice.id}")

    def _stream(self, text: str, voice: VoicePack) -> Iterator[bytes]:
        loaded = self._load(voice)
        for sentence in split_sentences(text):
            for chunk in loaded.synthesize(sentence):
                yield chunk.audio_int16_bytes

    def open_stream(self, *, text: str, language: str, voice: VoicePack) -> tuple[Iterator[bytes], str]:
        return self._stream(text, voice), "piper-stream"

    def synthesize_wav(self, *, text: str, language: str, voice: VoicePack) -> bytes:
        pcm = b"".join(self._stream(text, voice))
        return pcm_to_wav_bytes(pcm, self.sample_rate(voice))



def engine_installed(name: object) -> bool:
    """Si este proceso tiene con qué usar ese motor. `voice:serve:piper` no trae XTTS, que pesa varios gigas:
    ofrecer una voz que al elegirla falla es peor que no ofrecerla."""
    module = {"piper": "piper", "xtts-v2": "TTS"}.get(str(name))
    return module is not None and importlib.util.find_spec(module) is not None


# --------------------------------------------------------------------------- #
# XTTS-v2: zero-shot voice cloning. Heavier; native streaming with fallbacks.
# --------------------------------------------------------------------------- #


class XttsEngine:
    name = "xtts-v2"

    def __init__(self) -> None:
        self._model_name = os.environ.get(
            "DAIMON_TTS_MODEL", "tts_models/multilingual/multi-dataset/xtts_v2"
        )
        self._stream_chunk_size = int(os.environ.get("DAIMON_TTS_STREAM_CHUNK", "20"))
        self._tts_model: Any | None = None
        self._native: Any | None = None
        self._speaker_cache: dict[str, tuple[Any, Any]] = {}
        self._lock = threading.Lock()

    def sample_rate(self, voice: VoicePack) -> int:
        return XTTS_SAMPLE_RATE

    # -- reference audio (cloning source) ----------------------------------- #

    def _reference_audio(self, voice: VoicePack) -> Path:
        reference_audio = _opt_str(voice.manifest, "reference_audio") or "reference.wav"
        reference_path = voice.directory / reference_audio
        if reference_path.exists():
            return reference_path

        source_audio = _opt_str(voice.manifest, "source_audio")
        if not source_audio:
            raise FileNotFoundError(f"missing reference audio for voice pack: {voice.id}")
        self._convert_reference(Path(source_audio), reference_path)
        return reference_path

    @staticmethod
    def _convert_reference(source: Path, target: Path) -> None:
        import shutil
        import subprocess

        if shutil.which("ffmpeg") is None:
            raise RuntimeError("ffmpeg is required to convert source voice audio")
        subprocess.run(
            ["ffmpeg", "-y", "-i", str(source), "-t", "30", "-ac", "1", "-ar", "24000",
             "-af", "loudnorm=I=-18:TP=-2:LRA=11", str(target)],
            check=True,
        )

    # -- model loading ------------------------------------------------------ #

    def _register_safe_globals(self) -> None:
        try:
            import torch.serialization
            from TTS.config.shared_configs import BaseDatasetConfig
            from TTS.tts.configs.xtts_config import XttsConfig
            from TTS.tts.models.xtts import XttsArgs, XttsAudioConfig
        except ImportError:
            return
        torch.serialization.add_safe_globals([BaseDatasetConfig, XttsArgs, XttsAudioConfig, XttsConfig])

    def _high_level_model(self) -> Any:
        if self._tts_model is not None:
            return self._tts_model
        try:
            from TTS.api import TTS
        except ImportError as exc:
            raise RuntimeError("Install the voice engine: pip install coqui-tts") from exc
        self._register_safe_globals()
        model = TTS(self._model_name)
        if hasattr(model, "to"):
            model.to(resolve_device())
        self._tts_model = model
        return model

    def _native_model(self) -> Any:
        if self._native is not None:
            return self._native
        self._register_safe_globals()
        from TTS.tts.configs.xtts_config import XttsConfig
        from TTS.tts.models.xtts import Xtts
        from TTS.utils.manage import ModelManager

        model_dir = Path(ModelManager().download_model(self._model_name)[0])
        config = XttsConfig()
        config.load_json(str(model_dir / "config.json"))
        model = Xtts.init_from_config(config)
        model.load_checkpoint(config, checkpoint_dir=str(model_dir), use_deepspeed=False)
        if resolve_device() == "cuda":
            model.cuda()
        print(f"[xtts] native model loaded on {resolve_device()}")
        self._native = model
        return model

    def _autocast(self):
        """Precisión mixta en GPU (`DAIMON_TTS_HALF=0` la apaga).

        Convertir los PESOS a half rompía la inferencia ("Input type
        (FloatTensor) and weight type (HalfTensor)"): los latents del clonado
        entran en fp32. Autocast tampoco sobrevivió: en la GTX 1650 (Turing
        TU117) el sampling del GPT produce inf/nan en fp16 ("probability
        tensor contains either inf or nan") — por eso el default es fp32, que
        con la GPU dedicada a la voz entra igual (~2,2GB medidos) y rinde
        primer byte 0,49s / RTF 0,53 contra 2,1s / 2,9 en CPU. `DAIMON_TTS_HALF=1`
        rehabilita autocast para una GPU futura que sí banque fp16.
        """
        import contextlib

        if resolve_device() != "cuda" or os.environ.get(
            "DAIMON_TTS_HALF", "0"
        ).lower() in {"0", "false", "no"}:
            return contextlib.nullcontext()
        import torch

        return torch.autocast(device_type="cuda", dtype=torch.float16)

    def _speaker_latents(self, voice: VoicePack) -> tuple[Any, Any]:
        cached = self._speaker_cache.get(voice.id)
        if cached is not None:
            return cached
        model = self._native_model()
        with self._autocast():
            latents = model.get_conditioning_latents(
                audio_path=[str(self._reference_audio(voice))],
                gpt_cond_len=30, gpt_cond_chunk_len=4, max_ref_length=60,
            )
        self._speaker_cache[voice.id] = (latents[0], latents[1])
        return self._speaker_cache[voice.id]

    # -- inference ---------------------------------------------------------- #

    _INFER_KWARGS = dict(
        temperature=0.7, length_penalty=1.0, repetition_penalty=10.0,
        top_k=50, top_p=0.85, do_sample=True, enable_text_splitting=False,
    )

    def _native_stream(self, text: str, language: str, voice: VoicePack) -> Iterator[bytes]:
        import numpy as np

        model = self._native_model()
        gpt_cond_latent, speaker_embedding = self._speaker_latents(voice)
        # El generador trabaja de forma lazy: el autocast tiene que envolver
        # también el consumo, no solo la creación del stream.
        with self._autocast():
            for sentence in split_sentences(text):
                stream = model.inference_stream(
                    sentence, language, gpt_cond_latent, speaker_embedding,
                    stream_chunk_size=self._stream_chunk_size, overlap_wav_len=1024, **self._INFER_KWARGS,
                )
                for chunk in stream:
                    yield float_audio_to_pcm(chunk.squeeze().detach().float().cpu().numpy(), np)

    def _native_full_pcm(self, text: str, language: str, voice: VoicePack) -> bytes:
        import numpy as np
        import torch

        model = self._native_model()
        gpt_cond_latent, speaker_embedding = self._speaker_latents(voice)
        parts: list[bytes] = []
        with self._autocast():
            for sentence in split_sentences(text):
                result = model.inference(sentence, language, gpt_cond_latent, speaker_embedding, **self._INFER_KWARGS)
                wav = result.get("wav") if isinstance(result, dict) else result
                if wav is None:
                    continue
                audio = wav.detach().float().cpu().numpy() if torch.is_tensor(wav) else np.asarray(wav)
                parts.append(float_audio_to_pcm(audio, np))
        return b"".join(parts)

    def warmup(self, voice: VoicePack) -> None:
        self._speaker_latents(voice)
        for _ in self._native_stream("Daimon.", voice.language, voice):
            pass
        print(f"[xtts] warmup complete for {voice.id}")

    def open_stream(self, *, text: str, language: str, voice: VoicePack) -> tuple[Iterator[bytes], str]:
        """Native streaming with a peek that falls back to full synthesis if it stalls."""
        self._lock.acquire()
        native = self._native_stream(text, language, voice)
        prefix: list[bytes] = []
        min_bytes = int(XTTS_SAMPLE_RATE * PCM_BYTES_PER_SAMPLE * MIN_VALID_STREAM_SECONDS)
        try:
            for chunk in native:
                prefix.append(chunk)
                if sum(len(c) for c in prefix) >= min_bytes:
                    return self._locked_chunks(prefix, native), "native-stream"
        except Exception:
            self._lock.release()
            raise
        self._lock.release()

        full = self._native_full_pcm(text, language, voice)
        if full:
            return iter([full]), "native-full"
        wav = self.synthesize_wav(text=text, language=language, voice=voice)
        return iter([_wav_bytes_to_pcm(wav)]), "tts-to-file"

    def _locked_chunks(self, prefix: list[bytes], rest: Iterator[bytes]) -> Iterator[bytes]:
        try:
            yield from prefix
            yield from rest
        finally:
            self._lock.release()

    def synthesize_wav(self, *, text: str, language: str, voice: VoicePack) -> bytes:
        model = self._high_level_model()
        with tempfile.TemporaryDirectory(prefix="daimon-voice-") as tmp:
            output = Path(tmp) / "speech.wav"
            model.tts_to_file(
                text=text, speaker_wav=str(self._reference_audio(voice)),
                language=language, file_path=str(output),
            )
            return output.read_bytes()


def _wav_bytes_to_pcm(wav: bytes) -> bytes:
    with wave.open(BytesIO(wav), "rb") as wav_file:
        return wav_file.readframes(wav_file.getnframes())


class EngineRegistry:
    """Lazily instantiates engines and dispatches a voice pack to its engine."""

    def __init__(self) -> None:
        self._factories = {"piper": PiperEngine, "xtts-v2": XttsEngine}
        self._engines: dict[str, TtsEngine] = {}

    def supported(self) -> list[str]:
        return sorted(self._factories)

    def for_voice(self, voice: VoicePack) -> TtsEngine:
        factory = self._factories.get(voice.engine)
        if factory is None:
            raise ValueError(f"unknown engine '{voice.engine}' for voice pack {voice.id}")
        engine = self._engines.get(voice.engine)
        if engine is None:
            engine = cast(TtsEngine, factory())
            self._engines[voice.engine] = engine
        return engine


def _opt_str(payload: dict[str, Any], key: str) -> str | None:
    value = payload.get(key)
    return value if isinstance(value, str) else None
