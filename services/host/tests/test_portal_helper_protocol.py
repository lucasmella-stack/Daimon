"""El ayudante real del portal (Hablationx y las manos), en lo que se puede probar sin el diálogo del sistema.

Abrir la sesión del portal muestra el diálogo de permiso (lo acepta la persona): eso se
prueba a mano. Acá, que el protocolo no se cuelgue ni haga nada antes de tener permiso.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from daimon_host.linux_hands import HELPER, SYSTEM_PYTHON

#: Lo que el ayudante pide apenas arranca: PyGObject, GStreamer y el bus de la sesión.
NEEDS = """
import gi
gi.require_version("Gst", "1.0")
from gi.repository import Gio, Gst
Gio.bus_get_sync(Gio.BusType.SESSION, None)
"""
needs_system_gi = pytest.mark.skipif(
    shutil.which(SYSTEM_PYTHON) is None
    or subprocess.run([SYSTEM_PYTHON, "-c", NEEDS], capture_output=True, timeout=20).returncode != 0,
    reason="el ayudante pide python3-gi, gir1.2-gstreamer-1.0 y una sesión de escritorio",
)


def talk(lines: list[dict], tmp_path: Path) -> list[dict]:
    done = subprocess.run(
        [SYSTEM_PYTHON, "-I", str(HELPER), str(tmp_path / "token")],
        input="".join(json.dumps(line) + "\n" for line in lines),
        capture_output=True,
        text=True,
        timeout=20,
        cwd="/",
    )
    assert done.returncode == 0, done.stderr
    return [json.loads(line) for line in done.stdout.splitlines() if line.strip()]


@needs_system_gi
def test_antes_de_abrir_la_sesión_no_mueve_nada(tmp_path: Path):
    replies = talk(
        [{"op": "motion", "stream": 1, "x": 1.0, "y": 1.0}, {"op": "keysym", "keysym": 97, "down": True}], tmp_path
    )

    assert [r["ev"] for r in replies] == ["error", "error"]
    assert "sesión" in replies[0]["reason"]


@needs_system_gi
def test_una_orden_desconocida_o_rota_contesta_error_y_sigue(tmp_path: Path):
    done = subprocess.run(
        [SYSTEM_PYTHON, "-I", str(HELPER), str(tmp_path / "token")],
        input='no es json\n{"op": "bailar"}\n',
        capture_output=True,
        text=True,
        timeout=20,
        cwd="/",
    )
    replies = [json.loads(line) for line in done.stdout.splitlines()]
    assert [r["ev"] for r in replies] == ["error", "error"]
    assert done.returncode == 0


@needs_system_gi
def test_sin_órdenes_sale_enseguida_y_no_deja_token(tmp_path: Path):
    assert talk([], tmp_path) == []
    assert not (tmp_path / "token").exists()


@needs_system_gi
def test_un_cuadro_suelto_antes_de_abrir_la_sesión_contesta_error(tmp_path: Path):
    replies = talk([{"op": "frame", "max_width": 640}], tmp_path)

    assert [r["ev"] for r in replies] == ["error"]
    assert "sesión" in replies[0]["reason"]


# 17/12: con `videorate` a secas, cada cuadro quedaba retenido hasta que llegara el siguiente; GNOME manda cuadros
# sólo cuando algo cambia, así que el efecto de un gesto aparecía en la captura 0,85–1,29 s tarde (0,12–0,22 s
# con drop-only). drop-only conserva el tope de cuadros por segundo sin retener.
def test_la_captura_continua_no_retiene_el_ultimo_cuadro():
    from pathlib import Path

    source = (Path(__file__).resolve().parents[1] / "daimon_host" / "helpers" / "hablationx_portal.py").read_text()
    rates = [line for line in source.splitlines() if "videorate" in line and "pipewiresrc" not in line]
    assert rates, "se esperaba el tope de cuadros por segundo"
    assert all("drop-only=true" in line for line in rates), rates
    assert "max-buffers=1" in source
