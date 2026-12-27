"""El misMEM de esta compu: una copia que contesta sin red y se pone al día sola con el servidor.

Lo prende el host y muere con él. Escucha sólo en loopback, en un puerto libre y con una clave que se
inventa en cada arranque y no se escribe en ningún lado: la copia tiene la memoria entera, y otra
persona con sesión en la misma compu llega a 127.0.0.1.

El motor es el de misMEM (`mismem-http` con `MISMEM_SYNC_URL`). Sin él, o con uno que todavía no sabe
seguir a un servidor, no hay copia y Daimon le habla al servidor como siempre.
"""

from __future__ import annotations

import atexit
import base64
import ctypes
import hashlib
import json
import logging
import os
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

from .paths import DAIMON_ROOT, data_dir

logger = logging.getLogger(__name__)

_OFF = {"0", "false", "no", "off"}
#: Lo que el motor necesita del entorno. El resto (claves de la nube, la del host) no es suyo.
_INHERITED = ("PATH", "HOME", "LANG", "TZ", "SYSTEMROOT", "TEMP", "TMP")
_READY_EVERY_S = 3.0
_RESTART_EVERY_S = 60.0


def engine_dir() -> Path:
    """El motor de misMEM: `DAIMON_MISMEM_ENGINE`, o el clon que está al lado del de Daimon."""
    raw = os.environ.get("DAIMON_MISMEM_ENGINE", "").strip()
    return Path(raw).expanduser() if raw else DAIMON_ROOT.parent / "misMEM" / "engine"


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def _die_with_parent() -> None:  # pragma: no cover - corre en el hijo, antes del exec
    """En Linux, si al host lo matan de golpe, el motor no queda suelto con la base abierta."""
    ctypes.CDLL(None).prctl(1, signal.SIGTERM)


class LocalMemory:
    """La copia local, vista desde `MisMemClient`: a dónde hablarle, y si ya sirve para buscar."""

    def __init__(self, server_url: str, server_auth: str) -> None:
        self._server_url, self._server_auth = server_url, server_auth
        self._process: subprocess.Popen[bytes] | None = None
        self._lock = threading.Lock()
        self._started_at = 0.0
        self._checked_at = 0.0
        self._ready = False
        #: Ya busca por significado, además de por palabras.
        self.semantic = False
        #: Cuánto falta subir al servidor y por qué, según el último sondeo.
        self.unsent = 0
        self.sync_error: str | None = None
        self._base = ""
        self.auth = ""

    @property
    def url(self) -> str:
        return f"{self._base}/mcp"

    @property
    def alive(self) -> bool:
        return self._process is not None and self._process.poll() is None

    def start(self) -> bool:
        """La prende si se puede. `False` dice que no hay con qué, no que haya fallado algo."""
        if os.environ.get("DAIMON_LOCAL_MEMORY", "").strip().lower() in _OFF:
            return False
        dist, node = engine_dir() / "dist", shutil.which("node")
        if not node or not (dist / "sync" / "worker.js").is_file():
            logger.info("sin copia local de misMEM: falta %s", "node" if not node else dist / "sync")
            return False
        home = data_dir() / "mismem"
        home.mkdir(parents=True, exist_ok=True, mode=0o700)
        # Una copia por servidor: con otro, la de antes contestaría recuerdos ajenos.
        server = hashlib.sha256(self._server_url.encode()).hexdigest()[:12]
        port, password = _free_port(), secrets.token_urlsafe(32)
        self._base = f"http://127.0.0.1:{port}"
        self.auth = "Basic " + base64.b64encode(f"daimon:{password}".encode()).decode()
        env = {name: os.environ[name] for name in _INHERITED if name in os.environ}
        env |= {
            "MISMEM_DB": str(home / f"mem-{server}.db"),
            "MISMEM_HTTP_HOST": "127.0.0.1",
            "MISMEM_HTTP_PORT": str(port),
            "MISMEM_AUTH_USER": "daimon",
            "MISMEM_AUTH_PASS": password,
            "MISMEM_SYNC_URL": self._server_url,
            "MISMEM_SYNC_AUTH_HEADER": self._server_auth,
            "MISMEM_EMBEDDING_URL": f"http://127.0.0.1:{os.environ.get('DAIMON_EMBED_PORT') or 8091}",
            # La importancia la lleva el servidor: subirla acá sólo separaría a las dos copias.
            "MISMEM_REINFORCE_ON_RECALL": "off",
        }
        main_thread = threading.current_thread() is threading.main_thread()
        with (home / "mismem.log").open("ab") as log:
            self._process = subprocess.Popen(
                [node, str(dist / "server-http.js")],
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                # El aviso de Linux es al morir el HILO que lo prendió: desde un pedido, sería enseguida.
                preexec_fn=_die_with_parent if sys.platform == "linux" and main_thread else None,
            )
        if self._started_at == 0.0:
            atexit.register(self.stop)
        self._started_at = time.monotonic()
        return True

    def stop(self) -> None:
        if self._process is not None and self._process.poll() is None:
            self._process.terminate()

    def revive(self) -> None:
        """Si el motor se cayó, lo vuelve a prender; a lo sumo una vez por minuto."""
        with self._lock:
            if self._process is None or self.alive or time.monotonic() - self._started_at < _RESTART_EVERY_S:
                return
            logger.warning("la copia local de misMEM se había caído: se vuelve a prender")
            self.start()

    def sync_status(self) -> dict[str, object]:
        request = urllib.request.Request(f"{self._base}/api/sync", headers={"Authorization": self.auth})
        with urllib.request.urlopen(request, timeout=2) as response:
            return json.loads(response.read())

    def probe(self) -> bool:
        """Le pregunta cómo está. `False` si no contesta."""
        self._checked_at = time.monotonic()
        try:
            status = self.sync_status()
        except (urllib.error.URLError, OSError, ValueError) as exc:
            logger.debug("la copia local de misMEM no contesta: %s", exc)
            return False
        self._ready, self.semantic = bool(status.get("ready")), bool(status.get("semantic"))
        self.unsent = int(status.get("pending") or 0)
        self.sync_error = str(status["last_error"]) if status.get("last_error") else None
        return True

    def ready(self) -> bool:
        """¿Terminó la primera copia? Antes, no encontrar algo no quiere decir que no esté."""
        if not self.alive:
            return False
        if not self.semantic and time.monotonic() - self._checked_at >= _READY_EVERY_S:
            self.probe()
        return self._ready
