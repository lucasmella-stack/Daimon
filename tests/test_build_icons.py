"""scripts/build-icons.py es el único dueño de los íconos (escritorio y PWA; la app Android
de Capacitor se sacó el 11/11 y la móvil de Expo tiene los suyos).

El 28/9 los íconos de escritorio pasaron al monitor nuevo con `tauri icon`, pero la PWA y
Android siguieron con el logo viejo, y `build-icons.py --check` decía "todo alineado"
porque sólo miraba tamaños. Estos tests fijan las dos cosas: el master es el render del
monitor, y el chequeo mira el DIBUJO, no sólo la medida.

Pillow no está en el venv del host (el que corre esta suite): los tests usan el python3
del sistema en un subproceso y se saltean, diciendo por qué, si ahí tampoco está.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import textwrap
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "build-icons.py"
PYTHON = shutil.which("python3")


def _run(code: str) -> subprocess.CompletedProcess[str]:
    if not PYTHON:
        pytest.skip("no hay python3 en el PATH")
    probe = subprocess.run([PYTHON, "-c", "import PIL"], capture_output=True, text=True)
    if probe.returncode != 0:
        pytest.skip("el python3 del sistema no tiene Pillow")
    prelude = textwrap.dedent(
        f"""
        import importlib.util, json
        spec = importlib.util.spec_from_file_location("build_icons", {str(SCRIPT)!r})
        bi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(bi)
        """
    )
    return subprocess.run([PYTHON, "-c", prelude + textwrap.dedent(code)], capture_output=True, text=True)


def test_el_master_es_el_render_del_monitor() -> None:
    out = _run("print(json.dumps(str(bi.MASTER.relative_to(bi.ROOT))))")
    assert out.returncode == 0, out.stderr
    assert json.loads(out.stdout) == "apps/desktop/src-tauri/icons/app-icon-1024.png"


def test_cubre_escritorio_y_pwa_y_ya_no_android() -> None:
    out = _run("print(json.dumps([str(p.relative_to(bi.ROOT)) for p, _, _ in bi.TARGETS]))")
    assert out.returncode == 0, out.stderr
    targets = json.loads(out.stdout)
    assert "apps/shell/public/icons/daimon-icon-512.png" in targets
    assert "apps/shell/public/icons/daimon-maskable-512.png" in targets
    assert not [t for t in targets if t.startswith("apps/android/")]


def test_el_chequeo_mira_el_dibujo_y_no_solo_la_medida(tmp_path: Path) -> None:
    out = _run(
        f"""
        from pathlib import Path
        from PIL import Image
        tmp = Path({str(tmp_path)!r})
        master = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        for x in range(16, 48):
            for y in range(16, 48):
                master.putpixel((x, y), (70, 211, 230, 255))
        good, stale, missing = tmp / "good.png", tmp / "stale.png", tmp / "missing.png"
        targets = [(good, 32, bi.NORMAL_FILL), (stale, 32, bi.NORMAL_FILL), (missing, 32, bi.NORMAL_FILL)]
        bi.square(master, 32, bi.NORMAL_FILL).save(good)
        Image.new("RGBA", (32, 32), (200, 40, 40, 255)).save(stale)  # la medida justa, otro dibujo
        print(json.dumps([p.name for p, _ in bi.stale(master, targets)]))
        """
    )
    assert out.returncode == 0, out.stderr
    assert json.loads(out.stdout) == ["stale.png", "missing.png"]


def test_los_iconos_del_repo_estan_alineados_con_el_master() -> None:
    if not PYTHON:
        pytest.skip("no hay python3 en el PATH")
    probe = subprocess.run([PYTHON, "-c", "import PIL"], capture_output=True, text=True)
    if probe.returncode != 0:
        pytest.skip("el python3 del sistema no tiene Pillow")
    out = subprocess.run([PYTHON, str(SCRIPT), "--check"], capture_output=True, text=True)
    assert out.returncode == 0, out.stdout + out.stderr


def test_el_chequeo_tambien_mira_el_ico_y_el_icns(tmp_path: Path) -> None:
    # tauri.conf.json empaqueta icon.ico e icon.icns: si quedan viejos, el chequeo no
    # puede decir "alineado".
    out = _run(
        f"""
        from pathlib import Path
        from PIL import Image
        tmp = Path({str(tmp_path)!r})
        master = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        for x in range(16, 48):
            for y in range(16, 48):
                master.putpixel((x, y), (70, 211, 230, 255))
        good_ico, stale_ico = tmp / "good.ico", tmp / "stale.ico"
        bi.square(master, 256, bi.NORMAL_FILL).save(good_ico, sizes=bi.ICO_SIZES)
        Image.new("RGBA", (256, 256), (200, 40, 40, 255)).save(stale_ico, sizes=bi.ICO_SIZES)
        containers = [good_ico, stale_ico, tmp / "missing.icns"]
        print(json.dumps([p.name for p, _ in bi.stale_containers(master, containers)]))
        """
    )
    assert out.returncode == 0, out.stderr
    assert json.loads(out.stdout) == ["stale.ico", "missing.icns"]
