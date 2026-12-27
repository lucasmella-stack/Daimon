"""El ayudante que dibuja la estela (`apps/desktop/src-tauri/scripts/estela_overlay.py`), como
proceso de verdad: lo lanza el Rust con `/usr/bin/python3 -I -c` y le habla por stdin/stdout.

Nunca se le manda `start`: eso prende la capa que toma el mouse sobre las pantallas.
Necesita XWayland (DISPLAY): sin pantalla se saltea y lo dice.
"""

from __future__ import annotations

import json
import os
import select
import subprocess
import time
from pathlib import Path

import pytest

SCRIPT = (
    Path(__file__).resolve().parent.parent
    / "apps/desktop/src-tauri/scripts/estela_overlay.py"
)
PYTHON = "/usr/bin/python3"

pytestmark = pytest.mark.skipif(
    not os.environ.get("DISPLAY"), reason="la estela necesita XWayland (sin DISPLAY)"
)


def run(orders: str) -> subprocess.CompletedProcess[str]:
    """Le da las órdenes con la entrada abierta, como el Rust, y después la cierra.

    Si la entrada llega cerrada de entrada, el ayudante ve el cierre antes que las órdenes y
    se va sin leerlas: el test no probaría nada.
    """
    # El color lo recibe del Rust desde la PR #253; antes la variable no se lee y no molesta.
    env = dict(os.environ, DAIMON_ESTELA_COLOR="#e8ff2e")
    helper = subprocess.Popen(
        [PYTHON, "-I", "-c", SCRIPT.read_text(encoding="utf-8")],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        cwd="/",
        env=env,
    )
    assert helper.stdin is not None and helper.stdout is not None
    # Listo antes de hablarle, como espera el Rust (que espera 3 s). Si no llega, falla: no
    # se queda colgado.
    ready, _, _ = select.select([helper.stdout], [], [], 10)
    if not ready:
        helper.kill()
        pytest.fail("el ayudante no dijo que estaba listo en 10 s")
    first = helper.stdout.readline()
    helper.stdin.write(orders)
    helper.stdin.flush()
    # Tiempo para que lea las órdenes antes del cierre: el ayudante no contesta a ninguna, así
    # que esto no distingue "las ignoró" de "no las leyó". Lo que sí caza es una orden que lo
    # rompe (traza en stderr, ver `calm`): comprobado rompiéndolo a propósito.
    time.sleep(1.0)
    out, err = helper.communicate(timeout=20)
    return subprocess.CompletedProcess(helper.args, helper.returncode, first + out, err)


def events(out: str) -> list[dict]:
    return [json.loads(line) for line in out.splitlines() if line.strip()]


def calm(done: subprocess.CompletedProcess[str]) -> None:
    """Terminó bien y sin trazas: una excepción dentro de un callback de GLib se imprime y el
    bucle sigue, así que el código de salida solo no alcanza."""
    assert done.returncode == 0, done.stderr
    assert "Traceback" not in done.stderr, done.stderr


def test_dice_que_esta_listo_y_termina_cuando_se_le_cierra_la_entrada() -> None:
    done = run("")
    calm(done)
    assert events(done.stdout) == [{"ev": "ready"}]


def test_lo_que_no_es_una_orden_se_ignora_sin_romper_nada() -> None:
    # `ping` es lo que manda el Rust para dejarlo listo antes del permiso de pantalla.
    done = run("ping\nbasura\nstart\nstart rojo\n")
    calm(done)
    assert events(done.stdout) == [{"ev": "ready"}]


def test_stop_sin_haber_empezado_no_hace_nada() -> None:
    done = run("stop\nstop\n")
    calm(done)
    assert events(done.stdout) == [{"ev": "ready"}]


def helper_fn(call: str) -> object:
    """Corre una función del ayudante sin prenderlo: se carga como módulo (no como `__main__`,
    que es como lo lanza el Rust) y no arma ventanas ni toma el mouse."""
    probe = (
        "import json, runpy, sys\n"
        f"ns = runpy.run_path({str(SCRIPT)!r}, run_name='estela_probe')\n"
        f"print(json.dumps({call}))\n"
    )
    env = dict(os.environ, DAIMON_ESTELA_COLOR="#e8ff2e")
    done = subprocess.run(
        [PYTHON, "-I", "-c", probe],
        check=False,
        capture_output=True,
        text=True,
        timeout=20,
        cwd="/",
        env=env,
    )
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


def test_la_capa_deja_libre_la_pantallita_para_apagarla_con_el_dedo() -> None:
    # Lucas, 19/12: con la estela prendida, volver a tocar el dedo de la pantallita no la
    # apagaba: la capa tapaba toda la pantalla y se comía el clic.
    inside = helper_fn(
        "[ns['input_region']((0, 0, 1920, 1080), (100, 200, 172, 172)).contains_point(150, 250),"
        " ns['input_region']((0, 0, 1920, 1080), (100, 200, 172, 172)).contains_point(50, 50),"
        " ns['input_region']((0, 0, 1920, 1080), None).contains_point(150, 250)]"
    )
    assert inside == [False, True, True]


def test_el_hueco_se_ubica_en_la_pantalla_de_cada_capa() -> None:
    # La segunda pantalla empieza en x=1920: el hueco en (2000, 100) es su (80, 100).
    inside = helper_fn(
        "[ns['input_region']((1920, 0, 1280, 1024), (2000, 100, 50, 50)).contains_point(90, 110),"
        " ns['input_region']((1920, 0, 1280, 1024), (2000, 100, 50, 50)).contains_point(2010, 110)]"
    )
    assert inside == [False, False]


def test_el_hueco_se_lee_de_la_orden_y_lo_que_no_es_hueco_lo_borra() -> None:
    parsed = helper_fn(
        "[ns['parse_hole'](['10', '20', '30', '40']), ns['parse_hole']([]),"
        " ns['parse_hole'](['10', 'x', '30', '40']), ns['parse_hole'](['1', '2', '0', '4'])]"
    )
    assert parsed == [[10, 20, 30, 40], None, None, None]


def test_la_orden_del_hueco_no_rompe_nada() -> None:
    done = run("hole 10 20 30 40\nhole\nhole a b c d\n")
    calm(done)
    assert events(done.stdout) == [{"ev": "ready"}]
