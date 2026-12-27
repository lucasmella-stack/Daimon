"""Rutas para importar la sesión de tu navegador al de Daimon: perfiles, importar, quitar.

La pantalla ve dominios, cantidades y de dónde vinieron, nunca los valores. Los valores salen sólo por
`/values`, con la clave de aprobación: los pide el lado nativo de la app para pasarlos al Navegador.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool

from ..approval_key import APPROVAL_HEADER, approval_header_ok
from ..auth_middleware import _local_browser_or_tool
from ..cookies_navegador import BovedaCookies, ImportacionInvalida, leer, perfiles, validar_dominios

logger = logging.getLogger(__name__)

_CERRADA = "Las sesiones guardadas no se pueden leer desde esta compu. Para seguir hay que empezar de nuevo."


def build_cookies_router(
    boveda: BovedaCookies,
    *,
    al_importar: Callable[[list[dict[str, Any]]], Any] | None = None,
    al_quitar: Callable[[str], Any] | None = None,
) -> APIRouter:
    """Args:
    al_importar: Recibe las cookies recién importadas (para sumarlas al navegador abierto).
    al_quitar: Recibe el dominio quitado (para sacarlo del navegador abierto).
    """
    router = APIRouter(prefix="/v1/browser/cookies", tags=["browser"])

    @router.get("")
    def estado() -> dict[str, Any]:
        locked = boveda.locked()
        return {
            "locked": locked,
            "profiles": [p.publico() for p in perfiles()],
            "imported": [] if locked else boveda.importados(),
        }

    @router.get("/values")
    def valores(request: Request, response: Response, domains: str = "") -> dict[str, Any]:
        # Sin `Origin`: lo pide el lado nativo, nunca una página (ni la de Daimon).
        if request.headers.get("origin") or not _local_browser_or_tool(request):
            raise HTTPException(status_code=403, detail="Esto sólo lo pide la ventana de Daimon.")
        if not approval_header_ok(request.headers.get(APPROVAL_HEADER)):
            raise HTTPException(status_code=403, detail="Falta la clave de aprobación de esta compu.")
        if boveda.locked():
            raise HTTPException(status_code=409, detail=_CERRADA)
        response.headers["Cache-Control"] = "no-store"
        return {"cookies": boveda.de({d for d in domains.split(",") if d})}

    @router.post("")
    async def importar(request: Request) -> dict[str, Any]:
        # Una página web abierta en el navegador de la persona puede mandar un POST «simple» (sin
        # permiso previo) con el cuerpo como texto. Con la clave del host vacía, nada más la frena:
        # acá se exige JSON (que sí pide permiso previo) y que venga de la app o de ningún navegador.
        if not (request.headers.get("content-type") or "").split(";")[0].strip().lower() == "application/json":
            raise HTTPException(status_code=415, detail="El pedido tiene que ir como JSON.")
        if not _local_browser_or_tool(request):
            raise HTTPException(status_code=403, detail="Esto sólo se hace desde la ventana de Daimon.")
        try:
            cuerpo = await request.json()
        except ValueError:
            cuerpo = None
        if not isinstance(cuerpo, dict):
            raise HTTPException(status_code=400, detail="Faltan el navegador y los dominios.")
        if boveda.locked():
            raise HTTPException(status_code=409, detail=_CERRADA)
        perfil = next((p for p in perfiles() if p.id == cuerpo.get("profile")), None)
        if perfil is None:
            raise HTTPException(status_code=400, detail="Ese navegador no está en esta compu.")
        try:
            dominios = validar_dominios(cuerpo.get("domains"))
            por_dominio, sin_leer = await run_in_threadpool(leer, perfil, dominios)
        except ImportacionInvalida as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
        origen = perfil.publico()["label"]
        resultado = []
        nuevas: list[dict[str, Any]] = []
        for dominio, cookies in por_dominio.items():
            if cookies:
                await run_in_threadpool(boveda.guardar, dominio, cookies, origen)
                nuevas.extend(cookies)
            elif await run_in_threadpool(boveda.borrar, dominio):
                # Sin sesión en el navegador (la cerraste): la copia vieja tampoco sigue en Daimon.
                await _avisar_quitado(al_quitar, dominio)
            resultado.append({"domain": dominio, "count": len(cookies)})
        if nuevas and al_importar is not None:
            try:
                await _quizas_esperar(al_importar(nuevas))
            except Exception as exc:  # noqa: BLE001 - quedaron guardadas: el navegador las toma al abrir
                logger.warning("cookies: no se pudieron sumar al navegador abierto (%s)", type(exc).__name__)
        return {"imported": resultado, "unreadable": sin_leer}

    @router.delete("/{dominio}")
    async def quitar(dominio: str) -> dict[str, bool]:
        from ..mail.vault import VaultLocked

        try:
            borrado = await run_in_threadpool(boveda.borrar, dominio.lower())
        except VaultLocked:
            raise HTTPException(status_code=409, detail=_CERRADA) from None
        if not borrado:
            raise HTTPException(status_code=404, detail="Ese dominio no estaba importado.")
        await _avisar_quitado(al_quitar, dominio.lower())
        return {"ok": True}

    # DELETE y no POST: un POST sin cuerpo lo puede disparar una página ajena sin permiso previo.
    @router.delete("")
    async def empezar_de_nuevo() -> dict[str, bool]:
        dominios = [] if boveda.locked() else [i["domain"] for i in boveda.importados()]
        boveda.reset()
        # Y del navegador abierto también: si no, seguiría con esas sesiones hasta reiniciarse.
        for dominio in dominios:
            await _avisar_quitado(al_quitar, dominio)
        return {"ok": True}

    return router


async def _avisar_quitado(al_quitar: Callable[[str], Any] | None, dominio: str) -> None:
    if al_quitar is None:
        return
    try:
        await _quizas_esperar(al_quitar(dominio))
    except Exception as exc:  # noqa: BLE001 - quedó quitado de la bóveda: el navegador lo pierde al abrir
        logger.warning("cookies: no se pudieron sacar del navegador abierto (%s)", type(exc).__name__)


async def _quizas_esperar(valor: Any) -> None:
    import inspect

    if inspect.isawaitable(valor):
        await valor
