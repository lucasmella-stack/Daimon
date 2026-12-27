from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PACKS_DIR = ROOT / "voice-packs"


def convert_voice_pack(source: Path, voice_id: str, label: str, output_dir: Path) -> Path:
    """Convert a source audio file into Daimon's standard local voice-pack layout."""
    if not source.exists():
        raise FileNotFoundError(f"Source audio not found: {source}")

    safe_id = normalize_voice_id(voice_id)
    pack_dir = output_dir / safe_id
    pack_dir.mkdir(parents=True, exist_ok=True)

    reference_path = pack_dir / "reference.wav"
    build_reference(source, reference_path)

    manifest = {
        "id": safe_id,
        "label": label,
        "language": "es",
        "engine": "xtts-v2",
        # Relativa al repo cuando se puede: un pack con la ruta absoluta de otra
        # máquina no sirve en ésta (el de marvin tenía una ruta de Windows).
        "source_audio": str(source.resolve().relative_to(ROOT).as_posix())
        if source.resolve().is_relative_to(ROOT)
        else str(source.resolve()),
        "reference_audio": "reference.wav",
    }
    (pack_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return pack_dir


# Formato de referencia para clonar con XTTS-v2: mono, 24 kHz, PCM.
REFERENCE_SR = 24_000
REFERENCE_SECONDS = 30
# Objetivo de sonoridad. ffmpeg usa loudnorm (EBU R128); el camino sin ffmpeg
# normaliza por RMS, que no es lo mismo pero deja el nivel en el mismo orden:
# para una referencia de clonado alcanza, y el timbre —lo que XTTS copia— no
# depende del nivel.
REFERENCE_DBFS = -18.0


def build_reference(source: Path, target: Path) -> None:
    """Deja el audio de referencia en mono 24 kHz PCM.

    Prefiere ffmpeg (loudnorm real). Si no está —caso común en un Linux recién
    instalado, y no hay por qué pedir sudo para convertir un mp3— usa
    soundfile+numpy, que decodifican MP3 con libsndfile >= 1.1.
    """
    if shutil.which("ffmpeg") is not None:
        run_ffmpeg(source, target)
        return
    try:
        convert_without_ffmpeg(source, target)
    except ImportError as exc:  # pragma: no cover - depende del entorno
        raise RuntimeError(
            "Para convertir un pack de voz hace falta ffmpeg, o los paquetes "
            "`soundfile` y `numpy`. Instalá uno de los dos."
        ) from exc


def convert_without_ffmpeg(source: Path, target: Path) -> None:
    """Decodifica, mezcla a mono, remuestrea a 24 kHz y normaliza por RMS."""
    import numpy as np
    import soundfile as sf

    audio, sample_rate = sf.read(str(source), dtype="float32", always_2d=True)
    audio = audio.mean(axis=1)                     # mono
    audio = audio[: sample_rate * REFERENCE_SECONDS]
    if sample_rate != REFERENCE_SR:
        # Lineal: para una referencia de voz alcanza y no agrega dependencias.
        n = int(round(len(audio) * REFERENCE_SR / sample_rate))
        audio = np.interp(
            np.linspace(0.0, len(audio) - 1, n, dtype=np.float64),
            np.arange(len(audio), dtype=np.float64),
            audio.astype(np.float64),
        ).astype(np.float32)
    rms = float(np.sqrt(np.mean(np.square(audio)))) if audio.size else 0.0
    if rms > 0:
        audio = audio * (10 ** (REFERENCE_DBFS / 20) / rms)
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak > 0.98:                                 # sin clipping
        audio = audio * (0.98 / peak)
    target.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(target), audio, REFERENCE_SR, subtype="PCM_16")


def run_ffmpeg(source: Path, target: Path) -> None:
    """Normalize audio into mono 24 kHz PCM WAV for voice-clone reference use."""
    if shutil.which("ffmpeg") is None:
        raise RuntimeError("ffmpeg is required to convert voice packs.")

    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(source),
            "-t",
            "30",
            "-ac",
            "1",
            "-ar",
            "24000",
            "-af",
            "loudnorm=I=-18:TP=-2:LRA=11",
            str(target),
        ],
        check=True,
    )


def normalize_voice_id(value: str) -> str:
    """Keep voice-pack ids stable and safe for paths and URLs."""
    normalized = re.sub(r"[^a-z0-9-]+", "-", value.lower()).strip("-")
    if not normalized:
        raise ValueError("voice id cannot be empty")
    return normalized


def main() -> None:
    parser = argparse.ArgumentParser(description="Daimon local voice-pack converter")
    parser.add_argument("source", type=Path, help="MP3/WAV/M4A source audio")
    parser.add_argument("--voice-id", default="marvin")
    parser.add_argument("--label", default="Marvin")
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_PACKS_DIR)
    args = parser.parse_args()

    pack_dir = convert_voice_pack(
        source=args.source.resolve(),
        voice_id=args.voice_id,
        label=args.label,
        output_dir=args.output_dir.resolve(),
    )
    print(f"Voice pack ready: {pack_dir}")


if __name__ == "__main__":
    main()