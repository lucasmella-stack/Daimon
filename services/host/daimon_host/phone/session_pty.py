"""La consola real de una sesión de Código desde el teléfono.

Un pty con bash en la copia de la sesión, para la terminal de xterm.js del teléfono (Lucas, 25/11:
«tiene que verse una terminal tal cual para poder trabajar directo»). No usa websockets: la salida se
guarda acá y el teléfono la lee en vivo por SSE desde la posición que ya tiene (así se retoma si se
corta); las teclas llegan en pedidos chicos.

Las guardas: entorno sin secretos (`child_env`) y tope de memoria del árbol de procesos (`memory_guard`). Además: hasta `per_session`
consolas por sesión, una sesión no ve las de otra, y la que nadie usa en `idle_s` se cierra sola.
Un vigía las recorre cada `watch_s`: el tope de memoria y la inactividad no esperan a que la consola
escriba algo ni a que alguien abra otra.
"""

from __future__ import annotations

import contextlib
import logging
import os
import signal
import struct
import subprocess
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path

from ..agents.memory_guard import limit_mb_from_env, tree_pids, tree_rss_bytes
from ..child_env import sanitized_child_environment

try:
    import fcntl
    import termios
except ImportError:  # Windows no las tiene: `PtyManager.open` lo dice, y el host arranca igual
    fcntl = termios = None  # type: ignore[assignment]

logger = logging.getLogger(__name__)

#: Lo que se guarda de la salida para quien se reconecta (lo más nuevo).
BUFFER_BYTES = 512 * 1024
_READ = 64 * 1024


class PtyLimit(RuntimeError):
    """No se puede abrir otra consola en esa sesión; el mensaje es para la persona."""


@dataclass(frozen=True)
class PtyChunk:
    """La salida desde `start` hasta `end` (posiciones en bytes desde que abrió la consola)."""

    start: int
    end: int
    data: bytes
    exited: bool
    exit_code: int | None


def _set_size(fd: int, cols: int, rows: int) -> None:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", max(rows, 1), max(cols, 1), 0, 0))


class PtyTerminal:
    """Una consola abierta: su proceso, su salida guardada y la última vez que alguien la usó."""

    def __init__(self, session_id: str, root: Path, *, cols: int, rows: int, memory_mb: int | None) -> None:
        self.id = f"pty_{uuid.uuid4().hex[:16]}"
        self.session_id = session_id
        self._lock = threading.Condition()
        self._buffer = bytearray()
        self._total = 0
        self._exit_code: int | None = None
        self._exited = False
        # Cortada por el tope: el proceso tarda un instante en terminar y el vigía no la corta dos veces.
        self._cut = False
        self.touched = time.monotonic()
        # `PROMPT_DIRTRIM`: el prompt muestra sólo la última carpeta (`~/…/copia`), como el del escritorio;
        # la ruta entera de la copia ocupaba tres renglones en el teléfono.
        env = {
            **sanitized_child_environment(),
            "TERM": "xterm-256color",
            "COLORTERM": "truecolor",
            "PROMPT_DIRTRIM": "1",
        }
        master, slave = os.openpty()
        _set_size(master, cols, rows)
        # `subprocess` hace el fork y el exec en C: `os.forkpty` en un proceso con hilos (el host) puede
        # trabar al hijo. `setsid -c` le da su propia sesión y el pty como terminal de control (sin eso
        # no hay Ctrl+C ni control de trabajos); como no es líder de grupo, no vuelve a hacer fork.
        process = subprocess.Popen(
            ["setsid", "-c", "bash", "--login"],
            stdin=slave,
            stdout=slave,
            stderr=slave,
            cwd=str(root),
            env=env,
            close_fds=True,
        )
        os.close(slave)
        self.pid = process.pid
        self._process = process
        self._fd = master
        self._memory_mb = memory_mb
        threading.Thread(target=self._pump, name=f"pty-{self.id}", daemon=True).start()

    # -- salida ------------------------------------------------------------------------------
    def _pump(self) -> None:
        """Lee la salida hasta que el proceso termina."""
        while True:
            try:
                data = os.read(self._fd, _READ)
            except OSError:
                data = b""
            if not data:
                break
            self._append(data)
        code = self._reap()
        with self._lock:
            self._exited = True
            self._exit_code = code
            self._lock.notify_all()
        with contextlib.suppress(OSError):
            os.close(self._fd)

    def _append(self, data: bytes) -> None:
        with self._lock:
            self._buffer.extend(data)
            self._total += len(data)
            if len(self._buffer) > BUFFER_BYTES:
                del self._buffer[: len(self._buffer) - BUFFER_BYTES]
            self._lock.notify_all()

    def over_memory(self) -> bool:
        """Si el árbol de procesos pasó el tope, lo corta y lo dice en la consola."""
        if self._memory_mb is None or self._exited or self._cut:
            return False
        if tree_rss_bytes(self.pid) <= self._memory_mb * 1024 * 1024:
            return False
        self._cut = True
        self._kill()
        self._append("\r\n[Daimon cerró la consola: pasó el tope de memoria]\r\n".encode())
        logger.warning("consola del teléfono %s cortada: pasó %s MB", self.id, self._memory_mb)
        return True

    def _reap(self) -> int | None:
        return self._process.wait()

    def read_since(self, offset: int) -> PtyChunk:
        """La salida desde `offset`. Si ya no está guardada (era vieja), desde lo más viejo que hay."""
        with self._lock:
            first = self._total - len(self._buffer)
            start = min(max(offset, first), self._total)
            data = bytes(self._buffer[start - first :])
            return PtyChunk(start=start, end=self._total, data=data, exited=self._exited, exit_code=self._exit_code)

    def wait_for(self, offset: int, timeout: float) -> bool:
        """Espera hasta que haya salida más allá de `offset` o termine; `True` si hay algo nuevo."""
        with self._lock:
            return self._lock.wait_for(lambda: self._total > offset or self._exited, timeout=timeout)

    # -- entrada -----------------------------------------------------------------------------
    def write(self, data: str) -> None:
        self.touched = time.monotonic()
        if self._exited:
            return
        with contextlib.suppress(OSError):
            os.write(self._fd, data.encode("utf-8"))

    def resize(self, *, cols: int, rows: int) -> None:
        self.touched = time.monotonic()
        if not self._exited:
            with contextlib.suppress(OSError):
                _set_size(self._fd, cols, rows)
                os.kill(self.pid, signal.SIGWINCH)

    def _signal_group(self, sig: int) -> None:
        """La señal a la consola con todos sus hijos, y nunca a otro grupo.

        `setsid` le da su grupo propio (el de su pid) recién cuando corre: si se la cierra antes, su
        grupo todavía es el del host, y mandarle la señal al grupo tiraba al host entero (pasó en los
        tests: se mató pytest). Mientras el grupo no sea el suyo, la señal va sólo al proceso.
        """
        with contextlib.suppress(ProcessLookupError, PermissionError):
            group = os.getpgid(self.pid)
            if group == self.pid and group != os.getpgrp():
                os.killpg(group, sig)
            else:
                os.kill(self.pid, sig)

    def _kill(self, inside: list[int] | None = None) -> None:
        """Mata la consola y todo lo que corre adentro.

        Un bash interactivo le da a cada programa su propio grupo: la señal al grupo de la consola no los
        alcanza, y el SIGHUP del cierre no sirve si nacieron ignorándolo (Daimon lanzado con `nohup`).
        """
        doomed = tree_pids(self.pid) if inside is None else inside
        self._signal_group(signal.SIGKILL)
        for pid in doomed:
            if pid != self.pid:
                with contextlib.suppress(ProcessLookupError, PermissionError):
                    os.kill(pid, signal.SIGKILL)

    def close(self) -> None:
        """Corta el proceso con todos sus hijos (`setsid` le da su propia sesión y grupo)."""
        if not self._exited:
            # La lista se toma antes: muerto bash, sus hijos ya no cuelgan de él y no se los encuentra.
            inside = tree_pids(self.pid)
            self._signal_group(signal.SIGHUP)
            time.sleep(0.05)
            self._kill(inside)

    @property
    def exited(self) -> bool:
        return self._exited


class PtyManager:
    """Las consolas abiertas, por sesión."""

    def __init__(
        self,
        *,
        idle_s: float = 900,
        per_session: int = 3,
        memory_mb: int | None | str = "env",
        watch_s: float = 2.0,
    ) -> None:
        self.idle_s = idle_s
        self.per_session = per_session
        self.memory_mb = limit_mb_from_env() if memory_mb == "env" else memory_mb
        self.watch_s = watch_s
        self._terminals: dict[str, PtyTerminal] = {}
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._watcher: threading.Thread | None = None

    def _watch(self) -> None:
        """El vigía: mientras haya consolas, corta las que pasan el tope y cierra las abandonadas."""
        while not self._stop.wait(self.watch_s):
            with self._lock:
                terminals = list(self._terminals.values())
            # Una consola que falla al revisarse no puede tirar al vigía: sin él no hay tope ni limpieza.
            for terminal in terminals:
                try:
                    terminal.over_memory()
                except Exception:
                    logger.exception("el vigía no pudo revisar la consola %s", terminal.id)
            try:
                self.reap()
            except Exception:
                logger.exception("el vigía no pudo cerrar las consolas abandonadas")

    def _ensure_watcher(self) -> None:
        with self._lock:
            if self._watcher is None or not self._watcher.is_alive():
                self._stop.clear()
                self._watcher = threading.Thread(target=self._watch, name="pty-vigia", daemon=True)
                self._watcher.start()

    def open(self, session_id: str, root: Path, *, cols: int, rows: int) -> PtyTerminal:
        if termios is None:
            raise PtyLimit("La terminal desde el móvil todavía no anda con Daimon en Windows. En la compu sí.")
        self.reap()
        self._ensure_watcher()
        with self._lock:
            alive = [t for t in self._terminals.values() if t.session_id == session_id and not t.exited]
            if len(alive) >= self.per_session:
                raise PtyLimit(f"Ya hay {self.per_session} consolas abiertas en esta sesión: cerrá una.")
            terminal = PtyTerminal(session_id, root.resolve(), cols=cols, rows=rows, memory_mb=self.memory_mb)
            self._terminals[terminal.id] = terminal
        logger.info("consola del teléfono %s abierta en %s", terminal.id, root.resolve().name)
        return terminal

    def get(self, session_id: str, terminal_id: str) -> PtyTerminal:
        """La consola de esa sesión. `KeyError` si no existe o es de otra sesión (no se distingue)."""
        with self._lock:
            terminal = self._terminals.get(terminal_id)
        if terminal is None or terminal.session_id != session_id:
            raise KeyError(terminal_id)
        terminal.touched = time.monotonic()
        return terminal

    def list(self, session_id: str) -> list[PtyTerminal]:
        with self._lock:
            return [t for t in self._terminals.values() if t.session_id == session_id and not t.exited]

    def close(self, session_id: str, terminal_id: str) -> None:
        terminal = self.get(session_id, terminal_id)
        with self._lock:
            self._terminals.pop(terminal_id, None)
        terminal.close()
        logger.info("consola del teléfono %s cerrada", terminal_id)

    def reap(self) -> None:
        """Cierra las que nadie usó en `idle_s` y suelta las que ya terminaron."""
        now = time.monotonic()
        with self._lock:
            stale = [t for t in self._terminals.values() if t.exited or now - t.touched > self.idle_s]
            for terminal in stale:
                self._terminals.pop(terminal.id, None)
        for terminal in stale:
            terminal.close()

    def close_all(self) -> None:
        self._stop.set()
        with self._lock:
            terminals = list(self._terminals.values())
            self._terminals.clear()
        for terminal in terminals:
            terminal.close()
