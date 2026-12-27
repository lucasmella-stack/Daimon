"""Un papel apagado por el traje no se levanta: los lanzadores lo respetan.

Corren los scripts reales en un repo temporal, con un llama-server falso que deja una marca si se
ejecuta. Ningún motor real arranca: si la marca aparece, el lanzador levantó algo.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _repo(tmp_path: Path) -> Path:
    (tmp_path / "scripts").mkdir()
    for nombre in ("start-nucleo.sh", "start-llm.sh"):
        shutil.copy(ROOT / "scripts" / nombre, tmp_path / "scripts" / nombre)
    return tmp_path


def _llama_falso(tmp_path: Path) -> tuple[Path, Path]:
    """Un `llama-server` que, si se ejecuta, deja su marca. Devuelve (ruta, marca)."""
    marca = tmp_path / "se-levanto"
    binario = tmp_path / "llama-server"
    binario.write_text(f"#!/bin/sh\ntouch '{marca}'\n", encoding="utf-8")
    binario.chmod(0o755)
    return binario, marca


def _entorno(**extra: str) -> dict[str, str]:
    """El entorno sin variables DAIMON_ de la sesión: sólo lo que el test pide."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(extra)
    return env


def _correr(repo: Path, script: str, env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(repo / "scripts" / script)],
        capture_output=True,
        text=True,
        timeout=60,
        env=env,
    )


def test_codigo_apagado_sale_sin_levantar_nada(tmp_path: Path):
    repo = _repo(tmp_path)
    binario, marca = _llama_falso(tmp_path)

    hecho = _correr(
        repo,
        "start-llm.sh",
        _entorno(
            DAIMON_LLM_APAGADO="1",
            DAIMON_LLAMA_BIN=str(binario),
            # Sin configuración de modelo, para que no se lea nada de la máquina.
            DAIMON_LOCAL_MODEL_CONFIG=str(tmp_path / "no-existe.env"),
            DAIMON_MODEL_DIR=str(tmp_path / "modelos"),
        ),
    )

    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    assert "código apagado por el traje" in hecho.stdout
    assert not marca.exists(), "el código apagado no puede levantar llama-server"


def test_charla_apagada_no_cae_al_gguf_por_defecto(tmp_path: Path):
    repo = _repo(tmp_path)
    binario, marca = _llama_falso(tmp_path)
    modelos = tmp_path / "modelos" / "nucleo"
    modelos.mkdir(parents=True)
    # Los tres están en disco: el por defecto de la charla existiría y se serviría si se cayera a él.
    for nombre in (
        "gemma-4-E2B_q4_0-it.gguf",
        "GLM-OCR-Q8_0.gguf",
        "mmproj-GLM-OCR-Q8_0.gguf",
        "Qwen3VL-2B-Instruct-Q4_K_M.gguf",
        "mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf",
    ):
        (modelos / nombre).write_bytes(b"x")
    preset = tmp_path / "preset" / "nucleo-models.ini"

    hecho = _correr(
        repo,
        "start-nucleo.sh",
        _entorno(
            DAIMON_NUCLEO_CONFIG=str(tmp_path / "no-existe.env"),
            DAIMON_NUCLEO_PRESET=str(preset),
            DAIMON_NUCLEO_BIN=str(binario),
            DAIMON_MODEL_DIR=str(tmp_path / "modelos"),
            DAIMON_CHARLA_APAGADO="1",
        ),
    )

    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    texto = preset.read_text(encoding="utf-8")
    assert "[daimon-charla]" not in texto
    assert "[daimon-ocr]" in texto and "[daimon-vista]" in texto
