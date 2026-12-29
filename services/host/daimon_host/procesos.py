"""Lo que el host le pide al sistema sobre otros procesos, igual en Linux y en Windows.

Sólo biblioteca estándar: `usar_modelo.py` lo usa con el entorno del host a medio reiniciar.
"""

from __future__ import annotations

import contextlib
import json
import os
import signal
import subprocess
import sys
from collections.abc import Mapping
from pathlib import Path

from .paths import DAIMON_ROOT

#: Sin la ventana negra de consola: el proceso (y los que él abra) usan una escondida.
_NO_WINDOW = 0x08000000
_NEW_GROUP = 0x00000200

#: El intermediario de `start_detached` en Windows: arranca el programa, dice su número y termina.
_LAUNCH_AND_LEAVE = """
import json, subprocess, sys
args, cwd, env, log, flags = json.loads(sys.stdin.read())
out = open(log, "ab") if log else subprocess.DEVNULL
print(subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=out, creationflags=flags).pid)
"""


def is_windows() -> bool:
    return os.name == "nt"


def quiet() -> dict[str, int]:
    """Para `subprocess`: que un programa de consola no abra su ventana en Windows."""
    return {"creationflags": _NO_WINDOW} if is_windows() else {}


def alive(pid: int) -> bool:
    """Si ese proceso existe.

    En Windows no sirve `os.kill(pid, 0)`: ahí 0 es Ctrl+C, y se lo manda a la consola del propio host.
    """
    if pid <= 0:
        return False
    if is_windows():
        return _alive_windows(pid)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True  # existe, aunque sea de otro usuario
    return True


def _alive_windows(pid: int) -> bool:
    import ctypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined]
    kernel.OpenProcess.restype = ctypes.c_void_p
    kernel.WaitForSingleObject.argtypes = (ctypes.c_void_p, ctypes.c_ulong)
    kernel.CloseHandle.argtypes = (ctypes.c_void_p,)
    # SYNCHRONIZE: alcanza para preguntar si terminó.
    handle = kernel.OpenProcess(0x00100000, False, pid)
    if not handle:
        return ctypes.get_last_error() == 5  # type: ignore[attr-defined]  # sin permiso: existe
    try:
        return kernel.WaitForSingleObject(handle, 0) == 0x102  # sigue corriendo
    finally:
        kernel.CloseHandle(handle)


def command_lines(program: str, proc: Path = Path("/proc")) -> list[list[str]]:
    """Con qué argumentos corre cada `program` vivo (el primero es el programa)."""
    if is_windows():
        import psutil  # viene con el Daimon instalado (extra `workbench`)

        found = []
        for process in psutil.process_iter(["name", "cmdline"]):
            if (process.info["name"] or "").lower() == f"{program}.exe":
                found.append(process.info["cmdline"] or [])
        return found
    try:
        entries = [entry for entry in proc.iterdir() if entry.name.isdigit()]
    except OSError:
        return []
    found = []
    for entry in entries:
        try:
            argv = (entry / "cmdline").read_bytes().split(b"\0")
        except OSError:
            continue  # el proceso murió entre listar y leer
        args = [arg.decode("utf-8", "replace") for arg in argv if arg]
        if args and Path(args[0]).name == program:
            found.append(args)
    return found


def kill_tree(pid: int) -> None:
    """Corta un proceso lanzado con `start_new_session=True`, con todo lo que abrió."""
    if is_windows():
        subprocess.run(
            ["taskkill", "/T", "/F", "/PID", str(pid)],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False, **quiet(),
        )  # fmt: skip
        return
    with contextlib.suppress(ProcessLookupError):
        os.killpg(pid, signal.SIGKILL)


def powershell(script: str, *arguments: str) -> list[str]:
    """Cómo se corre un script de Daimon en Windows. Sin `Bypass` no corre ninguno; `pwsh` hay que instalarlo."""
    return [
        "powershell.exe",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script,
        *arguments,
    ]


def launcher(*arguments: str, root: Path = DAIMON_ROOT) -> list[str]:
    """El lanzador de los servicios (`up`, `down`, `restart-one whisper`…) para este sistema."""
    if is_windows():
        return powershell(str(root / "scripts" / "daimon.ps1"), *arguments)
    return ["bash", str(root / "scripts" / "daimon"), *arguments]


def start_detached(args: list[str], *, cwd: Path, env: Mapping[str, str] | None = None, log: Path | None = None) -> int:
    """Arranca un proceso que sobrevive a que apaguen este, y devuelve su número.

    Reiniciar el host lo corta con todo lo que cuelga de él. En Linux alcanza con darle su sesión; en
    Windows lo que cuelga se decide por quién lo abrió, así que lo abre un intermediario que termina.
    """
    environment = dict(os.environ if env is None else env)
    if is_windows():
        order = json.dumps([args, str(cwd), environment, str(log) if log else None, _NO_WINDOW | _NEW_GROUP])
        done = subprocess.run(
            [sys.executable, "-c", _LAUNCH_AND_LEAVE],
            input=order, capture_output=True, text=True, encoding="utf-8", timeout=30, check=False, **quiet(),
        )  # fmt: skip
        if done.returncode != 0:
            raise OSError(done.stderr.strip().splitlines()[-1] if done.stderr.strip() else "no arrancó")
        return int(done.stdout)
    out = log.open("ab") if log else subprocess.DEVNULL
    try:
        process = subprocess.Popen(  # noqa: S603 — programas del propio Daimon
            args, cwd=cwd, env=environment, stdin=subprocess.DEVNULL, stdout=out, stderr=out, start_new_session=True,
        )  # fmt: skip
    finally:
        if not isinstance(out, int):
            out.close()
    return process.pid
