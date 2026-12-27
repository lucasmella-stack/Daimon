"""Rutas del conector D-Control: guardar URL y token (el token nunca vuelve) y probar la conexión."""

from __future__ import annotations

import logging
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError

from ..d_control_client import load_d_control_config, save_d_control_config

logger = logging.getLogger(__name__)

TEST_TIMEOUT = 15.0


class DControlSave(BaseModel):
    """El token es SecretStr: no sale en repr ni en logs. Sin token se conserva el guardado."""

    model_config = ConfigDict(extra="ignore")

    url: str = Field(max_length=2048)
    token: SecretStr | None = Field(default=None, max_length=4096)


def _origin(url: str) -> tuple[str, str, int | None] | None:
    try:
        parts = urlsplit(url.strip())
        return parts.scheme, (parts.hostname or "").lower(), parts.port or {"https": 443, "http": 80}.get(parts.scheme)
    except ValueError:
        return None


def _same_origin(stored: str, new: str) -> bool:
    before, after = _origin(stored), _origin(new)
    return before is not None and before == after and bool(before[1])


def build_d_control_router(*, config_path: Path | None, transport: httpx.AsyncBaseTransport | None = None) -> APIRouter:
    router = APIRouter(prefix="/v1/connectors/d-control", tags=["connectors"])

    def status_payload() -> dict:
        config = load_d_control_config(config_path)
        return {"configured": config.enabled, "url": config.url}

    @router.get("")
    def get_connector() -> dict:
        return status_payload()

    @router.put("")
    async def put_connector(request: Request) -> dict:
        # Se valida a mano: el 422 por defecto de FastAPI devuelve el cuerpo (con el token) en `input`.
        try:
            body = DControlSave.model_validate(await request.json())
        except (ValueError, ValidationError):
            raise HTTPException(
                status_code=400, detail="Datos no válidos: indica la URL y, si cambia, el token."
            ) from None
        token = body.token.get_secret_value().strip() if body.token else ""
        if not token:
            # El token guardado sólo se conserva si el origen (esquema, host, puerto) no cambió:
            # si no, un PUT sin token lo mandaría a otro servidor.
            stored = load_d_control_config(config_path)
            if not _same_origin(stored.url, body.url):
                raise HTTPException(status_code=400, detail="Escribe el token de nuevo al cambiar la URL")
            token = stored.token
        try:
            save_d_control_config(body.url, token, config_path)
        except ValueError as exc:
            # Los mensajes de save_d_control_config son fijos y no llevan lo que se envió.
            raise HTTPException(status_code=400, detail=str(exc)) from None
        return status_payload()

    # Alcance SSRF: la URL que se prueba es la que la persona guardó (validada por
    # `save_d_control_config`: https, o http sólo a loopback; sin credenciales) y la ruta es fija
    # (`/healthz`, `/api/auth/me`): este endpoint no recibe ninguna URL ni ruta del pedido, y sin
    # redirecciones. Lo que sí hace es que el host consulte la URL elegida: quien alcance esta ruta
    # ya pasó la clave de API del host (ver `auth_middleware`).
    @router.post("/test")
    async def test_connector() -> dict:
        config = load_d_control_config(config_path)
        if not config.enabled:
            return {"ok": False, "error": "Guarda la URL y el token de D-Control antes de probar."}
        try:
            async with httpx.AsyncClient(transport=transport, follow_redirects=False, timeout=TEST_TIMEOUT) as client:
                health = await client.get(f"{config.url}/healthz")
                if health.status_code != 200:
                    return {"ok": False, "error": "D-Control respondió con un error: revisa la URL."}
                me = await client.get(f"{config.url}/api/auth/me", headers={"Authorization": f"Bearer {config.token}"})
        except httpx.HTTPError as exc:
            logger.warning("D-Control test: %s", type(exc).__name__)
            return {"ok": False, "error": "No se pudo conectar con D-Control: revisa la URL."}
        if me.status_code in (401, 403):
            return {"ok": False, "error": "D-Control rechazó el token: revisa que sea el correcto."}
        if me.status_code != 200:
            return {"ok": False, "error": "D-Control respondió con un error: revisa la URL."}
        try:
            data = me.json()
            role, scopes = data["role"], data["scopes"]
            if not isinstance(role, str) or not isinstance(scopes, list):
                raise TypeError
        except (ValueError, KeyError, TypeError):
            return {"ok": False, "error": "D-Control respondió algo inesperado: ¿es la URL correcta?"}
        return {"ok": True, "role": role, "scopes": [s for s in scopes if isinstance(s, str)]}

    return router
