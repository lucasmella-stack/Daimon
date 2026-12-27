"""Overlay: protocolo con un ayudante falso y que los scripts de helpers sean válidos."""

from __future__ import annotations

import py_compile
import subprocess
import sys
from pathlib import Path

import pytest

from daimon_host.hablationx.overlay import NullOverlay, SubprocessOverlay, default_overlay


def test_null_overlay_anota_comandos_solo_si_se_pide():
    overlay = NullOverlay(record=True)
    overlay.send({"op": "say", "text": "hola"})
    overlay.close()
    assert overlay.commands == [{"op": "say", "text": "hola"}]
    silent = NullOverlay()
    silent.send({"op": "say", "text": "hola"})
    assert silent.commands == []


def test_subprocess_overlay_manda_json_por_linea(tmp_path):
    log = tmp_path / "commands.jsonl"
    helper = tmp_path / "fake_overlay.py"
    helper.write_text(
        "import json, sys\n"
        f"log = open({str(log)!r}, 'a', encoding='utf-8')\n"
        "print(json.dumps({'ev': 'ready'}), flush=True)\n"
        "for line in sys.stdin:\n"
        "    log.write(line); log.flush()\n"
        "    msg = json.loads(line)\n"
        "    if msg.get('op') == 'stop':\n"
        "        break\n",
        encoding="utf-8",
    )
    overlay = SubprocessOverlay(command=[sys.executable, "-I", str(helper)])
    overlay.send({"op": "say", "text": "mirá acá"})
    overlay.send({"op": "annotate", "kind": "circle", "x": 10, "y": 20, "w": 50, "h": 30})
    overlay.close()
    lines = log.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 3
    assert '"kind": "circle"' in lines[1]
    assert '"op": "stop"' in lines[2]


def test_scripts_de_ayudantes_compilan():
    helpers = Path(__file__).resolve().parents[1] / "daimon_host" / "helpers"
    for name in ("hablationx_overlay.py", "hablationx_portal.py"):
        py_compile.compile(str(helpers / name), doraise=True)


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="helper GTK del sistema en Linux")
def test_draw_text_acepta_color_con_alpha():
    helpers = Path(__file__).resolve().parents[1] / "daimon_host" / "helpers"
    script = f"""
import importlib.util
import cairo
spec = importlib.util.spec_from_file_location("hablationx_overlay", {str(helpers / "hablationx_overlay.py")!r})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 200, 100)
cr = cairo.Context(surface)
mod.draw_text(cr, "hola", 2, 2, 180, 15, color=(1, 1, 1, 0.5))
mod.draw_bubble(cr, "hola", 2, 2, alpha=0.5)
print("ok")
"""
    interpreter = Path("/usr/bin/python3")
    if not interpreter.exists():
        pytest.skip("no está /usr/bin/python3")
    done = subprocess.run([str(interpreter), "-I", "-c", script], capture_output=True, text=True, timeout=15)
    if "No module named 'gi'" in done.stderr or "No module named 'cairo'" in done.stderr:
        pytest.skip("sin PyGObject/Cairo en el Python del sistema")
    assert done.returncode == 0 and "ok" in done.stdout, done.stderr


def test_default_overlay_sin_display_no_arranca_ayudante(monkeypatch):
    monkeypatch.delenv("DISPLAY", raising=False)
    monkeypatch.setenv("WAYLAND_DISPLAY", "wayland-0")
    monkeypatch.setenv("DAIMON_HABLATIONX_OVERLAY", "1")
    assert isinstance(default_overlay(), NullOverlay)


def test_overlay_informa_error_del_ayudante_en_errors(tmp_path):
    import sys
    import time

    helper = tmp_path / "fake_overlay_error.py"
    helper.write_text(
        "import json, sys\n"
        "print(json.dumps({'ev': 'ready'}), flush=True)\n"
        "for line in sys.stdin:\n"
        "    print(json.dumps({'ev': 'error', 'reason': 'sin ventana'}), flush=True)\n",
        encoding="utf-8",
    )
    overlay = SubprocessOverlay(command=[sys.executable, "-I", str(helper)])
    overlay.send({"op": "say", "text": "hola"})
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline and not overlay.errors:
        time.sleep(0.02)
    overlay.close()
    assert "sin ventana" in overlay.errors


# 17/12, en la app del autor: la sesión se cerraba sola a los 0,2 s con el mouse quieto. El origen salía de la
# posición que ve XWayland, vieja si el mouse está sobre una ventana Wayland; el primer evento de la capa
# traía la posición real, lejos de esa, y la guardia lo tomaba por la mano de la persona.
@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="helper GTK del sistema en Linux")
def test_la_guardia_no_se_dispara_sola_con_un_origen_viejo():
    helpers = Path(__file__).resolve().parents[1] / "daimon_host" / "helpers"
    script = f"""
import importlib.util, types
spec = importlib.util.spec_from_file_location("hablationx_overlay", {str(helpers / "hablationx_overlay.py")!r})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.pointer_position = lambda: (0, 0)  # lo que dice XWayland: viejo
said = []
mod.print = lambda *a, **k: said.append(a[0])
ev = lambda x, y: types.SimpleNamespace(x_root=x, y_root=y)
mod.set_guard(True)
mod.on_motion(None, ev(900, 500))  # dentro de la gracia: sólo aprende dónde está
mod.GUARD["armed_at"] = 0
mod.on_motion(None, ev(904, 503))  # el pulso de la mano
quiet = list(said)
mod.on_motion(None, ev(960, 500))  # ahora sí la mueve
print("quiet=" + str(len(quiet)) + " after=" + str(len(said)))
"""
    interpreter = Path("/usr/bin/python3")
    if not interpreter.exists():
        pytest.skip("no está /usr/bin/python3")
    done = subprocess.run([str(interpreter), "-I", "-c", script], capture_output=True, text=True, timeout=15)
    if "No module named 'gi'" in done.stderr or "No module named 'cairo'" in done.stderr:
        pytest.skip("sin PyGObject/Cairo en el Python del sistema")
    assert done.returncode == 0, done.stderr
    assert "quiet=0 after=1" in done.stdout, done.stdout


# /optimus 17/12: si el ayudante de la capa se moría, el overlay se apagaba en silencio y mover el mouse ya no
# cortaba nada, con Daimon actuando y la persona sin el cursor ni la guardia.
def test_si_el_ayudante_de_la_capa_muere_avisa(tmp_path):
    import time

    script = tmp_path / "fake_overlay_dies.py"
    script.write_text("import sys\nsys.stdin.readline()\n", encoding="utf-8")
    overlay = SubprocessOverlay(command=[sys.executable, "-I", str(script)])
    heard: list[str] = []
    overlay.set_input_listener(heard.append)
    overlay.send({"op": "say", "text": "hola"})
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline and not heard:
        time.sleep(0.02)
    overlay.close()
    assert heard == ["overlay_lost"]


def test_si_la_capa_deja_de_leer_y_lo_nota_un_envio_tambien_avisa(tmp_path):
    # El primero en notar la muerte puede ser un envío (BrokenPipe) y no el lector: antes la capa quedaba
    # apagada en silencio y mover el mouse ya no cortaba (/optimus 17/12).
    import time

    script = tmp_path / "fake_overlay_deaf.py"
    script.write_text("import os, time\nos.close(0)\ntime.sleep(5)\n", encoding="utf-8")
    overlay = SubprocessOverlay(command=[sys.executable, "-I", str(script)])
    heard: list[str] = []
    overlay.set_input_listener(heard.append)
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline and not overlay.disabled:
        overlay.send({"op": "say", "text": "hola"})
        time.sleep(0.05)
    overlay.close()
    assert heard == ["overlay_lost"]


def test_cerrar_la_capa_a_proposito_no_avisa_que_se_perdio(tmp_path):
    import time

    script = tmp_path / "fake_overlay_ok.py"
    script.write_text("import sys\nfor line in sys.stdin:\n    pass\n", encoding="utf-8")
    overlay = SubprocessOverlay(command=[sys.executable, "-I", str(script)])
    heard: list[str] = []
    overlay.set_input_listener(heard.append)
    overlay.send({"op": "say", "text": "hola"})
    overlay.close()
    time.sleep(0.3)
    assert heard == []


def _guard_script(body: str) -> str:
    helpers = Path(__file__).resolve().parents[1] / "daimon_host" / "helpers"
    return f"""
import importlib.util, types
spec = importlib.util.spec_from_file_location("hablationx_overlay", {str(helpers / "hablationx_overlay.py")!r})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
said = []
mod.print = lambda *a, **k: said.append(a[0])
clock = [1000.0]
mod.time = types.SimpleNamespace(monotonic=lambda: clock[0])
{body}
print("cortes=" + str(len(said)))
"""


def _run_system_python(script: str) -> str:
    interpreter = Path("/usr/bin/python3")
    if not interpreter.exists():
        pytest.skip("no está /usr/bin/python3")
    done = subprocess.run([str(interpreter), "-I", "-c", script], capture_output=True, text=True, timeout=15)
    if "No module named 'gi'" in done.stderr or "No module named 'cairo'" in done.stderr:
        pytest.skip("sin PyGObject/Cairo en el Python del sistema")
    assert done.returncode == 0, done.stderr
    return done.stdout


# 17/12, Lucas en su escritorio: «no corta con el mouse encima del editor». Sobre una ventana nativa de Wayland
# la capa (XWayland) casi no recibe el mouse. El contador de inactividad de GNOME sí ve toda entrada: si hubo
# una después de subir la guardia (y Daimon no estaba actuando, porque la baja), es la mano de la persona.
def test_entrada_despues_de_subir_la_guardia_corta_aunque_la_capa_no_vea_el_mouse():
    out = _run_system_python(
        _guard_script(
            """
mod.set_guard(True)
clock[0] += 5.0
mod.idle_seconds = lambda: 0.1  # alguien tocó algo hace 0,1 s, cinco segundos después de subir la guardia
mod.check_activity()
"""
        )
    )
    assert "cortes=1" in out, out


def test_sin_entrada_nueva_la_guardia_no_corta():
    out = _run_system_python(
        _guard_script(
            """
mod.set_guard(True)
clock[0] += 5.0
mod.idle_seconds = lambda: 5.2  # la última entrada fue antes de subir la guardia (el gesto de Daimon)
mod.check_activity()
mod.idle_seconds = lambda: None  # sin el monitor de GNOME
mod.check_activity()
"""
        )
    )
    assert "cortes=0" in out, out


# 19/12, medido con GNOME quieto: Daimon apretó alt+Tab y el escritorio anotó entradas 0,08 y 0,39 s después de
# subir la guardia (el selector de ventanas, las teclas que se sueltan tarde). Con 0,3 s de margen la guardia
# creyó que era la persona y cerró la sesión a mitad de la tarea.
def test_una_tecla_de_daimon_que_llega_tarde_no_corta():
    out = _run_system_python(
        _guard_script(
            """
mod.set_guard(True)
clock[0] += 0.5
mod.idle_seconds = lambda: 0.11  # la última entrada fue 0,39 s después de subir la guardia
mod.check_activity()
"""
        )
    )
    assert "cortes=0" in out, out


def test_la_persona_un_segundo_despues_si_corta():
    out = _run_system_python(
        _guard_script(
            """
mod.set_guard(True)
clock[0] += 1.2
mod.idle_seconds = lambda: 0.1  # tocó algo 1,1 s después de subir la guardia
mod.check_activity()
"""
        )
    )
    assert "cortes=1" in out, out
