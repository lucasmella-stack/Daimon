"""build_spores.py no puede abortar cuando el compilador falla sin imprimir nada.

Issue #180: `(r.stderr or r.stdout).strip().splitlines()[-1]` revienta con IndexError
si el compilador sale con error pero no escribe ni una línea (señal, OOM). El script
debe contar el fallo y seguir, terminando con código de salida != 0 — nunca con un
traceback. Acá ejecutamos el bucle REAL de main() con un compilador stub (el
`.venv/bin/python` que el script invoca) que sale 1 sin imprimir.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_spores.py"


def test_compilador_falla_sin_salida_no_revienta(tmp_path: Path) -> None:
    # ParasitCortex falso: el script usa <pc>/.venv/bin/python como intérprete y
    # <pc>/scripts/knowledge_injection/compile_spore.py como compilador. El stub
    # de python sale 1 sin emitir nada por stdout/stderr (simula señal/OOM).
    pc = tmp_path / "ParasitCortex"
    (pc / "scripts" / "knowledge_injection").mkdir(parents=True)
    (pc / "scripts" / "knowledge_injection" / "compile_spore.py").write_text("")
    venv_bin = pc / ".venv" / "bin"
    venv_bin.mkdir(parents=True)
    stub = venv_bin / "python"
    stub.write_text("#!/usr/bin/env bash\nexit 1\n")
    stub.chmod(0o755)

    # --only uv limita el bucle a un corpus real; el out_dir cae dentro del tmp,
    # así que la caché está vacía y el compilador se invoca de verdad.
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "--parasitcortex", str(pc), "--only", "uv"],
        capture_output=True, text=True, check=False,
    )

    # El fallo se cuenta y el script sale != 0, pero sin IndexError ni traceback.
    assert "IndexError" not in result.stderr, result.stderr
    assert result.returncode == 1, (result.returncode, result.stdout, result.stderr)
    assert "FALLO" in result.stdout
    assert "sin salida" in result.stdout
    assert "failed=1" in result.stdout
