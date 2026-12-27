"""Invariante: toda voz que /v1/voices lista tiene que poder sintetizar.

El 5/9/2026 el servidor listaba `daimon-voice` y `daniela` (engine piper) pero
POST /v1/tts/stream devolvia 500 "No module named 'piper'": los scripts
`voice:serve*` de package.json arman el entorno con `uv run --with ...` y no
incluian `piper-tts`, aunque scripts/voice-requirements.txt si lo fijaba (dos
copias de la verdad, una divergio — CONTRIBUTING §2⑤). Y `daimon-voice`
apuntaba a un modelo ONNX que no existe en disco ni se puede descargar.

Estos tests enumeran el universo (todos los packs de voice-packs/, todos los
scripts voice:serve*) y exigen, sin red y sin torch, las tres cosas que tienen
que ser verdad para que la voz suene:

1. el script que levanta el servidor instala la distribucion pip del engine,
2. el pin de piper-tts es el mismo en package.json y en voice-requirements.txt,
3. cada voz piper esta en disco o tiene un nombre que piper sabe descargar.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from scripts import local_voice_server as server
from scripts import voice_engines as ve

ROOT = Path(__file__).resolve().parent.parent
PACKAGE_JSON = ROOT / "package.json"
PACKAGE_BUILD = PACKAGE_JSON.parent / "scripts" / "paquete" / "compilar.sh"
VOICE_REQUIREMENTS = ROOT / "scripts" / "voice-requirements.txt"

# Distribucion pip que provee el `import` de cada engine en runtime.
ENGINE_DISTRIBUTIONS: dict[str, tuple[str, ...]] = {
    "piper": ("piper-tts",),
    "xtts-v2": ("TTS", "coqui-tts"),
}


def _voice_serve_scripts() -> dict[str, str]:
    scripts = json.loads(PACKAGE_JSON.read_text(encoding="utf-8"))["scripts"]
    found = {name: cmd for name, cmd in scripts.items() if name.startswith("voice:serve")}
    assert found, "package.json no tiene ningun script voice:serve*"
    return found


def _pins_of(script_name: str) -> dict[str, str | None]:
    """Lo que instala cada script. `voice:serve:paquete` no instala nada: corre con lo que trae el .deb."""
    if script_name.endswith(":paquete"):
        return dict(re.findall(r'^PIPER="([^="]+)==([^"]+)"$', PACKAGE_BUILD.read_text(encoding="utf-8"), re.MULTILINE))
    return _with_pins(_voice_serve_scripts()[script_name])


def _with_pins(command: str) -> dict[str, str | None]:
    """`--with TTS --with "torch==2.5.1"` -> {"TTS": None, "torch": "2.5.1"}."""
    pins: dict[str, str | None] = {}
    for match in re.finditer(r'--with\s+"?([A-Za-z0-9_.\-]+)(?:==([^"\s]+))?', command):
        pins[match.group(1)] = match.group(2)
    return pins


def _listed_packs() -> list[ve.VoicePack]:
    packs = [
        ve.VoicePack.from_manifest(server.VOICE_PACKS_DIR / str(manifest["id"]), manifest)
        for manifest in server.list_voice_packs()
    ]
    assert packs, f"no hay voice packs en {server.VOICE_PACKS_DIR}"
    return packs


def _requirements_pin(distribution: str) -> str:
    for line in VOICE_REQUIREMENTS.read_text(encoding="utf-8").splitlines():
        match = re.match(rf"^{re.escape(distribution)}==(\S+)$", line.strip())
        if match:
            return match.group(1)
    raise AssertionError(f"{VOICE_REQUIREMENTS} no fija {distribution}==<version>")


@pytest.mark.parametrize("script_name", sorted(_voice_serve_scripts()))
def test_voice_serve_script_installs_every_listed_engine(script_name: str) -> None:
    pins = _pins_of(script_name)
    # `voice:serve:piper` y la del .deb son las livianas: no traen XTTS y el servidor no ofrece esas voces.
    engines_in_use = ["piper"] if script_name.endswith((":piper", ":paquete")) else sorted({pack.engine for pack in _listed_packs()})

    missing = [
        engine
        for engine in engines_in_use
        if not any(distribution in pins for distribution in ENGINE_DISTRIBUTIONS[engine])
    ]
    assert not missing, (
        f"package.json `{script_name}` no instala el engine de voces listadas: {missing} "
        f"(necesita --with {[ENGINE_DISTRIBUTIONS[e][0] for e in missing]}; tiene {sorted(pins)})"
    )


@pytest.mark.parametrize("script_name", sorted(_voice_serve_scripts()))
def test_piper_pin_in_scripts_matches_voice_requirements(script_name: str) -> None:
    expected = _requirements_pin("piper-tts")
    pins = _pins_of(script_name)

    assert pins.get("piper-tts") == expected, (
        f"`{script_name}` lleva piper-tts=={pins.get('piper-tts')} pero "
        f"scripts/voice-requirements.txt fija {expected}: un solo dueno de la verdad"
    )


def test_every_piper_voice_is_on_disk_or_downloadable() -> None:
    """Cada voz piper listada tiene que poder resolver un .onnx real: o bien
    apunta a su propio modelo empaquetado (`model_path`, p. ej. marvin-piper,
    nunca publicado en rhasspy/piper-voices), o bien nombra una voz que ya
    está en disco o que piper sabe descargar por nombre."""
    engine = ve.PiperEngine()
    models_dir = engine._models_dir
    broken = {}
    for pack in _listed_packs():
        if pack.engine != "piper":
            continue

        local_model = engine._local_model_path(pack)
        if local_model is not None:
            if not local_model.exists() or not Path(f"{local_model}.json").exists():
                broken[pack.id] = str(local_model)
            continue

        name = engine._voice_name(pack)
        if not (models_dir / f"{name}.onnx").exists() and not ve.piper_voice_is_downloadable(name):
            broken[pack.id] = name

    assert not broken, (
        f"voces piper listadas sin modelo en {models_dir} y con nombre que piper no sabe "
        f"descargar (formato lang_REGION-nombre-calidad): {broken}"
    )


def test_voices_of_a_missing_engine_are_not_offered(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ve.importlib.util, "find_spec", lambda name: object() if name == "piper" else None)
    assert ve.engine_installed("piper")
    assert not ve.engine_installed("xtts-v2")
    monkeypatch.setattr(ve.importlib.util, "find_spec", lambda name: object())
    assert ve.engine_installed("xtts-v2") and not ve.engine_installed("otro")


def test_a_cloned_voice_without_its_recording_is_not_offered(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    original = tmp_path / "original.mp3"
    original.write_bytes(b"ID3")
    for name, source in (("con", None), ("original", original), ("sin", tmp_path / "no-esta.mp3")):
        (tmp_path / name).mkdir()
        manifest = {"id": name, "label": name, "language": "es", "engine": "xtts-v2", "reference_audio": "reference.wav"}
        if source:
            manifest["source_audio"] = str(source)
        (tmp_path / name / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    (tmp_path / "con" / "reference.wav").write_bytes(b"RIFF")
    monkeypatch.setattr(server, "VOICE_PACKS_DIR", tmp_path)
    monkeypatch.setattr(server, "engine_installed", lambda _engine: True)
    assert [pack["id"] for pack in server.usable_voice_packs()] == ["con", "original"]
