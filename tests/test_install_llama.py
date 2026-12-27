"""scripts/install-llama.sh: la huella de los paquetes del motor, sin salir a internet.

Un `curl` falso en el PATH entrega un paquete armado acá; `sha256sum` y `tar` son los de verdad.
"""

from __future__ import annotations

import hashlib
import os
import subprocess
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TAG = "b99999"
ASSET = f"llama-{TAG}-bin-ubuntu-x64.tar.gz"


def _release(tmp_path: Path) -> tuple[dict[str, str], str]:
    """Un release falso con el paquete de procesador, y el entorno para instalarlo en `tmp_path`."""
    build = tmp_path / "build" / f"llama-{TAG}"
    build.mkdir(parents=True)
    server = build / "llama-server"
    server.write_text("#!/usr/bin/env bash\necho version: prueba\n", encoding="utf-8")
    server.chmod(0o755)
    served = tmp_path / "release"
    served.mkdir()
    with tarfile.open(served / ASSET, "w:gz") as tar:
        tar.add(build, arcname=build.name)
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    curl = fake_bin / "curl"
    # El último argumento es la URL y `-o` dice dónde dejarlo: lo que no está en el release, falla.
    curl.write_text(
        "#!/usr/bin/env bash\n"
        'out=""; while [ $# -gt 1 ]; do [ "$1" = "-o" ] && out="$2"; shift; done\n'
        f'src="{served}/$(basename "$1")"\n'
        '[ -f "$src" ] || exit 22\n'
        'cp "$src" "$out"\n',
        encoding="utf-8",
    )
    curl.chmod(0o755)
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(
        PATH=f"{fake_bin}:{env['PATH']}",
        DAIMON_LLAMA_VARIANT="cpu",
        INSTALL_LIB_DIR=str(tmp_path / "motor"),
        INSTALL_BIN_DIR=str(tmp_path / "motor" / "bin"),
    )
    return env, hashlib.sha256((served / ASSET).read_bytes()).hexdigest()


def _install(env: dict[str, str], **extra: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["bash", str(ROOT / "scripts" / "install-llama.sh"), TAG],
        env={**env, **extra}, capture_output=True, text=True, timeout=60, check=False,
    )


def test_con_la_huella_correcta_instala(tmp_path: Path) -> None:
    env, sha = _release(tmp_path)

    done = _install(env, DAIMON_LLAMA_SHA256=sha)

    assert done.returncode == 0, done.stdout + done.stderr
    assert (tmp_path / "motor" / "llama-server").is_file()
    assert (tmp_path / "motor" / "bin" / "llama-server").is_file()


def test_con_otra_huella_no_instala_nada(tmp_path: Path) -> None:
    env, _sha = _release(tmp_path)

    done = _install(env, DAIMON_LLAMA_SHA256="0" * 64)

    assert done.returncode != 0
    assert "no coincide con su huella" in done.stderr
    assert not (tmp_path / "motor").exists()


def test_una_huella_mala_no_se_esconde_cayendo_al_motor_de_procesador(tmp_path: Path) -> None:
    # Pedir placa sin paquete de placa cae al de procesador; con la huella mala no tiene que «arreglarse» así.
    env, _sha = _release(tmp_path)
    cuda = tmp_path / "release" / f"llama-{TAG}-bin-ubuntu-cuda-12.8-x64.tar.gz"
    cuda.write_bytes((tmp_path / "release" / ASSET).read_bytes())

    done = _install(env, DAIMON_LLAMA_VARIANT="cuda", DAIMON_LLAMA_SHA256="0" * 64)

    assert done.returncode != 0
    assert "fallback a cpu" not in done.stdout
    assert not (tmp_path / "motor").exists()


def test_sin_huella_instala_como_siempre(tmp_path: Path) -> None:
    env, _sha = _release(tmp_path)

    done = _install(env)

    assert done.returncode == 0, done.stdout + done.stderr
    assert (tmp_path / "motor" / "llama-server").is_file()
