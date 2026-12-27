"""`clean_env` de scripts/daimon: el entorno con el que arrancan los servicios.

Los servicios abren el navegador (Conectar de Conexiones, Gmail) con `xdg-open`.
Con Chromium o Firefox instalados como snap, su .desktop vive en
/var/lib/snapd/desktop: sin esa carpeta en XDG_DATA_DIRS el sistema no encuentra el
navegador por defecto y abría el enlace de autorización en el editor de texto
(gnome-text-editor, 8/12).
"""

import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]


def _env_de_los_servicios(extra: dict[str, str]) -> dict[str, str]:
    script = (
        f"source <(sed -n '/^clean_env() {{/,/^}}/p' {REPO / 'scripts' / 'daimon'})\n"
        "clean_env env"
    )
    base = {"PATH": "/usr/bin:/bin", "HOME": "/tmp", **extra}
    salida = subprocess.run(["bash", "-c", script], env=base, capture_output=True, text=True, check=True).stdout
    return dict(linea.split("=", 1) for linea in salida.splitlines() if "=" in linea)


def test_los_servicios_encuentran_los_navegadores_instalados_como_snap_o_flatpak():
    dirs = _env_de_los_servicios({})["XDG_DATA_DIRS"].split(":")
    assert "/var/lib/snapd/desktop" in dirs
    assert "/var/lib/flatpak/exports/share" in dirs
    assert dirs[:2] == ["/usr/local/share", "/usr/share"]


def test_no_hereda_el_entorno_de_una_terminal_snap():
    # La terminal de VS Code (snap) trae sus propias rutas: con ellas GTK y la voz se rompían.
    env = _env_de_los_servicios(
        {
            "XDG_DATA_DIRS": "/snap/code/123/usr/share",
            "GTK_PATH": "/snap/code/123/usr/lib/gtk-3.0",
            "SNAP": "/snap/code/123",
            "SNAP_NAME": "code",
        }
    )
    assert "/snap/code/123/usr/share" not in env["XDG_DATA_DIRS"]
    assert "GTK_PATH" not in env
    assert "SNAP" not in env and "SNAP_NAME" not in env
