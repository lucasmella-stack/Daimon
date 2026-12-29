"""Lo que el host le pide al sistema sobre otros procesos, igual en Linux y en Windows.

Sólo biblioteca estándar: `usar_modelo.py` lo usa con el entorno del host a medio reiniciar.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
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


#: Lo último que hace el `.cmd` de un programa puesto con npm: `"%dp0%\\node_modules\\…\\codex.js" %*`.
_NPM_SHIM = re.compile(r'"%(?:~dp0|dp0%)\\?([^"%]+\.(?:js|cjs|mjs|exe))"\s+%\*', re.IGNORECASE)
#: Lo que `cmd.exe` interpreta aunque vaya dentro de un argumento: ahí las comillas no alcanzan.
_CMD_SYNTAX = re.compile(r"[&|<>^%!\r\n]")
#: Lo que Windows le deja medir a un comando entero, con el programa y sus comillas (32.767).
_LONGEST_COMMAND = 32_000


def is_windows() -> bool:
    return os.name == "nt"


def swap(temporary: str | Path, target: str | Path) -> None:
    """`os.replace`, que en Windows falla mientras otro lee `target` (o lo mira el antivirus): ahí se insiste."""
    for wait in (0.01, 0.02, 0.05, 0.1, 0.2, 0.4, 0.8) if is_windows() else ():
        try:
            return os.replace(temporary, target)
        except PermissionError:
            time.sleep(wait)
    os.replace(temporary, target)


def runnable(args: list[str], env: Mapping[str, str]) -> list[str]:
    """`args` con el programa que Windows sabe abrir: ahí `npm` o `codex` son un `.cmd`, y por el nombre solo no aparecen.

    A un `.cmd` lo corre `cmd.exe`, que lee `&` o `%` como órdenes aunque estén en un argumento. Del de un
    programa puesto con npm se saca a qué archivo llama, y se llama a ése sin pasar por ahí.

    Raises:
        ValueError: Es otro `.cmd` y un argumento trae algo que `cmd.exe` tomaría como otro comando, o el pedido es
            más largo de lo que Windows le deja a un comando.
    """
    if not is_windows():
        return args
    if len(subprocess.list2cmdline(args)) > _LONGEST_COMMAND:
        raise ValueError(f"el pedido a {args[0]} es demasiado largo para Windows: sacale algún adjunto o achicalo")
    program = shutil.which(args[0], path=env.get("PATH")) or args[0]
    if not program.lower().endswith((".cmd", ".bat")):
        return [program, *args[1:]]
    shim = _NPM_SHIM.search(Path(program).read_text(encoding="utf-8", errors="replace"))
    if shim:
        folder = Path(program).parent
        target = str(folder.joinpath(*shim[1].split("\\")))
        if target.lower().endswith(".exe"):
            return [target, *args[1:]]
        beside = folder / "node.exe"
        node = str(beside) if beside.is_file() else shutil.which("node", path=env.get("PATH"))
        if node:
            return [node, target, *args[1:]]
    if unsafe := next((arg for arg in args[1:] if _CMD_SYNTAX.search(arg)), None):
        raise ValueError(
            f"con {args[0]} en Windows un argumento no puede llevar & | < > ^ % ! ni otro renglón: {unsafe[:80]!r}"
        )
    return [program, *args[1:]]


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
        try:
            import psutil  # viene con el Daimon instalado (extra `workbench`); en un clon puede faltar
        except ImportError:
            return []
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
