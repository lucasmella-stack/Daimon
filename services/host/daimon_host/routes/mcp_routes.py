"""Rutas de las conexiones MCP: la lista, agregar por dirección, conectar (con su inicio de sesión),
la vuelta del navegador y desconectar.

Ninguna respuesta lleva un token. La vuelta del navegador es una página para la persona, no JSON.
"""

from __future__ import annotations

import html
import logging
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse

from ..mcp_conexiones import ConexionesMcp, ConexionInvalida

logger = logging.getLogger(__name__)

_PAGINA = """<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Daimon · Conexión</title>
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f1e7;color:#2b2a26;font-family:system-ui,sans-serif}}
main{{max-width:28rem;padding:2rem;text-align:center;line-height:1.5}}</style></head>
<body><main><p>{mensaje}</p></main></body></html>
"""
_CABECERAS = {"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"}
_CERRADA = (
    "Las conexiones guardadas no se pueden leer desde esta compu. Para seguir hay que empezar de nuevo: "
    "se borran y se vuelven a conectar."
)


_RUTA_VUELTA = "/v1/mcp/oauth/callback"


class _SinCodigoEnElAcceso(logging.Filter):
    """Saca la consulta (código y `state`) de la vuelta del log de acceso de uvicorn, como en el correo."""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if (
            isinstance(args, tuple)
            and len(args) >= 3
            and isinstance(args[2], str)
            and args[2].startswith(_RUTA_VUELTA + "?")
        ):
            record.args = (*args[:2], _RUTA_VUELTA, *args[3:])
        return True


def build_mcp_router(conexiones: ConexionesMcp) -> APIRouter:
    router = APIRouter(prefix="/v1/mcp", tags=["mcp"])
    acceso = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, _SinCodigoEnElAcceso) for f in acceso.filters):
        acceso.addFilter(_SinCodigoEnElAcceso())

    @router.get("/servers")
    def lista() -> dict[str, Any]:
        return conexiones.estado()

    @router.post("/servers")
    async def agregar(request: Request) -> dict[str, Any]:
        try:
            cuerpo = await request.json()
        except ValueError:
            cuerpo = None
        if not isinstance(cuerpo, dict):
            raise HTTPException(status_code=400, detail="Falta la dirección del servidor MCP.")
        try:
            return {"id": conexiones.agregar(cuerpo.get("url"), cuerpo.get("label"))}
        except ConexionInvalida as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

    @router.post("/servers/{server_id}/connect")
    async def conectar(server_id: str) -> dict[str, Any]:
        if conexiones.estado()["locked"]:
            raise HTTPException(status_code=409, detail=_CERRADA)
        try:
            return await conexiones.conectar(server_id)
        except ConexionInvalida as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

    @router.post("/servers/{server_id}/accounts")
    def otra_cuenta(server_id: str) -> dict[str, str]:
        """Otra cuenta de Google en el mismo servicio (YouTube, Calendar): se conecta después, como las demás."""
        if conexiones.estado()["locked"]:
            raise HTTPException(status_code=409, detail=_CERRADA)
        try:
            return {"id": conexiones.agregar_cuenta(server_id)}
        except ConexionInvalida as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

    @router.put("/servers/{server_id}/permission")
    async def permiso(server_id: str, request: Request) -> dict[str, str]:
        try:
            cuerpo = await request.json()
        except ValueError:
            cuerpo = None
        if not isinstance(cuerpo, dict):
            raise HTTPException(status_code=400, detail="Falta el permiso.")
        try:
            return {"permission": conexiones.cambiar_permiso(server_id, cuerpo.get("permission"))}
        except ConexionInvalida as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

    @router.put("/servers/{server_id}/trusted")
    async def confiar(server_id: str, request: Request) -> dict[str, list[str]]:
        """Prende o apaga una herramienta en la lista de las que corren sin preguntar."""
        try:
            cuerpo = await request.json()
        except ValueError:
            cuerpo = None
        if not isinstance(cuerpo, dict) or not isinstance(cuerpo.get("tool"), str):
            raise HTTPException(status_code=400, detail="Falta la herramienta.")
        try:
            return {"trusted": conexiones.confiar(server_id, cuerpo["tool"], cuerpo.get("trusted"))}
        except ConexionInvalida as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None

    @router.get("/oauth/callback", response_class=HTMLResponse)
    def vuelta(code: str | None = None, state: str | None = None, error: str | None = None) -> HTMLResponse:
        mensaje = conexiones.vuelta(code, state, error)
        estado = 200 if mensaje.startswith("Listo") else 400
        return HTMLResponse(_PAGINA.format(mensaje=html.escape(mensaje)), status_code=estado, headers=_CABECERAS)

    @router.delete("/servers/{server_id}")
    def desconectar(server_id: str) -> dict[str, bool]:
        try:
            conexiones.desconectar(server_id)
        except ConexionInvalida as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from None
        return {"ok": True}

    # DELETE y no POST: un POST sin cuerpo lo puede disparar una página ajena sin permiso previo.
    @router.delete("/servers")
    def empezar_de_nuevo() -> dict[str, bool]:
        conexiones._boveda.reset()
        return {"ok": True}

    return router
