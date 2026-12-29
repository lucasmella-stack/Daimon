"""Los procesos, igual en Linux y en Windows (29/12: Daimon se instala también en Windows)."""

from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from daimon_host import procesos

HOST = Path(__file__).resolve().parents[1]
SLEEP = "import time; time.sleep(60)"


def _until(condition, seconds: float = 10.0) -> bool:
    limit = time.monotonic() + seconds
    while time.monotonic() < limit:
        if condition():
            return True
        time.sleep(0.05)
    return bool(condition())


def _run(code: str) -> subprocess.Popen[str]:
    return subprocess.Popen(
        [sys.executable, "-c", code], cwd=HOST, stdout=subprocess.PIPE, text=True, start_new_session=True
    )


def test_un_proceso_esta_vivo_hasta_que_termina() -> None:
    process = _run(SLEEP)
    try:
        assert procesos.alive(process.pid)
    finally:
        process.kill()
        process.wait()
    assert not procesos.alive(process.pid)
    assert procesos.alive(os.getpid())
    assert not procesos.alive(0) and not procesos.alive(-1)


def test_cortar_un_proceso_corta_tambien_lo_que_abrio() -> None:
    parent = _run(
        f"import subprocess, sys, time; print(subprocess.Popen([sys.executable, '-c', {SLEEP!r}]).pid, flush=True)\n"
        "time.sleep(60)"
    )
    assert parent.stdout is not None
    child = int(parent.stdout.readline())
    assert procesos.alive(child)
    procesos.kill_tree(parent.pid)
    parent.wait(timeout=10)
    assert _until(lambda: not procesos.alive(child))
    procesos.kill_tree(parent.pid)  # ya terminó: no es un error


def test_un_proceso_suelto_sobrevive_a_que_corten_al_que_lo_lanzo(tmp_path: Path) -> None:
    # Cambiar de modelo y actualizar reinician al host que los pidió: lo que él lanza no puede caer con él.
    log = tmp_path / "suelto.log"
    launcher = _run(
        "import sys, time; from pathlib import Path; from daimon_host import procesos\n"
        f"code = 'import os, time; print(os.environ[\"MARCA\"], flush=True); time.sleep(60)'\n"
        "env = dict(__import__('os').environ, MARCA='llegó')\n"
        f"print(procesos.start_detached([sys.executable, '-X', 'utf8', '-c', code], cwd=Path({str(tmp_path)!r}), "
        f"env=env, log=Path({str(log)!r})), flush=True)\n"
        "time.sleep(60)"
    )
    assert launcher.stdout is not None
    loose = int(launcher.stdout.readline())
    try:
        assert _until(lambda: "llegó" in log.read_text(encoding="utf-8"))
        procesos.kill_tree(launcher.pid)
        launcher.wait(timeout=10)
        time.sleep(0.3)
        assert procesos.alive(loose)
    finally:
        procesos.kill_tree(loose)


def test_lanzar_algo_que_no_existe_lo_dice(tmp_path: Path) -> None:
    with pytest.raises(OSError):
        procesos.start_detached([str(tmp_path / "no-existe")], cwd=tmp_path)


def test_encuentra_los_argumentos_de_un_programa_vivo() -> None:
    process = _run(SLEEP)
    try:
        program = Path(sys.executable).name.removesuffix(".exe")
        assert _until(lambda: any(SLEEP in args for args in procesos.command_lines(program)))
        assert procesos.command_lines("un-programa-que-no-existe") == []
    finally:
        process.kill()
        process.wait()


def test_en_windows_sin_psutil_no_se_cae_quien_pregunta(monkeypatch: pytest.MonkeyPatch) -> None:
    # Un clon puede no tenerlo, y con esto se arma la pantalla del oído.
    monkeypatch.setattr(procesos, "is_windows", lambda: True)
    monkeypatch.setitem(sys.modules, "psutil", None)
    assert procesos.command_lines("whisper-server") == []


def test_en_windows_los_scripts_corren_con_el_powershell_que_ya_viene(monkeypatch: pytest.MonkeyPatch) -> None:
    root = Path("raiz")
    monkeypatch.setattr(procesos, "is_windows", lambda: True)
    command = procesos.launcher("restart-one", "whisper", root=root)
    # Sin `Bypass`, un Windows de fábrica no corre ningún script.
    assert command[0] == "powershell.exe" and "Bypass" in command
    assert command[-3:] == [str(root / "scripts" / "daimon.ps1"), "restart-one", "whisper"]
    assert procesos.quiet() == {"creationflags": 0x08000000}

    monkeypatch.setattr(procesos, "is_windows", lambda: False)
    assert procesos.launcher("up", root=root) == ["bash", str(root / "scripts" / "daimon"), "up"]
    assert procesos.quiet() == {}


#: Lo que deja npm en `%APPDATA%\\npm` por cada programa.
_SHIM = """@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & PROGRAMA %*
"""


def _en_windows(monkeypatch: pytest.MonkeyPatch, found: dict[str, Path]) -> None:
    monkeypatch.setattr(procesos, "is_windows", lambda: True)
    monkeypatch.setattr(procesos.shutil, "which", lambda name, path=None: str(found[name]) if name in found else None)


def test_en_windows_un_programa_de_npm_se_llama_sin_pasar_por_cmd(tmp_path: Path, monkeypatch) -> None:
    # A un .cmd lo corre cmd.exe, que lee `&` y `%` del pedido como órdenes suyas.
    codex, opencode, node = tmp_path / "codex.cmd", tmp_path / "opencode.cmd", tmp_path / "nodejs" / "node.exe"
    codex.write_text(_SHIM.replace("PROGRAMA", '"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js"'))
    opencode.write_text(_SHIM.replace("PROGRAMA", '"%dp0%\\node_modules\\opencode-ai\\bin\\opencode.exe"  '))
    _en_windows(monkeypatch, {"codex": codex, "opencode": opencode, "node": node})

    script = tmp_path / "node_modules" / "@openai" / "codex" / "bin" / "codex.js"
    assert procesos.runnable(["codex", "exec", "a & calc.exe"], {}) == [str(node), str(script), "exec", "a & calc.exe"]
    program = tmp_path / "node_modules" / "opencode-ai" / "bin" / "opencode.exe"
    assert procesos.runnable(["opencode", "run", "50%"], {}) == [str(program), "run", "50%"]


def test_en_windows_un_cmd_cualquiera_no_recibe_lo_que_cmd_leeria_como_orden(tmp_path: Path, monkeypatch) -> None:
    npm, git = tmp_path / "npm.cmd", tmp_path / "git.exe"
    npm.write_text(
        '@ECHO OFF\nSET "NPM_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npm-cli.js"\n"%NODE_EXE%" "%NPM_CLI_JS%" %*\n'
    )
    _en_windows(monkeypatch, {"npm": npm, "git": git})

    assert procesos.runnable(["npm", "run", "test:unit"], {}) == [str(npm), "run", "test:unit"]
    for wrong in ("a&calc", "a|b", "%PATH%", "a\nb", "^", "!x!", ">x"):
        with pytest.raises(ValueError, match="npm"):
            procesos.runnable(["npm", "run", wrong], {})
    assert procesos.runnable(["git", "log", "--format=%h"], {}) == [str(git), "log", "--format=%h"]
    assert procesos.runnable(["no-esta", "x"], {}) == ["no-esta", "x"]
    # Windows corta el comando a los 32.767 caracteres con un error que no dice nada.
    with pytest.raises(ValueError, match="demasiado largo"):
        procesos.runnable(["git", "x" * 32_100], {})


@pytest.mark.skipif(os.name != "nt", reason="sólo Windows abre un .cmd")
def test_un_cmd_de_verdad_arranca_por_su_nombre(tmp_path: Path) -> None:
    (tmp_path / "saluda.cmd").write_text("@echo hola %1\n")
    env = {**os.environ, "PATH": f"{tmp_path};{os.environ['PATH']}"}
    done = subprocess.run(
        procesos.runnable(["saluda", "ana"], env), env=env, capture_output=True, text=True, check=True
    )
    assert done.stdout.strip() == "hola ana"


def test_reemplazar_un_archivo_en_windows_insiste_mientras_otro_lo_lee(tmp_path: Path, monkeypatch) -> None:
    target, temporary = tmp_path / "datos.json", tmp_path / "datos.tmp"
    target.write_text("viejo")
    temporary.write_text("nuevo")
    real, tries = os.replace, []

    def busy(source, destination) -> None:
        tries.append(1)
        if len(tries) < 3:
            raise PermissionError(5, "Acceso denegado")
        real(source, destination)

    monkeypatch.setattr(procesos.os, "replace", busy)
    monkeypatch.setattr(procesos, "is_windows", lambda: True)
    procesos.swap(temporary, target)
    assert target.read_text() == "nuevo" and len(tries) == 3

    monkeypatch.setattr(procesos, "is_windows", lambda: False)
    tries.clear()
    temporary.write_text("otro")
    with pytest.raises(PermissionError):  # en Linux es un permiso de verdad: no se insiste
        procesos.swap(temporary, target)


@pytest.mark.skipif(os.name != "nt", reason="sólo Windows no deja reemplazar un archivo abierto")
def test_un_archivo_que_otro_tiene_abierto_se_reemplaza_cuando_lo_suelta(tmp_path: Path) -> None:
    target, temporary = tmp_path / "datos.json", tmp_path / "datos.tmp"
    target.write_text("viejo")
    temporary.write_text("nuevo")
    reader = target.open()
    threading.Timer(0.2, reader.close).start()
    procesos.swap(temporary, target)
    assert target.read_text() == "nuevo"
