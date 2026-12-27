"""Rutas de los complementos que se conectan con un token (GitHub, Cloudflare, Vercel, Supabase).

El token entra una sola vez, se comprueba contra su servicio y recién entonces se guarda cifrado.
Ninguna respuesta lo devuelve, ni entero ni enmascarado. D-Control tiene sus propias rutas
(`d_control_routes`), que se montan antes que éstas.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError

from ..connector_tokens import SERVICES, ConnectorVault, Service, check_token

logger = logging.getLogger(__name__)

_SIN_CRYPTOGRAPHY = (
    "Las conexiones no están disponibles: falta `cryptography` en el host. "
    "Corré `uv sync --inexact` en services/host y reiniciá."
)
_CERRADA = (
    "Los tokens guardados no se pueden leer desde esta compu. Para seguir hay que empezar de nuevo: "
    "se borran los tokens guardados y se vuelven a conectar."
)
_TOKEN_MAL_ARMADO = "Falta el token, o llegó vacío."
_TOKEN_CON_BASURA = "El token trae espacios o caracteres que no son de un token. Copialo de nuevo, entero."
_NO_CONECTADO = "Ese servicio no está conectado."
_NO_SE_PUDO_GUARDAR = "No se pudo guardar el token en esta compu. Probá de nuevo."
_NO_SE_PUDO_BORRAR = "No se pudo borrar el token de esta compu. Probá de nuevo."


class TokenSave(BaseModel):
    """El token es SecretStr: no sale en repr ni en logs."""

    model_config = ConfigDict(extra="ignore")

    token: SecretStr = Field(max_length=4096)


def build_connector_router(*, config_path: Path | None, transport: httpx.AsyncBaseTransport | None = None) -> APIRouter:
    router = APIRouter(prefix="/v1/connectors", tags=["connectors"])

    # Una sola bóveda para todos los pedidos: su candado es por instancia, y con una por pedido
    # conectar un servicio mientras se desconecta otro podía pisar la escritura del otro.
    shared: list[Any] = []

    def open_vault() -> Any:
        """La bóveda, o None si falta `cryptography`. Cualquier otro import roto es un bug y se ve."""
        if shared:
            return shared[0]
        try:
            shared.append(ConnectorVault(config_path))
        except ImportError as exc:
            if not (exc.name or "").startswith("cryptography"):
                raise
            return None
        return shared[0]

    def vault_or_503() -> Any:
        vault = open_vault()
        if vault is None:
            raise HTTPException(status_code=503, detail=_SIN_CRYPTOGRAPHY)
        return vault

    def service_or_404(connector_id: str) -> Service:
        service = SERVICES.get(connector_id)
        if service is None:
            raise HTTPException(status_code=404, detail="Ese servicio no se conecta con un token.")
        return service

    def read_connected(vault: Any) -> dict[str, str]:
        from ..mail.vault import VaultLocked

        try:
            return vault.connected()
        except VaultLocked:
            return {}

    @router.get("")
    def status() -> dict[str, Any]:
        vault = open_vault()
        connected = read_connected(vault) if vault is not None else {}
        return {
            "available": vault is not None,
            "locked": vault.locked() if vault is not None else False,
            "connectors": {
                service_id: {"connected": service_id in connected, "connected_at": connected.get(service_id)}
                for service_id in SERVICES
            },
        }

    @router.put("/{connector_id}")
    async def connect(connector_id: str, request: Request) -> dict[str, Any]:
        service = service_or_404(connector_id)
        vault = vault_or_503()
        # Se valida a mano: el 422 por defecto de FastAPI devuelve el cuerpo (con el token) en `input`.
        try:
            token = TokenSave.model_validate(await request.json()).token.get_secret_value().strip()
        except (ValueError, ValidationError):
            token = ""
        if not token:
            raise HTTPException(status_code=400, detail=_TOKEN_MAL_ARMADO)
        # Un token va en una cabecera HTTP: sólo ASCII visible. Un espacio de ancho cero pegado
        # sin querer rompía el pedido al servicio con un 500.
        if not (token.isascii() and token.isprintable()) or " " in token:
            raise HTTPException(status_code=400, detail=_TOKEN_CON_BASURA)
        if vault.locked():
            raise HTTPException(status_code=409, detail=_CERRADA)
        # Primero se comprueba: un token que el servicio rechaza no llega al disco.
        check = await check_token(service, token, transport=transport)
        if not check.ok:
            raise HTTPException(status_code=400, detail=check.detail)
        try:
            connected_at = vault.put(service.id, token)
        except Exception as exc:  # noqa: BLE001 - el mensaje de la excepción no vuelve: podría llevar rutas
            logger.warning("complemento %s: no se pudo guardar (%s)", service.id, type(exc).__name__)
            raise HTTPException(status_code=500, detail=_NO_SE_PUDO_GUARDAR) from None
        return {"connected": True, "connected_at": connected_at, "identity": check.detail}

    @router.post("/{connector_id}/test")
    async def test(connector_id: str) -> dict[str, Any]:
        service = service_or_404(connector_id)
        vault = vault_or_503()
        from ..mail.vault import VaultLocked

        try:
            token = vault.token(service.id)
        except KeyError:
            return {"ok": False, "error": _NO_CONECTADO}
        except VaultLocked:
            return {"ok": False, "error": _CERRADA}
        check = await check_token(service, token, transport=transport)
        return {"ok": True, "identity": check.detail} if check.ok else {"ok": False, "error": check.detail}

    @router.delete("/{connector_id}")
    def disconnect(connector_id: str) -> dict[str, Any]:
        service = service_or_404(connector_id)
        vault = vault_or_503()
        from ..mail.vault import VaultLocked

        try:
            vault.delete(service.id)
        except VaultLocked:
            raise HTTPException(status_code=409, detail=_CERRADA) from None
        except OSError as exc:
            logger.warning("complemento %s: no se pudo borrar (%s)", service.id, type(exc).__name__)
            raise HTTPException(status_code=500, detail=_NO_SE_PUDO_BORRAR) from None
        return {"connected": False}

    # DELETE y no POST: un POST sin cuerpo es un pedido «simple», que una página ajena puede
    # disparar sin permiso previo (CORS sólo le esconde la respuesta). Un DELETE pide ese permiso.
    @router.delete("")
    def reset() -> dict[str, Any]:
        """Borra todos los tokens y la clave. Es la única salida de una bóveda cerrada."""
        vault = vault_or_503()
        try:
            vault.reset()
        except OSError as exc:
            logger.warning("complementos: no se pudo empezar de nuevo (%s)", type(exc).__name__)
            raise HTTPException(status_code=500, detail=_NO_SE_PUDO_BORRAR) from None
        return {"locked": False}

    return router
