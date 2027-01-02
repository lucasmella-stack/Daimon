"""Rutas de la computadora de cada bot: estado, crear, encender, apagar, borrar, ver y tomar el control.

El visor (noVNC) lleva la clave de VNC en la dirección: sólo la pide la ventana de Daimon, y la
computadora escucha sólo en el loopback de esta máquina.
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from ..auth_middleware import _local_browser_or_tool
from ..bot_computers import ComputadoraError, Computadoras
from ..bot_snapshots import Instantaneas
from ..phone.origin import phone_device

logger = logging.getLogger(__name__)

_CARPETA_XDG = re.compile(r'^\s*XDG_DOWNLOAD_DIR\s*=\s*"([^"]*)"')


def carpeta_descargas(home: Path | None = None) -> Path:
    """La carpeta de descargas de la persona: la de `user-dirs.dirs`, o Descargas / Downloads."""
    casa = home or Path.home()
    try:
        for linea in (casa / ".config" / "user-dirs.dirs").read_text(encoding="utf-8").splitlines():
            if hallada := _CARPETA_XDG.match(linea):
                return Path(hallada.group(1).replace("$HOME", str(casa)))
    except FileNotFoundError:
        pass  # no todos los escritorios lo tienen
    except OSError:
        logger.warning("no se pudo leer user-dirs.dirs; se usa la carpeta de descargas de siempre", exc_info=True)
    return casa / "Descargas" if (casa / "Descargas").is_dir() else casa / "Downloads"


def _sin_pisar(carpeta: Path, nombre: str) -> Path:
    destino = carpeta / nombre
    base, punto, ext = nombre.rpartition(".")
    if not punto or not base:
        base, ext = nombre, ""
    n = 2
    while destino.exists():
        destino = carpeta / (f"{base} ({n}).{ext}" if ext else f"{base} ({n})")
        n += 1
    return destino


def _borrar_con_todo(computadoras: Computadoras, bot_id: str, instantaneas: Instantaneas | None, boveda: Any) -> None:
    computadoras.borrar(bot_id)
    # «Borrar la computadora y todo lo que tiene adentro»: sus copias también.
    if instantaneas is not None:
        instantaneas.borrar_todas(bot_id)
    # Y su bóveda: sin computadora no hay dónde usarla.
    if boveda is not None:
        boveda.borrar_todo(bot_id)


def borrador_de_computadoras(
    computadoras: Computadoras, *, instantaneas: Instantaneas | None = None, boveda: Any = None
) -> Callable[[str, bool], None]:
    """Lo que se lleva un bot al eliminarlo: su bóveda y, si la persona lo aceptó, su computadora."""

    def borrar(bot_id: str, con_computadora: bool) -> None:
        if not computadoras.tiene(bot_id):
            if boveda is not None:
                boveda.borrar_todo(bot_id)
            return
        if not con_computadora:
            raise ComputadoraError("El bot tiene computadora: borrala primero desde su ficha.")
        _borrar_con_todo(computadoras, bot_id, instantaneas, boveda)

    return borrar


def build_bot_computer_router(
    computadoras: Computadoras,
    *,
    bot_existe: Any,
    instantaneas: Instantaneas | None = None,
    cookies: Any = None,
    boveda: Any = None,
    descargas: Callable[[], Path] = carpeta_descargas,
) -> APIRouter:
    router = APIRouter(prefix="/v1/bots/{bot_id}/computer", tags=["bots"])

    def _bot(bot_id: str) -> None:
        if not bot_existe(bot_id):
            raise HTTPException(status_code=404, detail="no existe ese bot")

    def _local(request: Request, *, telefono: bool = False) -> None:
        # Estas rutas prenden contenedores o devuelven la clave del visor: sólo desde la app. Con
        # `telefono`, también desde el teléfono emparejado (ver, crear, encender y apagar, su carpeta y
        # tomar o devolver el control); borrar, el visor, las sesiones y las copias siguen sólo en la PC.
        if not (_local_browser_or_tool(request) or (telefono and phone_device(request))):
            raise HTTPException(status_code=403, detail="Esto sólo se hace desde la ventana de Daimon.")
        # Un formulario simple de otra página no manda JSON (y el que sí, pasa antes por CORS).
        tipo = request.headers.get("content-type", "").split(";")[0].strip().lower()
        if request.method != "GET" and tipo != "application/json":
            raise HTTPException(status_code=415, detail="Mandá el pedido como JSON.")

    def _vista(bot_id: str) -> dict[str, Any]:
        estado = computadoras.estado(bot_id)
        return {
            **estado.publico(),
            "control": computadoras.control(bot_id),
            # Lo que el bot pidió con `pedir_control`, para mostrarlo arriba del escritorio.
            "request": computadoras.pedido(bot_id),
            "error": computadoras.error(bot_id) if not estado.existe else None,
            "docker": True,
            # El nombre del servidor donde vive, o None si es en esta compu.
            "server": computadoras.nombre_del_lugar(bot_id),
        }

    @router.get("")
    async def ver(bot_id: str) -> dict[str, Any]:
        _bot(bot_id)
        if not await run_in_threadpool(computadoras.disponible):
            return {
                "exists": False,
                "state": "sin_docker",
                "control": "bot",
                "request": None,
                "error": None,
                "docker": False,
                "server": None,
                "outdated": False,
            }
        try:
            return await run_in_threadpool(_vista, bot_id)
        except ComputadoraError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

    async def _hacer(request: Request, bot_id: str, accion: Any, *, telefono: bool = False) -> dict[str, Any]:
        _bot(bot_id)
        _local(request, telefono=telefono)
        try:
            await run_in_threadpool(accion, bot_id)
            return await run_in_threadpool(_vista, bot_id)
        except ComputadoraError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None

    @router.post("")
    async def crear(bot_id: str, request: Request) -> dict[str, Any]:
        # Dónde: `{"server": "<id>"}` para un servidor; sin él, en esta compu. También desde el teléfono
        # , entre los lugares que ya se agregaron en la PC.
        _local(request, telefono=True)
        try:
            cuerpo = await request.json()
        except ValueError:
            cuerpo = {}
        servidor = cuerpo.get("server") if isinstance(cuerpo, dict) else None
        if servidor is not None and not isinstance(servidor, str):
            raise HTTPException(status_code=400, detail="server tiene que ser el id de un servidor.")
        return await _hacer(request, bot_id, lambda b: computadoras.crear_en_segundo_plano(b, servidor), telefono=True)

    @router.post("/update")
    async def actualizar(bot_id: str, request: Request) -> dict[str, Any]:
        # Rearma una computadora creada con un escritorio anterior; conserva su carpeta y sus claves.
        return await _hacer(request, bot_id, computadoras.actualizar_en_segundo_plano)

    @router.post("/start")
    async def encender(bot_id: str, request: Request) -> dict[str, Any]:
        return await _hacer(request, bot_id, computadoras.encender, telefono=True)

    @router.post("/stop")
    async def apagar(bot_id: str, request: Request) -> dict[str, Any]:
        return await _hacer(request, bot_id, computadoras.apagar, telefono=True)

    @router.delete("")
    async def borrar(bot_id: str, request: Request) -> dict[str, Any]:
        return await _hacer(request, bot_id, lambda bot: _borrar_con_todo(computadoras, bot, instantaneas, boveda))

    @router.get("/viewer")
    async def visor(bot_id: str, request: Request) -> dict[str, Any]:
        _bot(bot_id)
        _local(request)
        controlar = computadoras.control(bot_id) == "persona"
        try:
            url = await run_in_threadpool(lambda: computadoras.visor(bot_id, controlar=controlar))
        except ComputadoraError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None
        return {"url": url, "control": computadoras.control(bot_id)}

    @router.post("/control")
    async def control(bot_id: str, request: Request) -> dict[str, Any]:
        _bot(bot_id)
        _local(request, telefono=True)
        try:
            cuerpo = await request.json()
        except ValueError:
            cuerpo = None
        if not isinstance(cuerpo, dict) or not isinstance(cuerpo.get("person"), bool):
            raise HTTPException(status_code=400, detail="Decí si la toma la persona (person: true o false).")
        # Avisa a la computadora (red y docker): fuera del loop de eventos.
        return {"control": await run_in_threadpool(computadoras.tomar, bot_id, cuerpo["person"])}

    # --- sus archivos ---------------------------------------------------------------------------

    @router.get("/files")
    async def archivos(bot_id: str, request: Request, path: str = "") -> dict[str, Any]:
        _bot(bot_id)
        _local(request, telefono=True)
        try:
            lista = await run_in_threadpool(computadoras.archivos, bot_id, path)
        except ComputadoraError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None
        return {"path": path.strip("/"), "files": lista}

    @router.get("/files/download")
    async def bajar(bot_id: str, request: Request, path: str) -> FileResponse:
        _bot(bot_id)
        _local(request, telefono=True)
        descriptor, temporal = tempfile.mkstemp(prefix="daimon-bajada-")
        os.close(descriptor)
        salida = Path(temporal)
        try:
            nombre = await run_in_threadpool(computadoras.bajar, bot_id, path, salida)
        except ComputadoraError as exc:
            salida.unlink(missing_ok=True)
            raise HTTPException(status_code=409, detail=str(exc)) from None
        except BaseException:
            salida.unlink(missing_ok=True)
            raise
        return FileResponse(salida, filename=nombre, background=BackgroundTask(salida.unlink, missing_ok=True))

    @router.post("/files/save")
    async def guardar(bot_id: str, request: Request) -> dict[str, Any]:
        """Copia un archivo del bot a Descargas/Daimon/<bot> de esta compu, sin pisar otro."""
        _bot(bot_id)
        _local(request)
        try:
            cuerpo = await request.json()
        except ValueError:
            cuerpo = None
        ruta = cuerpo.get("path") if isinstance(cuerpo, dict) else None
        if not isinstance(ruta, str) or not ruta.strip("/"):
            raise HTTPException(status_code=400, detail="Elegí un archivo.")

        def copiar() -> Path:
            carpeta = descargas() / "Daimon" / bot_id
            carpeta.mkdir(parents=True, exist_ok=True)
            descriptor, temporal = tempfile.mkstemp(prefix=".daimon-bajada-", dir=carpeta)
            os.close(descriptor)
            parcial = Path(temporal)
            try:
                nombre = computadoras.bajar(bot_id, ruta, parcial)
                destino = _sin_pisar(carpeta, nombre)
                shutil.move(parcial, destino)
                return destino
            finally:
                parcial.unlink(missing_ok=True)

        try:
            destino = await run_in_threadpool(copiar)
        except ComputadoraError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None
        return {"saved": str(destino)}

    # --- tus sesiones en su navegador (paso 4b) ---------------------------------------------------

    @router.post("/cookies")
    async def llevar_sesiones(bot_id: str, request: Request) -> dict[str, Any]:
        """Lleva al navegador del bot las sesiones de los sitios elegidos (de los ya traídos a Daimon)."""
        _bot(bot_id)
        _local(request)
        if cookies is None:
            raise HTTPException(status_code=404, detail="Este host no importa sesiones.")
        try:
            cuerpo = await request.json()
        except ValueError:
            cuerpo = None
        dominios = cuerpo.get("domains") if isinstance(cuerpo, dict) else None
        if not isinstance(dominios, list) or not dominios or not all(isinstance(d, str) for d in dominios):
            raise HTTPException(status_code=400, detail="Elegí al menos un sitio.")
        from ..bot_computer_cookies import llevar

        try:
            sitios = await run_in_threadpool(llevar, computadoras, cookies, bot_id, dominios[:50])
        except ComputadoraError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None
        return {"sites": sitios}

    # --- copias (paso 4) -------------------------------------------------------------------------

    def _copias() -> Instantaneas:
        if instantaneas is None:
            raise HTTPException(status_code=404, detail="Este host no saca copias.")
        return instantaneas

    @router.get("/snapshots")
    async def copias(bot_id: str) -> dict[str, Any]:
        _bot(bot_id)
        return {"snapshots": [c.publico() for c in _copias().lista(bot_id)]}

    @router.post("/snapshots", status_code=201)
    async def sacar_copia(bot_id: str, request: Request) -> dict[str, Any]:
        _bot(bot_id)
        _local(request)
        try:
            return (await run_in_threadpool(_copias().sacar, bot_id)).publico()
        except ComputadoraError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None

    @router.post("/snapshots/{copia_id}/restore")
    async def volver(bot_id: str, copia_id: str, request: Request) -> dict[str, Any]:
        _bot(bot_id)
        _local(request)
        try:
            await run_in_threadpool(_copias().volver, bot_id, copia_id)
            return await run_in_threadpool(_vista, bot_id)
        except ComputadoraError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None

    @router.delete("/snapshots/{copia_id}")
    async def borrar_copia(bot_id: str, copia_id: str, request: Request) -> dict[str, Any]:
        _bot(bot_id)
        _local(request)
        try:
            _copias().borrar(bot_id, copia_id)
        except ComputadoraError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from None
        return {"ok": True}

    return router
