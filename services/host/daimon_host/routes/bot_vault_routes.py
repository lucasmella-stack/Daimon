"""La bóveda de cada bot desde la app: listar (sin claves), guardar, editar y borrar. Desde la ventana de Daimon o tu teléfono."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from ..auth_middleware import _local_browser_or_tool
from ..bot_vault import BovedaBot, BovedaError
from ..phone.origin import phone_device


def build_bot_vault_router(boveda: BovedaBot, *, bot_existe: Any) -> APIRouter:
    router = APIRouter(prefix="/v1/bots/{bot_id}/vault", tags=["bots"])

    def _permitido(bot_id: str, request: Request) -> None:
        if not bot_existe(bot_id):
            raise HTTPException(status_code=404, detail="no existe ese bot")
        # Son tus cuentas: ni una página web ni otro programa las leen o cambian. El teléfono emparejado
        # sí; la clave entra y no vuelve a salir.
        if not (_local_browser_or_tool(request) or phone_device(request)):
            raise HTTPException(status_code=403, detail="Esto sólo se hace desde la ventana de Daimon.")
        tipo = request.headers.get("content-type", "").split(";")[0].strip().lower()
        if request.method in ("POST", "PATCH") and tipo != "application/json":
            raise HTTPException(status_code=415, detail="Mandá el pedido como JSON.")

    async def _campos(request: Request) -> tuple[Any, Any, Any, Any]:
        try:
            cuerpo = await request.json()
        except ValueError:
            raise HTTPException(status_code=400, detail="Pedido mal armado.") from None
        if not isinstance(cuerpo, dict):
            raise HTTPException(status_code=400, detail="Pedido mal armado.")
        return cuerpo.get("name"), cuerpo.get("site"), cuerpo.get("user", ""), cuerpo.get("secret", "")

    @router.get("")
    async def lista(bot_id: str, request: Request) -> dict[str, Any]:
        _permitido(bot_id, request)
        entradas = await run_in_threadpool(boveda.lista, bot_id)
        return {"entries": [e.publico() for e in entradas]}

    @router.post("", status_code=201)
    async def agregar(bot_id: str, request: Request) -> dict[str, Any]:
        _permitido(bot_id, request)
        campos = await _campos(request)
        try:
            entrada = await run_in_threadpool(boveda.agregar, bot_id, *campos)
        except BovedaError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
        return entrada.publico()

    @router.patch("/{entrada_id}")
    async def editar(bot_id: str, entrada_id: str, request: Request) -> dict[str, Any]:
        _permitido(bot_id, request)
        campos = await _campos(request)
        try:
            entrada = await run_in_threadpool(boveda.editar, bot_id, entrada_id, *campos)
        except BovedaError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
        if entrada is None:
            raise HTTPException(status_code=404, detail="Esa clave ya no está.")
        return entrada.publico()

    @router.delete("/{entrada_id}")
    async def borrar(bot_id: str, entrada_id: str, request: Request) -> dict[str, Any]:
        _permitido(bot_id, request)
        if not await run_in_threadpool(boveda.borrar, bot_id, entrada_id):
            raise HTTPException(status_code=404, detail="Esa clave ya no está.")
        return {"ok": True}

    return router
