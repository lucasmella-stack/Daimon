import sys
import time
import types
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from scripts import voice_engines as ve


def _pack(engine: str | None) -> ve.VoicePack:
    manifest: dict[str, object] = {"label": "X", "language": "es"}
    if engine is not None:
        manifest["engine"] = engine
    return ve.VoicePack.from_manifest(Path("voice-packs/x"), manifest)


def test_manifest_defaults_engine_to_xtts() -> None:
    assert _pack(None).engine == "xtts-v2"


def test_manifest_reads_explicit_engine() -> None:
    assert _pack("piper").engine == "piper"


def test_registry_routes_engine_by_voice_pack() -> None:
    registry = ve.EngineRegistry()

    assert isinstance(registry.for_voice(_pack("piper")), ve.PiperEngine)
    assert isinstance(registry.for_voice(_pack("xtts-v2")), ve.XttsEngine)


def test_registry_caches_engine_instances() -> None:
    registry = ve.EngineRegistry()

    assert registry.for_voice(_pack("piper")) is registry.for_voice(_pack("piper"))


def test_registry_lists_supported_engines() -> None:
    assert ve.EngineRegistry().supported() == ["piper", "xtts-v2"]


def test_registry_rejects_unknown_engine() -> None:
    with pytest.raises(ValueError, match="unknown engine"):
        ve.EngineRegistry().for_voice(_pack("festival"))


def test_split_sentences_keeps_spanish_punctuation() -> None:
    assert ve.split_sentences("Hola. ¿Qué tal? ¡Bien!") == ["Hola.", "¿Qué tal?", "¡Bien!"]


def test_split_sentences_falls_back_to_whole_text() -> None:
    assert ve.split_sentences("sin puntuacion final") == ["sin puntuacion final"]


def test_pcm_to_wav_roundtrips_payload_and_rate() -> None:
    import wave
    from io import BytesIO

    pcm = bytes(range(256)) * 8
    wav = ve.pcm_to_wav_bytes(pcm, 22050)
    with wave.open(BytesIO(wav), "rb") as handle:
        assert handle.getframerate() == 22050
        assert handle.getnchannels() == 1
        assert handle.readframes(handle.getnframes()) == pcm


def test_float_audio_to_pcm_clips_and_scales() -> None:
    import numpy as np

    pcm = ve.float_audio_to_pcm(np.array([0.0, 1.0, -1.0, 2.0], dtype=np.float32), np)
    samples = np.frombuffer(pcm, dtype="<i2")
    assert samples.tolist() == [0, 32767, -32767, 32767]


# --- local ONNX model_path (fine-tuned voices bundled inside their own pack,
# e.g. marvin-piper: never published to rhasspy/piper-voices, so the
# `voice`/downloadable-name path can't find them) ------------------------- #


def test_ensure_model_resolves_relative_model_path_inside_pack_dir(tmp_path: Path) -> None:
    pack_dir = tmp_path / "marvin-piper"
    pack_dir.mkdir()
    onnx = pack_dir / "marvin-piper.onnx"
    onnx.write_bytes(b"fake-onnx")
    (pack_dir / "marvin-piper.onnx.json").write_text("{}")
    voice = ve.VoicePack.from_manifest(
        pack_dir, {"label": "Marvin (piper)", "engine": "piper", "model_path": "marvin-piper.onnx"}
    )

    resolved = ve.PiperEngine()._ensure_model(voice)

    assert resolved == onnx


def test_ensure_model_resolves_absolute_model_path(tmp_path: Path) -> None:
    external = tmp_path / "elsewhere" / "marvin-piper.onnx"
    external.parent.mkdir()
    external.write_bytes(b"fake-onnx")
    external.with_name(external.name + ".json").write_text("{}")
    pack_dir = tmp_path / "marvin-piper"
    pack_dir.mkdir()
    voice = ve.VoicePack.from_manifest(
        pack_dir, {"label": "Marvin (piper)", "engine": "piper", "model_path": str(external)}
    )

    resolved = ve.PiperEngine()._ensure_model(voice)

    assert resolved == external


def test_ensure_model_missing_local_model_path_raises(tmp_path: Path) -> None:
    pack_dir = tmp_path / "marvin-piper"
    pack_dir.mkdir()
    voice = ve.VoicePack.from_manifest(
        pack_dir, {"label": "Marvin (piper)", "engine": "piper", "model_path": "marvin-piper.onnx"}
    )

    with pytest.raises(FileNotFoundError, match="model_path"):
        ve.PiperEngine()._ensure_model(voice)


def test_ensure_model_missing_local_json_raises(tmp_path: Path) -> None:
    pack_dir = tmp_path / "marvin-piper"
    pack_dir.mkdir()
    (pack_dir / "marvin-piper.onnx").write_bytes(b"fake-onnx")
    voice = ve.VoicePack.from_manifest(
        pack_dir, {"label": "Marvin (piper)", "engine": "piper", "model_path": "marvin-piper.onnx"}
    )

    with pytest.raises(FileNotFoundError, match=r"\.onnx\.json"):
        ve.PiperEngine()._ensure_model(voice)


def test_ensure_model_without_model_path_keeps_named_voice_lookup(tmp_path: Path) -> None:
    """Regression: manifests without `model_path` (daniela, daimon-voice) must
    keep resolving through the models_dir / downloadable-name path, unchanged."""
    voice = ve.VoicePack.from_manifest(Path("voice-packs/x"), {"label": "X", "engine": "piper", "voice": "not-a-real-voice"})
    engine = ve.PiperEngine()
    engine._models_dir = tmp_path

    with pytest.raises(FileNotFoundError, match="no existe"):
        engine._ensure_model(voice)


def _con_descarga(monkeypatch, tmp_path: Path, bajar) -> tuple[ve.PiperEngine, ve.VoicePack]:
    """Un Piper con la carpeta de voces vacía y `download_voice` cambiado por `bajar`."""
    falso = types.ModuleType("piper.download_voices")
    falso.download_voice = bajar
    monkeypatch.setitem(sys.modules, "piper", types.ModuleType("piper"))
    monkeypatch.setitem(sys.modules, "piper.download_voices", falso)
    monkeypatch.setenv("DAIMON_PIPER_MODELS_DIR", str(tmp_path / "voces"))
    manifest = {"id": "daniela", "label": "Daniela", "engine": "piper", "voice": "es_AR-daniela-high"}
    return ve.PiperEngine(), ve.VoicePack.from_manifest(tmp_path / "daniela", manifest)


def test_una_descarga_cortada_no_queda_como_voz_lista(monkeypatch, tmp_path: Path) -> None:
    def cortada(name: str, folder: Path) -> None:
        (folder / f"{name}.onnx").write_bytes(b"la mitad")
        raise OSError("se cortó internet")

    engine, voice = _con_descarga(monkeypatch, tmp_path, cortada)
    with pytest.raises(OSError, match="se cortó"):
        engine._ensure_model(voice)
    assert list((tmp_path / "voces").iterdir()) == []


def test_varios_pedidos_a_la_vez_bajan_la_voz_una_sola_vez(monkeypatch, tmp_path: Path) -> None:
    bajadas = []

    def lenta(name: str, folder: Path) -> None:
        bajadas.append(name)
        time.sleep(0.1)
        for suffix in (".onnx", ".onnx.json"):
            (folder / f"{name}{suffix}").write_bytes(b"entera")

    engine, voice = _con_descarga(monkeypatch, tmp_path, lenta)
    with ThreadPoolExecutor(4) as pool:
        paths = list(pool.map(lambda _: engine._ensure_model(voice), range(4)))
    assert bajadas == ["es_AR-daniela-high"]
    assert {path.read_bytes() for path in paths} == {b"entera"}
