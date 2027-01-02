"""Actualizar Daimon con un clic (pedido de Lucas, 28/12): sólo la app instalada con el paquete.

Mira la última versión publicada en GitHub, y al pedirlo la baja, comprueba que sea la publicada y se la
pasa a Ubuntu, que pide la contraseña en su propia ventana. Después `daimon reabrir`, ya de la versión
nueva, cierra la ventana vieja y abre la otra. En Windows todo eso lo hace el instalador, sin contraseña.
Al mirar no viaja nada de la persona ni de su compu.

Un Daimon corrido desde el clon no se ofrece: se actualiza con git y se compila.
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import shutil
import subprocess
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException

from .paths import DAIMON_ROOT, data_dir
from .procesos import is_windows, start_detached

logger = logging.getLogger(__name__)

REPO_URL = "https://github.com/lucasmella-stack/Daimon"
PACKAGE = "daimon-amd64.deb"
WINDOWS_PACKAGE = "daimon-windows-x64.exe"
ANDROID_PACKAGE = "daimon-android.apk"
LAUNCHER = "/usr/bin/daimon"
CHECK_EVERY_SECS = 30 * 60.0
#: Sin red (la compu recién prendida) se vuelve a mirar antes.
RETRY_SECS = 60.0
#: La versión nueva apaga este host en unos segundos; si a este tiempo sigue vivo, no se abrió.
REOPEN_SECS = 60.0
#: El paquete pesa unos 180 MB: de sobra, para que una respuesta rota no llene el disco.
MAX_BYTES = 1024 * 1024 * 1024
_TAG = re.compile(r"/releases/tag/v([0-9A-Za-z.+-]+)$")
_VERSION = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$")
#: Lo que contesta `pkexec` cuando la persona cierra la ventana, y cuando no hay quien la muestre.
_CANCELLED, _NO_PROMPT = 126, 127


class UpdateError(Exception):
    """Un motivo para mostrarle a la persona, tal cual."""


def version_key(version: str) -> tuple[Any, ...] | None:
    """Para comparar como SemVer: `0.1.1-beta.2` < `0.1.1-beta.10` < `0.1.1`. `None` si no es una versión."""
    match = _VERSION.match(version)
    if match is None:
        return None
    pre = match[4]
    # Un número va antes que un texto, y una versión final después de sus pruebas.
    parts = tuple((0, int(part), "") if part.isdigit() else (1, 0, part) for part in pre.split(".")) if pre else ()
    return (int(match[1]), int(match[2]), int(match[3]), pre is None, parts)


def is_newer(candidate: str, current: str) -> bool:
    new, old = version_key(candidate), version_key(current)
    return new is not None and old is not None and new > old


def _files_url(version: str) -> str:
    return f"{REPO_URL}/releases/download/v{version}"


def _published_sums(client: httpx.Client, version: str) -> dict[str, str]:
    """Los archivos de una versión publicada, cada uno con su suma."""
    text = client.get(f"{_files_url(version)}/SHA256SUMS", follow_redirects=True).raise_for_status().text
    return {parts[1]: parts[0] for parts in map(str.split, text.splitlines()) if len(parts) == 2}


def installed_version(root: Path = DAIMON_ROOT) -> str | None:
    """La versión que corre, o `None` si esto no es la app instalada."""
    if not (root / "PAQUETE").is_file():
        return None
    try:
        return (root / "VERSION").read_text(encoding="utf-8").split()[0]
    except (OSError, IndexError):
        logger.warning("actualizar: la app instalada no dice su versión")
        return None


def _windows_launcher() -> tuple[str, str] | None:
    """`wsl.exe` y el nombre de este Linux, si Daimon corre adentro de Windows; `None` si no.

    Ahí Ubuntu no tiene con qué pedir la contraseña, y Windows deja entrar como administrador sin ella.
    """
    distro = os.environ.get("WSL_DISTRO_NAME", "")
    wsl = shutil.which("wsl.exe") or "/mnt/c/Windows/System32/wsl.exe"
    return (wsl, distro) if distro and os.path.isfile(wsl) else None


def _run(args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(args, capture_output=True, text=True, stdin=subprocess.DEVNULL, check=False)  # noqa: S603


def _reopen() -> None:
    """La versión nueva cierra esta ventana y se abre. Suelta de este proceso, que ella apaga."""
    # Lo que este host tiene configurado es de la versión vieja: la nueva lo lee de su archivo.
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith("DAIMON_") or key.startswith("DAIMON_APP_")
    }
    subprocess.Popen(  # noqa: S603 — el lanzador que instaló el paquete
        [LAUNCHER, "reabrir"],
        env=env,
        cwd="/",
        start_new_session=True,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


class AppUpdater:
    """En qué está la actualización. Una sola a la vez; el trabajo va en su hilo."""

    def __init__(
        self,
        *,
        current: str | None,
        busy: Callable[[], bool] = lambda: False,
        client: Callable[[], httpx.Client] | None = None,
        run: Callable[[list[str]], subprocess.CompletedProcess[str]] = _run,
        reopen: Callable[[], None] = _reopen,
    ) -> None:
        self.current = current
        self._busy = busy
        self._client = client or (lambda: httpx.Client(timeout=30.0, headers={"User-Agent": "Daimon"}))
        self._run = run
        self._reopen = reopen
        self._lock = threading.Lock()
        self._latest: str | None = None
        self._check_at = 0.0
        #: La última versión que trae la app del móvil, y cuándo se vuelve a mirar.
        self._android: str | None = None
        self._android_at = 0.0
        self._state = "quieta"
        self._progress = 0
        self._error: str | None = None
        self._command: str | None = None
        # Lo que bajó la vez anterior ya se instaló, o se vuelve a bajar: no queda ocupando el disco.
        shutil.rmtree(self._folder, ignore_errors=True)

    @property
    def _folder(self) -> Path:
        return data_dir() / "actualizacion"

    def _check(self) -> None:
        with self._lock:
            now = time.monotonic()
            if now < self._check_at:
                return
            self._check_at = now + CHECK_EVERY_SECS
        try:
            with self._client() as client:
                # La página de la última versión redirige a la suya: no gasta el cupo de la API de GitHub.
                answer = client.head(f"{REPO_URL}/releases/latest", follow_redirects=False)
        except httpx.HTTPError as exc:
            logger.info("actualizar: no se pudo mirar si hay una versión nueva (%s)", type(exc).__name__)
            self._check_at = now + RETRY_SECS
            return
        match = _TAG.search(answer.headers.get("location", ""))
        if match and version_key(match[1]):
            self._latest = match[1]
        else:
            logger.warning("actualizar: GitHub no dijo cuál es la última versión (%s)", answer.status_code)

    def status(self) -> dict[str, Any]:
        if self.current is not None and self._state == "quieta":
            self._check()
        with self._lock:
            available = bool(self.current and self._latest and is_newer(self._latest, self.current))
            return {
                "current": self.current,
                "latest": self._latest,
                "available": available,
                "state": self._state,
                "progress": self._progress,
                "error": self._error,
                "command": self._command,
            }

    def phone_version(self, current: str) -> str | None:
        """La versión que el móvil puede instalar, si es más nueva que la `current` que tiene."""
        self._check()
        latest = self._latest
        if latest is None or not is_newer(latest, current) or not self._has_android(latest):
            return None
        return latest

    def _has_android(self, version: str) -> bool:
        """La del escritorio puede salir antes que la del móvil: ahí todavía no hay qué ofrecer."""
        with self._lock:
            if self._android == version:
                return True
            now = time.monotonic()
            if now < self._android_at:
                return False
            self._android_at = now + RETRY_SECS
        try:
            with self._client() as client:
                sums = _published_sums(client, version)
        except httpx.HTTPError as exc:
            logger.info("actualizar: no se pudo ver si salió la app del móvil (%s)", type(exc).__name__)
            return False
        if ANDROID_PACKAGE not in sums:
            return False
        self._android = version
        return True

    def start(self) -> None:
        """Empieza. Si no hay nada nuevo o hay una tarea en marcha, dice por qué no."""
        with self._lock:
            if self._state != "quieta":
                return
            if not (self.current and self._latest and is_newer(self._latest, self.current)):
                raise UpdateError("Ya tenés la última versión.")
            if self._busy():
                raise UpdateError("Hay una tarea en marcha. Cuando termine, actualizá: se reinicia la app.")
            self._state, self._progress, self._error, self._command = "bajando", 0, None, None
            version = self._latest
        threading.Thread(target=self._update, args=(version,), name="daimon-actualizar", daemon=True).start()

    def _set(self, state: str) -> None:
        with self._lock:
            self._state = state

    def _update(self, version: str) -> None:
        try:
            package = self._download(version)
            self._set("instalando")
            if self._install(package):
                self._relaunch()
        except UpdateError as exc:
            self._error = str(exc)
        except (httpx.HTTPError, OSError) as exc:
            logger.warning("actualizar: falló (%s)", exc)
            self._error = "No se pudo bajar la versión nueva. Fijate la conexión y probá de nuevo."
        except Exception:
            # Sin esto el hilo muere callado y el botón queda en «Bajando» hasta reiniciar.
            logger.exception("actualizar: falló")
            self._error = "No se pudo actualizar. Probá de nuevo."
        self._set("quieta")

    def _relaunch(self) -> None:
        """Abre la versión nueva, que apaga este host. Si vuelve de acá, no se abrió."""
        self._set("reabriendo")
        if is_windows():
            time.sleep(REOPEN_SECS)
            raise UpdateError("El instalador no terminó. Cerrá Daimon y bajá la versión nueva de daimon.soy.")
        try:
            self._reopen()
            time.sleep(REOPEN_SECS)
        except OSError as exc:
            logger.warning("actualizar: no se pudo reabrir (%s)", exc)
        raise UpdateError("La versión nueva ya está instalada: cerrá Daimon y volvé a abrirlo.")

    def _download(self, version: str) -> Path:
        shutil.rmtree(self._folder, ignore_errors=True)
        self._folder.mkdir(parents=True, mode=0o700)
        name = WINDOWS_PACKAGE if is_windows() else PACKAGE
        target = self._folder / name
        with self._client() as client:
            expected = _published_sums(client, version).get(name)
            if expected is None:
                raise UpdateError("La versión nueva todavía se está publicando. Probá en un rato.")
            digest, done = hashlib.sha256(), 0
            with (
                client.stream("GET", f"{_files_url(version)}/{name}", follow_redirects=True) as answer,
                target.open("wb") as out,
            ):
                answer.raise_for_status()
                total = int(answer.headers.get("content-length") or 0)
                for chunk in answer.iter_bytes(1024 * 1024):
                    done += len(chunk)
                    if done > MAX_BYTES:
                        raise UpdateError("Lo que se bajó no es la versión publicada: no se instaló nada.")
                    digest.update(chunk)
                    out.write(chunk)
                    self._progress = min(100, done * 100 // total) if total else 0
        if digest.hexdigest() != expected:
            raise UpdateError("Lo que se bajó no es la versión publicada: no se instaló nada.")
        return target

    def _install(self, package: Path) -> bool:
        """`True` si quedó instalada; `False` si la persona cerró la ventana de la contraseña."""
        if self._busy():
            raise UpdateError("Empezó una tarea mientras se bajaba. Cuando termine, actualizá.")
        if is_windows():
            # El instalador apaga este host, reemplaza el programa y abre la versión nueva.
            try:
                start_detached([str(package), "/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART"], cwd=package.parent)
            except OSError as exc:
                logger.warning("actualizar: el instalador no arrancó (%s)", exc)
                raise UpdateError("Windows no dejó abrir el instalador. Bajá la versión nueva de daimon.soy.") from exc
            return True
        by_hand = f"sudo apt install '{package}' && setsid -f daimon reabrir"
        install = ["/usr/bin/apt-get", "-y", "-o", "DPkg::Lock::Timeout=120", "install", str(package)]
        in_windows = _windows_launcher()
        if in_windows:
            wsl, distro = in_windows
            install = [wsl, "-d", distro, "-u", "root", "--", *install]
        elif shutil.which("pkexec"):
            install = ["pkexec", *install]
        else:
            self._command = by_hand
            raise UpdateError("Falta tu contraseña: te dejé el comando en la Terminal, dale Enter.")
        done = self._run(install)
        if done.returncode == 0:
            return True
        if done.returncode == _CANCELLED:
            return False
        if done.returncode == _NO_PROMPT:
            self._command = by_hand
            raise UpdateError("Ubuntu no pudo pedirte la contraseña: te dejé el comando en la Terminal, dale Enter.")
        lines = [line for line in done.stderr.splitlines() if line.startswith("E:")]
        logger.warning("actualizar: apt salió con %s: %s", done.returncode, " | ".join(lines)[:500])
        self._command = by_hand
        raise UpdateError("Ubuntu no pudo instalarla: te dejé el comando en la Terminal para ver por qué.")


def build_app_update_router(updater: AppUpdater) -> APIRouter:
    router = APIRouter(prefix="/v1", tags=["app-update"])

    @router.get("/phone/app-update")
    def phone(current: str = "") -> dict[str, str | None]:
        """El móvil dice qué versión tiene; sólo se le contesta otra si es más nueva."""
        return {"version": updater.phone_version(current)}

    @router.get("/app-update")
    def status() -> dict[str, Any]:
        return updater.status()

    @router.post("/app-update")
    def start() -> dict[str, Any]:
        try:
            updater.start()
        except UpdateError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return updater.status()

    return router
