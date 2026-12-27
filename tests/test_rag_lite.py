"""Tests del RAG ligero (issue #170): `scripts/start-embed.sh` y
`scripts/setup-rag-lite.sh`.

Nada de esto arranca un proceso real ni baja nada por red: el embedder y el
binario de llama.cpp se reemplazan por binarios de mentira en `PATH`, y los
GGUFs por archivos vacíos. Lo que se prueba es el contrato del script: que falle
fuerte y en castellano cuando falta algo, que le pase las flags correctas al
servidor, que ponga `LD_LIBRARY_PATH` sólo para su proceso y que la instalación
sea idempotente (un binario viejo NO se acepta como "ya instalado").
"""

from __future__ import annotations

import os
import stat
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EMBED = ROOT / "scripts" / "start-embed.sh"
SETUP = ROOT / "scripts" / "setup-rag-lite.sh"


def _ejecutable(path: Path, contenido: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(contenido, encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IEXEC | stat.S_IXGRP | stat.S_IXOTH)


def _entorno(home: Path, bin_dir: Path | None = None) -> dict[str, str]:
    """Entorno sin las DAIMON_* de la sesión y sin LD_LIBRARY_PATH heredado."""
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith("DAIMON_") and k != "LD_LIBRARY_PATH"
    }
    env["HOME"] = str(home)
    if bin_dir is not None:
        env["PATH"] = f"{bin_dir}{os.pathsep}{env['PATH']}"
    return env


def _modelos(home: Path) -> Path:
    """Crea los dos GGUFs (vacíos) en la ruta por defecto del script."""
    modelos = home / "models" / "daimon" / "embeddinggemma-2"
    modelos.mkdir(parents=True)
    (modelos / "embeddinggemma-2-Q8_0.gguf").write_text("g")
    (modelos / "mmproj-embeddinggemma-2-Q8_0.gguf").write_text("p")
    return modelos


# --- start-embed.sh ---------------------------------------------------------


def test_start_embed_falla_si_falta_el_binario(tmp_path: Path) -> None:
    home = tmp_path / "home"
    home.mkdir()

    hecho = subprocess.run(
        ["bash", str(EMBED)],
        capture_output=True,
        text=True,
        timeout=60,
        env={**_entorno(home), "DAIMON_EMBED_LLAMA_SERVER": "/nonexistent/llama-server"},
    )
    salida = hecho.stdout + hecho.stderr

    assert hecho.returncode != 0, "sin binario no debe arrancar"
    assert "setup-rag-lite.sh" in salida, "debe decir cómo instalarlo"


def test_start_embed_falla_si_faltan_los_ggufs(tmp_path: Path) -> None:
    home = tmp_path / "home"
    home.mkdir()
    bin_dir = tmp_path / "bin"
    _ejecutable(bin_dir / "llama-server", "#!/usr/bin/env bash\nexit 0\n")
    modelos = home / "models" / "daimon" / "embeddinggemma-2"
    modelos.mkdir(parents=True)  # sin GGUFs

    hecho = subprocess.run(
        ["bash", str(EMBED)],
        capture_output=True,
        text=True,
        timeout=60,
        env={
            **_entorno(home, bin_dir),
            "DAIMON_EMBED_LLAMA_SERVER": str(bin_dir / "llama-server"),
            "DAIMON_EMBED_MODEL_DIR": str(modelos),
        },
    )
    salida = hecho.stdout + hecho.stderr

    assert hecho.returncode != 0
    assert "setup-rag-lite.sh" in salida


def test_start_embed_pasa_las_flags_del_embedder(tmp_path: Path) -> None:
    home = tmp_path / "home"
    home.mkdir()
    bin_dir = tmp_path / "bin"
    dump = tmp_path / "dump.txt"
    modelos = _modelos(home)

    # Binario de mentira: anota su LD_LIBRARY_PATH y su argv, y termina.
    _ejecutable(
        bin_dir / "llama-server",
        "#!/usr/bin/env bash\n"
        "{\n"
        '  printf "LD_LIBRARY_PATH=%s\\n" "${LD_LIBRARY_PATH:-}"\n'
        '  printf "%s\\n" "$@"\n'
        '} > "$DUMP"\n',
    )

    hecho = subprocess.run(
        ["bash", str(EMBED)],
        capture_output=True,
        text=True,
        timeout=60,
        env={
            **_entorno(home, bin_dir),
            "DAIMON_EMBED_LLAMA_SERVER": str(bin_dir / "llama-server"),
            "DAIMON_EMBED_MODEL_DIR": str(modelos),
            "DAIMON_EMBED_PORT": "8123",
            "DUMP": str(dump),
        },
    )

    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    lineas = dump.read_text(encoding="utf-8").splitlines()
    env_lib = lineas[0].split("=", 1)[1]
    argv = lineas[1:]

    def valor(flag: str) -> str:
        return argv[argv.index(flag) + 1]

    # Las libs del build viajan con el binario: LD_LIBRARY_PATH sólo para este proceso.
    assert env_lib == str(bin_dir)
    assert valor("-m") == str(modelos / "embeddinggemma-2-Q8_0.gguf")
    assert valor("--mmproj") == str(modelos / "mmproj-embeddinggemma-2-Q8_0.gguf")
    assert "--embedding" in argv
    assert valor("-ngl") == "0", "el embedder del perfil lite va en CPU"
    assert "--no-mmproj-offload" in argv
    assert valor("--alias") == "daimon-embed"
    assert valor("--port") == "8123"


# --- setup-rag-lite.sh ------------------------------------------------------


def test_setup_rag_lite_es_idempotente_y_no_baja_nada(tmp_path: Path) -> None:
    home = tmp_path / "home"
    home.mkdir()
    _modelos(home)
    _ejecutable(
        home / ".local" / "lib" / "daimon-embed-llama" / "llama-b11669" / "llama-server",
        '#!/usr/bin/env bash\necho "version: 0.7.0-dev (build 11669, commit 620d2225c)"\n',
    )
    bin_dir = tmp_path / "bin"
    centinela = tmp_path / "descarga-intentada"
    for tool in ("gh", "curl"):
        _ejecutable(bin_dir / tool, f'#!/usr/bin/env bash\ntouch "{centinela}"\nexit 1\n')

    hecho = subprocess.run(
        ["bash", str(SETUP)],
        capture_output=True,
        text=True,
        timeout=60,
        env=_entorno(home, bin_dir),
    )
    salida = hecho.stdout + hecho.stderr

    assert hecho.returncode == 0, salida
    assert not centinela.exists(), "todo estaba instalado: no debía bajar nada"
    assert "DAIMON_RAG_PROFILE=lite" in salida
    assert "DAIMON_EMBED_LLAMA_SERVER=" in salida


def test_setup_rag_lite_no_acepta_un_binario_viejo(tmp_path: Path) -> None:
    home = tmp_path / "home"
    home.mkdir()
    _modelos(home)
    # b10000 es anterior a b11669: no soporta la arquitectura gemma-embedding2.
    _ejecutable(
        home / ".local" / "lib" / "daimon-embed-llama" / "llama-b11669" / "llama-server",
        '#!/usr/bin/env bash\necho "version: 0.3.0-dev (build 10751, commit 3466812d1)"\n',
    )
    bin_dir = tmp_path / "bin"
    centinela = tmp_path / "descarga-intentada"
    _ejecutable(bin_dir / "gh", f'#!/usr/bin/env bash\ntouch "{centinela}"\nexit 1\n')

    hecho = subprocess.run(
        ["bash", str(SETUP)],
        capture_output=True,
        text=True,
        timeout=60,
        env=_entorno(home, bin_dir),
    )

    assert centinela.exists(), "un binario viejo debe disparar la reinstalación"
    assert hecho.returncode != 0, "si no puede reinstalar, no puede decir OK"
