"""Sin `cryptography` instalada el host arranca igual y sólo el correo queda apagado.

Los venvs instalados todavía no tienen la dependencia y los lanzadores no corren `uv sync`:
si el import del correo rompiera `server.py`, el host entero no levantaría. Cada caso corre
en un proceso aparte, porque el bloqueo de `cryptography` tiene que estar antes del primer
import de `daimon_host.server`. Todo va a una carpeta temporal: ni ~/.config/daimon ni la red.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

SERVICIO = Path(__file__).resolve().parents[1]

_GUION = """
import json, sys
if sys.argv[2] == "sin-cryptography":
    sys.modules["cryptography"] = None
elif sys.argv[2] == "mail-roto":
    sys.modules["daimon_host.mail.routes"] = None
from pathlib import Path
from fastapi.testclient import TestClient
from daimon_host.backends import StubBackend
from daimon_host.server import create_app

app = create_app(local_backend=StubBackend(), cloud_backend=None, config_path=Path(sys.argv[1]))
cliente = TestClient(app)
print(json.dumps({
    "correo": cliente.get("/v1/mail/status").status_code,
    "salud": cliente.get("/v1/system/health").status_code,
    "bots": cliente.get("/v1/bots").status_code,
}))
"""


def _entorno(tmp_path: Path) -> dict[str, str]:
    """Un entorno mínimo: todo lo que el host escribe cae en tmp_path."""
    return {
        "PATH": os.environ.get("PATH", ""),
        "HOME": str(tmp_path),
        "APPDATA": str(tmp_path / "appdata"),
        "LOCALAPPDATA": str(tmp_path / "localappdata"),
        "DAIMON_AUTH_DB": str(tmp_path / "auth.sqlite3"),
        "DAIMON_DATA_DIR": str(tmp_path / "data"),
        "DAIMON_AGENT_KERNEL_DB": str(tmp_path / "agent-kernel.db"),
        "DAIMON_BOTS_DB": str(tmp_path / "bots.db"),
        "DAIMON_AGENT_WORKER_ENABLED": "0",
        "DAIMON_PROJECTS_DB": str(tmp_path / "projects.db"),
        "DAIMON_PROJECTS_DATA_DIR": str(tmp_path / "project-sources"),
        "DAIMON_MONKEYGRAB_DATA_DIR": str(tmp_path / "monkeygrab"),
        "DAIMON_SENSES_CONFIG": str(tmp_path / "senses.json"),
        "DAIMON_WHISPER_CONFIG": str(tmp_path / "whisper.env"),
        "DAIMON_WHISPER_DIR": str(tmp_path / "whisper"),
        "DAIMON_MODELS_DEV_REFRESH": "0",
        "DAIMON_MISMEM_URL": "http://127.0.0.1:9",
        "DAIMON_BOTS_CLOCK": "0",
    }


def _levantar(tmp_path: Path, modo: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-c", _GUION, str(tmp_path / "host.json"), modo],
        cwd=SERVICIO,
        env=_entorno(tmp_path),
        capture_output=True,
        text=True,
        timeout=180,
    )


def test_sin_cryptography_el_host_arranca_y_el_correo_da_404(tmp_path):
    resultado = _levantar(tmp_path, "sin-cryptography")

    assert resultado.returncode == 0, resultado.stderr[-2000:]
    cuerpo = json.loads(resultado.stdout.strip().splitlines()[-1])
    assert cuerpo == {"correo": 404, "salud": 200, "bots": 200}
    assert "uv sync --inexact" in resultado.stderr


def test_con_cryptography_el_correo_esta_montado(tmp_path):
    resultado = _levantar(tmp_path, "con-cryptography")

    assert resultado.returncode == 0, resultado.stderr[-2000:]
    cuerpo = json.loads(resultado.stdout.strip().splitlines()[-1])
    assert cuerpo == {"correo": 200, "salud": 200, "bots": 200}
    assert "uv sync" not in resultado.stderr


def test_otro_modulo_roto_del_correo_frena_el_host(tmp_path):
    resultado = _levantar(tmp_path, "mail-roto")

    assert resultado.returncode != 0
    assert "daimon_host.mail.routes" in resultado.stderr
    assert "correo de Gmail apagado" not in resultado.stderr
