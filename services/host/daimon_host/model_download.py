"""Descarga de los modelos del catálogo: reanudable, verificada y de a una por modelo.

Cada archivo sale del repo de su autor en Hugging Face (`model_catalog.CatalogFile`) y se baja a
un `.part`. Si se corta o se pausa, la próxima vez sigue desde donde quedó (`Range`). Al terminar
se compara el tamaño y la huella sha256 con los del catálogo: si no coinciden, el archivo no se
acepta y se borra. Hasta el 24/11 este módulo bajaba Daimon-R y Daimon-X sin verificar ni reanudar.
"""

from __future__ import annotations

import hashlib
import http.client
import logging
import shutil
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from .model_catalog import DISK_MARGIN_GB, CatalogFile, CatalogModel, catalog_model, models_root

logger = logging.getLogger(__name__)

#: De dónde se baja. Los tests lo apuntan a un servidor local.
HUB_BASE = "https://huggingface.co"
#: De a poco: entre trozo y trozo se mira si la persona pausó, y la barra avanza pareja.
_CHUNK = 1 << 16


def file_url(file: CatalogFile) -> str:
    # Fijado al commit del catálogo: si el autor cambia el archivo, la huella seguiría valiendo.
    return f"{HUB_BASE}/{file.repo}/resolve/{file.revision}/{file.remote_path}?download=true"


def download_dir() -> Path:
    """Dónde quedan los modelos bajados: una carpeta propia dentro de la de modelos."""
    return models_root() / "catalogo"


@dataclass
class DownloadStatus:
    """Cómo va la descarga de un modelo, para la barra de la app."""

    model_id: str
    #: running | paused | complete | error
    status: str = "running"
    total_bytes: int = 0
    done_bytes: int = 0
    current_file: str = ""
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        data["progress"] = round(self.done_bytes / self.total_bytes, 4) if self.total_bytes else 0.0
        return data


class DiskFullError(ValueError):
    """No hay disco para bajar lo que falta. Es un ValueError, así que quien ya lo atrapa lo sigue
    atrapando; `bajar` lo distingue para salir con su código propio (4)."""


class _HttpsOnly(urllib.request.HTTPRedirectHandler):
    """Hugging Face redirige a su CDN: se sigue sólo si el destino también es https."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001, ANN201 — firma de urllib
        if HUB_BASE.startswith("https://") and not newurl.startswith("https://"):
            raise urllib.error.URLError(f"redirección a un destino sin cifrar: {newurl.split('?')[0]}")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _open(request: urllib.request.Request):  # noqa: ANN202 — la respuesta de urllib
    return urllib.request.build_opener(_HttpsOnly).open(request, timeout=60)  # noqa: S310 — https del catálogo


class _Stop(Exception):
    """La persona pausó o canceló: no es un error."""


_lock = threading.Lock()
_status: dict[str, DownloadStatus] = {}
_stops: dict[str, threading.Event] = {}
_threads: dict[str, threading.Thread] = {}
#: Qué hacer al completarse cada descarga (ponerla en uso). Puede pedirse con la descarga ya en curso.
_after: dict[str, Callable[[], None]] = {}
#: Cuánto se espera a que una descarga pausada o cancelada suelte su archivo.
_SETTLE_SECS = 10.0


def _sha256_of(path: Path, stop: threading.Event) -> hashlib._Hash:
    """La huella de lo ya bajado, para seguir sumándole lo que falta."""
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while chunk := handle.read(_CHUNK):
            if stop.is_set():
                raise _Stop
            digest.update(chunk)
    return digest


def _fetch(file: CatalogFile, dest: Path, st: DownloadStatus, stop: threading.Event) -> None:
    """Baja `file` a `dest`, siguiendo desde su `.part` si lo hay, y lo acepta sólo si coincide."""
    part = dest.with_name(dest.name + ".part")
    have = part.stat().st_size if part.exists() else 0
    if have > file.size:
        # Un resto más grande que el archivo no es de este archivo: se empieza de nuevo.
        part.unlink()
        have = 0
    base = st.done_bytes
    digest = _sha256_of(part, stop) if have else hashlib.sha256()
    st.done_bytes = base + have
    if have < file.size:
        headers = {"User-Agent": "daimon"}
        if have:
            headers["Range"] = f"bytes={have}-"
        request = urllib.request.Request(file_url(file), headers=headers)  # noqa: S310 — https del catálogo
        with _open(request) as response:
            if have and response.status != 206:
                # El servidor no reanuda y manda el archivo entero: se descarta lo que había.
                have = 0
                digest = hashlib.sha256()
                st.done_bytes = base
            with open(part, "ab" if have else "wb") as handle:
                while chunk := response.read(_CHUNK):
                    if stop.is_set():
                        raise _Stop
                    handle.write(chunk)
                    digest.update(chunk)
                    st.done_bytes += len(chunk)
    size = part.stat().st_size
    if size < file.size:
        # Se cortó la conexión: lo bajado queda, y reintentar sigue desde ahí.
        raise ConnectionError(f"La descarga de {file.name} se cortó: reintentá y sigue desde donde quedó.")
    if size != file.size or digest.hexdigest() != file.sha256:
        part.unlink(missing_ok=True)
        st.done_bytes = base
        raise OSError(f"{file.name} no coincide con el del catálogo: se descartó. Volvé a intentarlo.")
    part.replace(dest)


def _have_elsewhere(file: CatalogFile, target: Path, stop: threading.Event) -> bool:
    """El mismo archivo ya está en otra carpeta de modelos, con la huella del catálogo. Pasa con
    lo que bajó `scripts/daimon-o` o se copió a mano: sin esto se bajaba y guardaba dos veces."""
    root = models_root()
    if not root.is_dir():
        return False
    for name in (file.name, *file.aliases):
        for path in sorted(root.rglob(name)):
            if target in path.parents or not path.is_file() or path.stat().st_size != file.size:
                continue
            if _sha256_of(path, stop).hexdigest() == file.sha256:
                return True
    return False


def _worker(model: CatalogModel, st: DownloadStatus, stop: threading.Event) -> None:
    try:
        target = download_dir() / model.id
        target.mkdir(parents=True, exist_ok=True)
        for file in model.files:
            dest = target / file.name
            st.current_file = file.name
            if dest.exists() and dest.stat().st_size == file.size:
                # Ya está: se le cree sólo si su huella es la del catálogo (pudo copiarse a mano).
                if _sha256_of(dest, stop).hexdigest() == file.sha256:
                    st.done_bytes += file.size
                    continue
                dest.unlink()
            if _have_elsewhere(file, target, stop):
                st.done_bytes += file.size
                continue
            _fetch(file, dest, st, stop)
        after = _after.pop(model.id, None)
        if after is not None:
            after()
        st.status = "complete"
    except _Stop:
        st.status = "paused"
    except Exception as exc:  # noqa: BLE001 — el motivo le llega a la persona por el estado
        logger.warning("la descarga de %s falló: %s", model.id, exc)
        st.status = "error"
        if isinstance(exc, urllib.error.HTTPError):
            # El servidor contestó que no (archivo movido, repo cerrado): reintentar no lo arregla.
            st.error = (
                f"El repositorio no entregó {st.current_file} (HTTP {exc.code}): avisá para actualizar el catálogo."
            )
        elif isinstance(exc, (http.client.HTTPException, urllib.error.URLError, TimeoutError)):
            # Red caída, servidor que cortó a mitad o que no contesta: lo bajado queda en el `.part`.
            st.error = (
                f"No se pudo bajar {st.current_file} (se cortó o no hay conexión): reintentá y sigue desde donde quedó."
            )
        else:
            st.error = str(exc) if isinstance(exc, OSError) else f"No se pudo bajar {st.current_file}: {exc}"


def _remember(model_id: str, after: Callable[[], None] | None) -> None:
    """Anota lo pedido para el final. Sólo con la descarga en marcha: una que no arrancó no deja nada pendiente."""
    if after is not None:
        _after[model_id] = after


def start_download(model_id: str, *, after: Callable[[], None] | None = None) -> DownloadStatus:
    """Arranca (o reanuda) la descarga de un modelo. Si ya está bajando, devuelve la que hay.

    `after` se llama una vez, al quedar completa. Pausarla no lo olvida; cancelarla, sí."""
    model = catalog_model(model_id)
    if model is None:
        raise KeyError(model_id)
    if not model.downloadable:
        raise ValueError(f"{model.name} todavía no tiene un origen verificado para descargar.")
    # Una descarga recién pausada o cancelada puede seguir escribiendo su último trozo: dos hilos sobre
    # el mismo `.part` lo arruinan, así que se espera a que el anterior termine. La espera va FUERA del
    # candado: adentro frenaba hasta 10 s las descargas, pausas y cancelaciones de los otros modelos.
    deadline = time.monotonic() + _SETTLE_SECS
    while True:
        with _lock:
            previous = _threads.get(model_id)
        if previous is None or not previous.is_alive():
            break
        current = _status.get(model_id)
        stopping = model_id in _stops and _stops[model_id].is_set()
        if current is not None and current.status == "running" and not stopping:
            _remember(model_id, after)
            return current
        previous.join(max(0.0, deadline - time.monotonic()))
        if previous.is_alive():
            raise ValueError("La descarga anterior todavía se está frenando: probá de nuevo en unos segundos.")
    with _lock:
        current = _status.get(model_id)
        active = _threads.get(model_id)
        if current is not None and current.status == "running" and active is not None and active.is_alive():
            # Otro pedido arrancó la misma descarga mientras se esperaba.
            _remember(model_id, after)
            return current
        total = sum(file.size for file in model.files)
        target = download_dir() / model_id
        # De cada archivo cuenta lo que ya hay: el completo o, si no, su `.part` (nunca los dos).
        have = sum(
            (target / file.name).stat().st_size
            if (target / file.name).exists()
            else (target / (file.name + ".part")).stat().st_size
            if (target / (file.name + ".part")).exists()
            else 0
            for file in model.files
        )
        where = target if target.is_dir() else models_root() if models_root().is_dir() else Path.home()
        free = shutil.disk_usage(where).free
        if free < (total - have) + DISK_MARGIN_GB * 1024**3:
            raise DiskFullError(
                f"Falta disco: quedan por bajar {(total - have) / 1024**3:.1f} GB y hay {free / 1024**3:.1f} GB libres."
            )
        st = DownloadStatus(model_id=model_id, total_bytes=total)
        stop = threading.Event()
        _status[model_id] = st
        _stops[model_id] = stop
        _remember(model_id, after)
        thread = threading.Thread(target=_worker, args=(model, st, stop), daemon=True, name=f"descarga-{model_id}")
        _threads[model_id] = thread
        thread.start()
    return st


def pause_download(model_id: str) -> DownloadStatus | None:
    """Corta la descarga dejando lo bajado: reanudar sigue desde ahí."""
    if catalog_model(model_id) is None:
        raise KeyError(model_id)
    with _lock:
        stop = _stops.get(model_id)
        if stop is not None:
            stop.set()
        return _status.get(model_id)


def cancel_download(model_id: str) -> None:
    """Corta la descarga y borra lo que había a medio bajar (los `.part`). Lo ya completo queda."""
    if catalog_model(model_id) is None:
        raise KeyError(model_id)
    with _lock:
        stop = _stops.pop(model_id, None)
        if stop is not None:
            stop.set()
        _status.pop(model_id, None)
        _after.pop(model_id, None)
        # El hilo sigue anotado hasta que termina: sacarlo ya dejaba que otro pedido arrancara una
        # descarga nueva sobre el mismo `.part` mientras este todavía escribía.
        thread = _threads.get(model_id)
    # Antes de borrar se espera a que el hilo suelte el archivo: si no, podía terminarlo y dejarlo.
    if thread is not None and thread.is_alive():
        thread.join(_SETTLE_SECS)
    model = catalog_model(model_id)
    assert model is not None
    target = download_dir() / model_id
    with _lock:
        if _threads.get(model_id) is not thread:
            # Alguien volvió a pedir la descarga mientras tanto: los `.part` ya son de ella.
            return
        _threads.pop(model_id, None)
        for file in model.files:
            (target / (file.name + ".part")).unlink(missing_ok=True)


def get_status(model_id: str) -> DownloadStatus | None:
    return _status.get(model_id)
