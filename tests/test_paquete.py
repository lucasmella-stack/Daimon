"""El lanzador del .deb (scripts/paquete/deb/daimon): qué deja preparado y qué no toca al actualizar."""

from __future__ import annotations

import os
import re
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
LAUNCHER = ROOT / "scripts" / "paquete" / "deb" / "daimon"
pytestmark = pytest.mark.skipif(sys.platform != "linux" or not shutil.which("flock"), reason="lanzador de Linux")


class App:
    """Un /usr/lib/daimon de mentira y la carpeta de una persona."""

    def __init__(self, base: Path) -> None:
        self.app, self.home = base / "app", base / "casa"
        self.repo = self.home / "programa"
        self.env_file = self.repo / "services/host/.env"
        self.calls = base / "llamadas"
        program = self.app / "programa"
        for name in (
            "corpora/kernel.json", "package.json", "LICENSE", "services/bot-computer/Dockerfile",
            "services/host/daimon_host/server.py", "services/host/pyproject.toml", "services/host/monkeygrab.pin",
            "services/host/monkeygrab-lite.pin", "services/host-rs/spores/a.json",
        ):  # fmt: skip
            path = program / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("v1", encoding="utf-8")
        (program / "scripts").mkdir()
        (program / "scripts/daimon").write_text(f'echo "$*" >> "{self.calls}"\necho "$DAIMON_PIPER_MODELS_DIR" > "{self.home}/voces.txt"\npwd > "{self.home}/carpeta.txt"\n', encoding="utf-8")
        for name in ("setup-workbench.py", "entorno-paquete.py"):
            shutil.copy(ROOT / "scripts" / name, program / "scripts")
        (self.app / "bin").mkdir()
        window = self.app / "bin/daimon-desktop"
        window.write_text(f'#!/bin/sh\necho "ventana host=$DAIMON_HOST_PORT voz=$DAIMON_VOICE_PORT" >> "{self.calls}"\n')
        window.chmod(0o755)
        self.version("1")

    def version(self, value: str) -> None:
        (self.app / "VERSION").write_text(value, encoding="utf-8")

    def slow_engine(self) -> None:
        """Al prender, el motor tarda un segundo en atender."""
        script = self.app / "programa/scripts/daimon"
        script.write_text(
            script.read_text(encoding="utf-8")
            + f'''if [ "$1" = up ]; then
  . services/host/.env; sleep 1; echo "motor listo" >> "{self.calls}"
  exec timeout 5 python3 -m http.server --bind 127.0.0.1 "$DAIMON_HOST_PYTHON_PORT" > /dev/null 2>&1
fi
''',
            encoding="utf-8",
        )

    def run(self, *args: str, ok: bool = True) -> str:
        env = {"PATH": os.environ["PATH"], "HOME": str(self.home.parent), "DAIMON_APP_DIR": str(self.app)}
        done = subprocess.run(
            ["bash", str(LAUNCHER), *args],
            check=False, env={**env, "DAIMON_APP_HOME": str(self.home)}, capture_output=True, text=True, timeout=60,
        )  # fmt: skip
        assert (done.returncode == 0) is ok, done.stdout + done.stderr
        return done.stdout + done.stderr

    def values(self) -> dict[str, str]:
        return dict(line.split("=", 1) for line in self.env_file.read_text().splitlines() if "=" in line)

    def log(self, expected: int) -> list[str]:
        limit = time.monotonic() + 5
        while time.monotonic() < limit:
            lines = self.calls.read_text().splitlines() if self.calls.exists() else []
            if len(lines) >= expected:
                return lines
            time.sleep(0.05)
        raise AssertionError(f"se esperaban {expected} llamadas y hay {lines}")


@pytest.fixture
def app(tmp_path: Path) -> App:
    return App(tmp_path)


def test_la_primera_vez_deja_todo_listo_en_la_carpeta_de_la_persona_y_abre(app: App) -> None:
    started = time.monotonic()
    app.run()
    values = app.values()
    assert sorted(app.log(2)) == ["up", f"ventana host={values['DAIMON_HOST_PORT']} voz={values['DAIMON_VOICE_PORT']}"]
    assert (app.repo / "services/host/.venv").readlink() == app.app / "python"
    assert (app.repo / "services/host-rs/target/release/host-rs").readlink() == app.app / "bin/host-rs"
    assert (app.repo / "PAQUETE").exists()
    # Sus datos y su configuración, aparte de los de un Daimon corrido desde el clon.
    assert values["DAIMON_DATA_DIR"] == str(app.home / "datos")
    assert values["DAIMON_CONFIG_DIR"] == str(app.home / "config")
    assert values["DAIMON_API_KEY"]
    assert app.env_file.stat().st_mode & 0o077 == 0
    assert app.home.stat().st_mode & 0o077 == 0
    assert (app.home / "carpeta.txt").read_text().strip() == str(app.repo), "por la carpeta el desinstalador reconoce los motores"
    app.run()  # la misma versión, otro día
    assert time.monotonic() - started < 10, "sólo la que recién se actualizó espera al motor"


def test_actualizar_apaga_lo_viejo_cambia_el_programa_y_respeta_lo_de_la_persona(app: App) -> None:
    app.run("status")
    before = app.values()
    app.env_file.write_text(app.env_file.read_text() + "DAIMON_LOCAL_NUCLEO=1\n", encoding="utf-8")
    model = app.repo / ".daimon-runtime/local-model.env"
    model.write_text("DAIMON_LLM_GGUF=/m/x.gguf\n", encoding="utf-8")
    (app.repo / "services/host/daimon_host/viejo.py").write_text("ya no está", encoding="utf-8")

    app.run("status")  # la misma versión: no toca nada
    assert (app.repo / "services/host/daimon_host/viejo.py").exists()

    app.version("2")
    (app.app / "programa/services/host/daimon_host/server.py").write_text("v2", encoding="utf-8")
    app.run("status")
    assert (app.repo / "services/host/daimon_host/server.py").read_text() == "v2"
    assert not (app.repo / "services/host/daimon_host/viejo.py").exists()
    assert app.values() == {**before, "DAIMON_LOCAL_NUCLEO": "1"}
    assert model.exists()
    assert app.log(4) == ["status", "status", "down", "status"]
    voices = Path((app.home / "voces.txt").read_text().strip())
    assert voices.is_relative_to(app.home) and not voices.is_relative_to(app.repo)


def test_si_se_corta_a_la_mitad_la_proxima_vez_empieza_de_nuevo(app: App) -> None:
    source = app.app / "programa/services/host-rs/spores"
    hidden = source.rename(app.app / "escondido")
    assert "no se pudo preparar" in app.run("status", ok=False)
    assert not (app.repo / "VERSION").exists()
    hidden.rename(source)
    app.run("status")
    assert (app.repo / "services/host-rs/spores/a.json").read_text() == "v1"


def test_con_un_puerto_ocupado_se_mudan_todos_juntos(app: App) -> None:
    with socket.socket() as other:
        other.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            other.bind(("127.0.0.1", 18001))
        except OSError:
            pytest.skip("el 18001 ya está ocupado en esta máquina")
        other.listen()
        app.run("status")
    values = app.values()
    whisper = int(values["DAIMON_WHISPER_PORT"])
    assert whisper != 18001
    assert int(values["DAIMON_HOST_PORT"]) - whisper == 18180 - 18001
    assert values["DAIMON_WHISPER_URL"].endswith(f":{whisper}")


def test_al_desinstalar_apaga_la_app_y_sus_motores_y_no_los_de_otro_daimon(tmp_path) -> None:
    # El motor corre desde ~/models: quedaba prendido, con el modelo en memoria, después de desinstalar.
    motor, programa = "/home/ana/models/daimon/motor/llama-server", "/home/ana/.local/share/daimon-app/programa"
    procesos = {
        "11": ("/usr/lib/daimon/bin/host-rs", "/"),
        "12": (motor, programa),
        "13": (motor, "/home/ana/daimon"),
        "14": ("/usr/bin/bash", programa),
    }
    for pid, (exe, cwd) in procesos.items():
        carpeta = tmp_path / "proc" / pid
        carpeta.mkdir(parents=True)
        (carpeta / "exe").symlink_to(exe)
        (carpeta / "cwd").symlink_to(cwd)
    guion = (LAUNCHER.parent / "prerm").read_text(encoding="utf-8").replace("/proc/", f"{tmp_path}/proc/").replace("/etc/", f"{tmp_path}/etc/")
    apagar = 'kill() { echo "$1"; }\n'

    def corrida(paso: str) -> list[str]:
        return subprocess.run(["sh", "-c", apagar + guion, "prerm", paso], capture_output=True, text=True, check=True).stdout.split()

    assert sorted(corrida("remove")) == ["11", "12"]
    assert corrida("upgrade") == []


def test_el_paquete_pide_lo_que_importan_los_ayudantes_del_sistema() -> None:
    # Corren con /usr/bin/python3: sin esto, en un Ubuntu mínimo no andaban los atajos ni ver la pantalla.
    paquetes = {"Gtk": "gir1.2-gtk-3.0", "Gdk": "gir1.2-gtk-3.0", "Gst": "gir1.2-gstreamer-1.0", "Atspi": "gir1.2-atspi-2.0",
                "Pango": "gir1.2-pango-1.0", "PangoCairo": "gir1.2-pango-1.0"}  # fmt: skip
    ayudantes = [*(ROOT / "apps/desktop/src-tauri/scripts").glob("*.py"), *(ROOT / "services/host/daimon_host/helpers").glob("*.py")]
    pedidos = {nombre for ayudante in ayudantes for nombre in re.findall(r'require_version\("(\w+)"', ayudante.read_text(encoding="utf-8"))}
    control = (LAUNCHER.parents[1] / "compilar.sh").read_text(encoding="utf-8")
    depende = next(linea for linea in control.splitlines() if linea.startswith("Depends:"))

    assert pedidos <= set(paquetes), f"falta decir qué paquete trae {pedidos - set(paquetes)}"
    assert not [p for p in ("python3-gi", "python3-gi-cairo", "python3-cairo", *(paquetes[n] for n in pedidos)) if p not in depende]


def test_el_informe_de_wsl_no_lleva_el_nombre_ni_la_carpeta(tmp_path: Path) -> None:
    script = (LAUNCHER.parents[1] / "probar-wsl.sh").read_text(encoding="utf-8")
    limpiar = next(linea for linea in script.splitlines() if linea.startswith('sed -i "s#$HOME#'))
    informe = tmp_path / "informe.txt"
    usuario = subprocess.run(["id", "-un"], capture_output=True, text=True, check=True).stdout.strip()
    informe.write_text(f"error en {tmp_path}/algo de {usuario}\n", encoding="utf-8")

    subprocess.run(["bash", "-c", limpiar], env={**os.environ, "HOME": str(tmp_path), "INFORME": str(informe)}, check=True)

    assert informe.read_text(encoding="utf-8") == "error en ~/algo de (usuario)\n"


@pytest.mark.parametrize("arguments", [["reabrir"], []], ids=["con el botón", "instalada a mano"])
def test_la_version_nueva_cierra_la_ventana_vieja_y_abre_la_suya(app: App, arguments: list[str]) -> None:
    """El programa que corre ya se reemplazó en el disco y Linux lo da por borrado.

    La suya espera al motor: recién actualizada no recuerda qué modelo estaba elegido y el primer pedido
    salía con otro.
    """
    app.run()
    app.log(2)
    window = app.app / "bin/daimon-desktop"
    script = window.read_text(encoding="utf-8")
    window.unlink()
    # Un `bash` que espera: el `sleep` de Ubuntu 26.04 mira con qué nombre lo llaman y se iba solo.
    shutil.copy(shutil.which("bash") or "/bin/bash", window)
    old = subprocess.Popen([str(window), "-c", "read"], stdin=subprocess.PIPE)
    other = subprocess.Popen(["sleep", "60"])
    try:
        time.sleep(0.2)
        window.unlink()
        window.write_text(script, encoding="utf-8")
        window.chmod(0o755)
        app.version("2")
        app.slow_engine()
        assert old.poll() is None
        app.run(*arguments)
        assert old.wait(timeout=5) != 0 and other.poll() is None
        *_, engine, opened = app.log(6)
        assert engine == "motor listo" and opened.startswith("ventana")
        assert (app.repo / "VERSION").read_text(encoding="utf-8") == "2"
    finally:
        old.kill()
        other.kill()
