import json
import shutil
import threading
from pathlib import Path

from scripts import local_voice_server as server


def test_chunk_pcm_bytes_preserves_body() -> None:
    body = bytes(range(256)) * 40

    assert b"".join(server.chunk_pcm_bytes(body)) == body

# -- la precarga: la voz de siempre y nada más ------------------------------------------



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


def _preparar(monkeypatch, tmp_path, voz: str) -> _Registro:
    registro = _Registro()
    packs = _packs(tmp_path)
    otra = packs / "daniela"
    otra.mkdir()
    (otra / "manifest.json").write_text(
        json.dumps({"id": "daniela", "label": "Daniela", "language": "es", "engine": "piper", "voice": "es_AR-daniela-high"}),
        encoding="utf-8",
    )
    monkeypatch.setattr(server, "VOICE_PACKS_DIR", packs)
    monkeypatch.setattr(server, "REGISTRY", registro)
    monkeypatch.setattr(server, "_warm_voices", set())
    monkeypatch.setattr(server, "WARMUP_VOICE", voz)
    monkeypatch.delenv("DAIMON_TTS_WARMUP_HEAVY", raising=False)
    return registro


def test_al_arrancar_se_precarga_solo_la_voz_de_siempre(monkeypatch, tmp_path) -> None:
    """Precargarlas todas bajaba 177 MB de voces que nadie había elegido, y la voz no atendía hasta terminar."""
    registro = _preparar(monkeypatch, tmp_path, "marvin-piper")
    server.warmup()
    assert registro.precargadas == ["marvin-piper"]
    assert server._warm_voices == {"marvin-piper"}


def test_una_voz_xtts_se_precarga_solo_con_la_perilla(monkeypatch, tmp_path) -> None:
    """XTTS (la que clona voces) ocupa 2,8–3,8 GB y pasa los 4 GB al cargar."""
    registro = _preparar(monkeypatch, tmp_path, "clonada")
    server.warmup()
    assert registro.precargadas == []
    monkeypatch.setenv("DAIMON_TTS_WARMUP_HEAVY", "1")
    server.warmup()
    assert registro.precargadas == ["clonada"]


def test_atiende_sin_esperar_a_la_precarga(monkeypatch, tmp_path) -> None:
    soltar, orden = threading.Event(), []

    class _Servidor:
        def __init__(self, *_args) -> None:
            orden.append("escucha")

        def serve_forever(self) -> None:
            orden.append("atiende")
            soltar.set()

    monkeypatch.setattr(server, "VOICE_PACKS_DIR", tmp_path)
    monkeypatch.setattr(server, "ThreadingHTTPServer", _Servidor)
    monkeypatch.setattr(server, "warmup", lambda: soltar.wait(5) or orden.append("la precarga trabó el arranque"))
    monkeypatch.delenv("DAIMON_TTS_SKIP_WARMUP", raising=False)
    server.main()
    assert orden == ["escucha", "atiende"]
