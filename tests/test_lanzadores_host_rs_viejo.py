"""Los otros dos lanzadores también miran si host-rs quedó viejo.

`scripts/daimon` avisa en `status` (test_daimon_launcher.py). Acá van sus dos
copias: `daimon.ps1` (Windows) avisa igual, y `start-daimon-workbench.sh`, que ya
compilaba cuando faltaba el binario, compila también cuando su código es más nuevo.

Se corre la función de verdad, sacada del archivo: la de PowerShell con `pwsh` y
la de bash con `bash`. Levantar el lanzador entero arrancaría servicios.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
PS1 = ROOT / "scripts" / "daimon.ps1"
WORKBENCH = ROOT / "scripts" / "start-daimon-workbench.sh"
BASH = ROOT / "scripts" / "daimon"
AVISO = "host-rs: el binario es más viejo que su código"


def _host_rs(
    repo: Path, *, binario: float | None, fuentes: dict[str, float], exe: str
) -> None:
    base = repo / "services" / "host-rs"
    for nombre, hora in fuentes.items():
        archivo = base / nombre
        archivo.parent.mkdir(parents=True, exist_ok=True)
        archivo.write_text("// prueba\n", encoding="utf-8")
        os.utime(archivo, (hora, hora))
    if binario is not None:
        ejecutable = base / "target" / "release" / exe
        ejecutable.parent.mkdir(parents=True, exist_ok=True)
        ejecutable.write_text("", encoding="utf-8")
        ejecutable.chmod(0o755)
        os.utime(ejecutable, (binario, binario))


CASOS = [
    # (fuentes con su antigüedad en segundos respecto del binario, qué archivo se espera o None)
    ({"src/main.rs": -3600, "crates/x/src/lib.rs": 3600}, "crates/x/src/lib.rs"),
    ({"src/main.rs": -3600, "Cargo.lock": 3600}, "Cargo.lock"),
    ({"src/main.rs": -60, "Cargo.toml": -60}, None),
    # Los módulos se leen al arrancar, no se compilan; y `target/` es lo que genera cargo.
    (
        {
            "src/main.rs": -3600,
            "spores/public/uv/spore.toml": 3600,
            "target/release/build/x.rs": 3600,
        },
        None,
    ),
]


def test_los_tres_lanzadores_dicen_lo_mismo() -> None:
    assert AVISO in BASH.read_text(encoding="utf-8")
    assert AVISO in PS1.read_text(encoding="utf-8")


def _powershell_encuentra(repo: Path) -> str:
    """Saca `Get-HostRsStaleSource` del archivo y la corre contra `repo`."""
    guion = (
        "$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:PS1, [ref]$null, [ref]$null);"
        "$f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst]"
        " -and $n.Name -eq 'Get-HostRsStaleSource' }, $true);"
        'Invoke-Expression $f.Extent.Text; $repo = $env:REPO; Write-Output "[$(Get-HostRsStaleSource)]"'
    )
    hecho = subprocess.run(
        ["pwsh", "-NoProfile", "-NonInteractive", "-Command", guion],
        capture_output=True, text=True, timeout=120, check=False,
        env={**os.environ, "PS1": str(PS1), "REPO": str(repo)},
    )  # fmt: skip
    assert hecho.returncode == 0, hecho.stderr
    return hecho.stdout.strip()


SIN_PWSH = pytest.mark.skipif(
    shutil.which("pwsh") is None, reason="sin PowerShell en esta máquina"
)


@SIN_PWSH
@pytest.mark.parametrize(("fuentes", "esperado"), CASOS)
def test_powershell_encuentra_el_archivo_mas_nuevo_que_el_binario(
    tmp_path: Path, fuentes: dict[str, int], esperado: str | None
) -> None:
    ahora = time.time() - 10_000
    _host_rs(
        tmp_path,
        binario=ahora,
        fuentes={n: ahora + d for n, d in fuentes.items()},
        exe="host-rs.exe",
    )
    assert _powershell_encuentra(tmp_path) == (
        f"[services/host-rs/{esperado}]" if esperado else "[]"
    )


@SIN_PWSH
def test_powershell_sin_binario_no_avisa_de_uno_viejo(tmp_path: Path) -> None:
    _host_rs(
        tmp_path, binario=None, fuentes={"src/main.rs": time.time()}, exe="host-rs.exe"
    )
    assert _powershell_encuentra(tmp_path) == "[]"


def _workbench_dice_que_compila(repo: Path) -> bool:
    texto = WORKBENCH.read_text(encoding="utf-8")
    funcion = re.search(
        r"^host_rs_stale\(\) \{\n.*?\n\}\n", texto, re.DOTALL | re.MULTILINE
    )
    assert funcion, "start-daimon-workbench.sh ya no tiene host_rs_stale()"
    assert "if host_rs_stale; then" in texto, "la función existe pero nadie la llama"
    hecho = subprocess.run(
        ["bash", "-c", f'set -euo pipefail\nrust_dir="$1"\n{funcion.group(0)}\nhost_rs_stale', "_", str(repo / "services" / "host-rs")],
        capture_output=True, text=True, timeout=30, check=False,
    )  # fmt: skip
    assert hecho.returncode in (0, 1), hecho.stderr
    return hecho.returncode == 0


@pytest.mark.parametrize(("fuentes", "esperado"), CASOS)
def test_el_arranque_rapido_compila_cuando_el_codigo_es_mas_nuevo(
    tmp_path: Path, fuentes: dict[str, int], esperado: str | None
) -> None:
    ahora = time.time() - 10_000
    _host_rs(
        tmp_path,
        binario=ahora,
        fuentes={n: ahora + d for n, d in fuentes.items()},
        exe="host-rs",
    )
    assert _workbench_dice_que_compila(tmp_path) is (esperado is not None)


def test_el_arranque_rapido_compila_cuando_falta_el_binario(tmp_path: Path) -> None:
    _host_rs(
        tmp_path, binario=None, fuentes={"src/main.rs": time.time()}, exe="host-rs"
    )
    assert _workbench_dice_que_compila(tmp_path) is True


def _bash_encuentra(repo: Path) -> str:
    """Saca `hostrs_stale_source` de `scripts/daimon` y la corre contra `repo`."""
    texto = BASH.read_text(encoding="utf-8")
    funcion = re.search(r"^hostrs_stale_source\(\) \{.*?^\}", texto, re.S | re.M)
    assert funcion is not None
    hecho = subprocess.run(
        ["bash", "-c", f'REPO="$1"; {funcion.group(0)}\nhostrs_stale_source', "_", str(repo)],
        capture_output=True, text=True, timeout=30, check=False,
    )  # fmt: skip
    assert hecho.returncode == 0, hecho.stderr
    return hecho.stdout.strip()


def test_bash_con_el_registro_de_cargo_no_avisa_por_otro_crate(tmp_path: Path) -> None:
    """15/12: el traje tocó su crate y Cargo.lock; host-rs no cambió y el aviso seguía."""
    ahora = time.time()
    _host_rs(
        tmp_path,
        binario=ahora,
        fuentes={
            "src/main.rs": ahora - 3600,
            "crates/a/src/lib.rs": ahora - 3600,
            "crates/traje/src/lib.rs": ahora + 3600,
            "Cargo.lock": ahora + 3600,
        },
        exe="host-rs",
    )
    base = tmp_path / "services" / "host-rs"
    (base / "target" / "release" / "host-rs.d").write_text(
        f"{base}/target/release/host-rs: {base}/src/main.rs {base}/crates/a/src/lib.rs\n", encoding="utf-8"
    )

    assert _bash_encuentra(tmp_path) == ""

    usado = base / "crates" / "a" / "src" / "lib.rs"
    os.utime(usado, (ahora + 3600, ahora + 3600))
    assert _bash_encuentra(tmp_path) == str(usado)
