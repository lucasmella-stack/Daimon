"""Abrir la ventana levanta lo que esté caído, aunque el resto de los servicios siga vivo.

El 24/12/2026 el host de Python se había caído al prender la compu sin internet y reabrir Daimon no
lo levantaba: los servicios heredaban el candado del primer arranque y lo retenían mientras vivieran.
"""

from __future__ import annotations

import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
pytestmark = pytest.mark.skipif(sys.platform != "linux" or not shutil.which("flock"), reason="lanzador de Linux")


@pytest.fixture
def clone(tmp_path: Path):
    """Un clon de mentira: `daimon up` anota que lo llamaron y deja un servicio corriendo."""
    desktop = tmp_path / "scripts" / "desktop"
    desktop.mkdir(parents=True)
    shutil.copy(REPO / "scripts" / "desktop" / "launch-workbench.sh", desktop)
    (tmp_path / "scripts" / "daimon").write_text(
        f'echo up >> "{tmp_path}/ups"\nsetsid sleep 60 & echo $! >> "{tmp_path}/pids"\nsleep "${{SLOW:-0}}"\n',
        encoding="utf-8",
    )
    yield tmp_path
    for pid in (tmp_path / "pids").read_text().split():
        os.kill(int(pid), signal.SIGTERM)


def _open(clone: Path, **env: str) -> None:
    subprocess.run(
        ["bash", str(clone / "scripts/desktop/launch-workbench.sh")],
        env={**os.environ, "DAIMON_DESKTOP_BIN": "/bin/true", "DAIMON_RUN_DIR": str(clone / "run"), **env},
        check=True,
        timeout=10,
    )


def _ups(clone: Path, expected: int) -> int:
    ups = clone / "ups"
    limit = time.monotonic() + 3
    while time.monotonic() < limit:
        if ups.exists() and len(ups.read_text().split()) >= expected:
            break
        time.sleep(0.05)
    time.sleep(0.3)  # y que no aparezca uno de más
    return len(ups.read_text().split())


def test_reopening_starts_what_is_down_while_other_services_live(clone: Path) -> None:
    _open(clone)
    assert _ups(clone, 1) == 1
    _open(clone)
    assert _ups(clone, 2) == 2


def test_two_openings_at_once_start_only_once(clone: Path) -> None:
    _open(clone, SLOW="2")
    assert _ups(clone, 1) == 1
    _open(clone)
    assert _ups(clone, 2) == 1
