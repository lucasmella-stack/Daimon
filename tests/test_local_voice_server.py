import json
import shutil
from pathlib import Path

from scripts import local_voice_server as server


def test_chunk_pcm_bytes_preserves_body() -> None:
    body = bytes(range(256)) * 40

    assert b"".join(server.chunk_pcm_bytes(body)) == body

# -- la precarga: sólo lo liviano (14/11/2026) ------------------------------------------



class _Registro:
    """Un registro de motores que sólo anota a quién se precargó."""

    def __init__(self) -> None:
        self.precargadas: list[str] = []

    def for_voice(self, voice):
        registro = self

        class _Motor:
            def warmup(self, v) -> None:
                registro.precargadas.append(v.id)

        return _Motor()


def _packs(tmp_path: Path) -> Path:
    real = Path(__file__).resolve().parents[1] / "voice-packs"
    destino = tmp_path / "voice-packs"
    shutil.copytree(real / "marvin-piper", destino / "marvin-piper")
    clonada = destino / "clonada"
    clonada.mkdir()
    perfil = {"id": "clonada", "label": "Clonada", "language": "es", "engine": "xtts-v2", "reference_audio": "reference.wav"}
    (clonada / "manifest.json").write_text(json.dumps(perfil), encoding="utf-8")
    (clonada / "reference.wav").write_bytes(b"RIFF")
    return destino


def test_al_arrancar_no_se_precarga_xtts(monkeypatch, tmp_path) -> None:
    """XTTS (la que clona voces) ocupa 2,8–3,8 GB y pasa los 4 GB al cargar; la voz de siempre es Piper."""
    registro = _Registro()
    monkeypatch.setattr(server, "VOICE_PACKS_DIR", _packs(tmp_path))
    monkeypatch.setattr(server, "REGISTRY", registro)
    monkeypatch.setattr(server, "_warm_voices", set())
    monkeypatch.delenv("DAIMON_TTS_WARMUP_HEAVY", raising=False)
    server.warmup()
    assert registro.precargadas == ["marvin-piper"]
    assert server._warm_voices == {"marvin-piper"}


def test_con_la_perilla_se_precarga_todo(monkeypatch, tmp_path) -> None:
    registro = _Registro()
    monkeypatch.setattr(server, "VOICE_PACKS_DIR", _packs(tmp_path))
    monkeypatch.setattr(server, "REGISTRY", registro)
    monkeypatch.setattr(server, "_warm_voices", set())
    monkeypatch.setenv("DAIMON_TTS_WARMUP_HEAVY", "1")
    server.warmup()
    assert sorted(registro.precargadas) == ["clonada", "marvin-piper"]
