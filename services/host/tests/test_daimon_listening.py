"""`listening` de scripts/daimon: decide si `up` levanta un servicio o lo deja.

18/12: con la máquina cargada, `up` vio libres :5050, :5273 y :8001 aunque estaban tomados. El RAG y
el shell no pudieron abrir el puerto y se cerraron; whisper sí (comparte el puerto), y quedaron tres
oídos en :8001 repartiéndose los dictados: el que caía en uno trabado no volvía nunca.
La causa: `ss | grep -q` con `pipefail`. grep sale en la primera coincidencia y, si `ss` todavía
tiene salida por escribir (la escribe en dos tandas), muere por SIGPIPE y la tubería da falso.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[3] / "scripts" / "daimon"

# Un `ss` como el real: la línea del puerto en la primera tanda y el resto después, cuando grep ya se fue.
FAKE_SS = """#!/usr/bin/env bash
echo "State  Recv-Q Send-Q Local Address:Port Peer Address:Port"
echo "LISTEN 0      5      127.0.0.1:8001     0.0.0.0:*"
sleep 0.3
for i in $(seq 200); do echo "LISTEN 0      4096   127.0.0.1:$((20000 + i))    0.0.0.0:*"; done
"""


def _listening(tmp_path: Path, port: int) -> int:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    ss = bin_dir / "ss"
    ss.write_text(FAKE_SS, encoding="utf-8")
    ss.chmod(0o755)
    definition = next(
        line for line in SCRIPT.read_text(encoding="utf-8").splitlines() if line.startswith("listening()")
    )
    result = subprocess.run(  # noqa: S603 - bash con un script fijo de esta prueba
        ["bash", "-c", f'set -uo pipefail; PATH="{bin_dir}:$PATH"; {definition}\nlistening {port}'],  # noqa: S607
        capture_output=True,
        timeout=10,
        check=False,
    )
    return result.returncode


def test_a_taken_port_counts_as_taken_even_if_ss_is_still_writing(tmp_path):
    assert _listening(tmp_path, 8001) == 0


def test_a_free_port_is_free(tmp_path):
    assert _listening(tmp_path, 8009) == 1
