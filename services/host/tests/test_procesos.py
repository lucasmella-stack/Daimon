"""Los procesos, igual en Linux y en Windows (29/12: Daimon se instala también en Windows)."""

from __future__ import annotations

import os
import subprocess
import sys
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
