"""Los complementos que se conectan con un token de API: catálogo, bóveda y prueba de conexión.

Cada servicio tiene una dirección fija para comprobar el token (la suya de «quién soy»): acá no
entra ninguna URL del pedido, así que el token sólo viaja al servicio que lo emitió. El token se
guarda cifrado con la misma bóveda del correo (AES-256-GCM, clave en un archivo 0600 aparte), en
sus propios archivos: ``connector-tokens.json`` y ``connector-tokens.key``. Nunca vuelve a salir
del host: ni en una respuesta, ni en un log.

Conectar un servicio es sólo eso: el token queda guardado y comprobado. Qué puede hacer un bot o
el Equipo con cada uno se decide aparte; hoy ninguna herramienta lo usa.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

from .config import default_config_path

logger = logging.getLogger(__name__)

__all__ = ["SERVICES", "Check", "ConnectorVault", "Service", "check_token"]

CHECK_TIMEOUT = 15.0


def _github(data: Any) -> str:
    return data["login"]


def _vercel(data: Any) -> str:
    return data["user"]["username"]


def _cloudflare(data: Any) -> str:
    if data["success"] is not True or data["result"]["status"] != "active":
        raise ValueError("token inactivo")
    return "token activo"


def _supabase(data: Any) -> str:
    if not isinstance(data, list):
        raise TypeError("se esperaba la lista de proyectos")
    return "1 proyecto" if len(data) == 1 else f"{len(data)} proyectos"


@dataclass(frozen=True, slots=True)
class Service:
    """Un servicio que se conecta con un token: dónde se comprueba y cómo se lee quién es."""

    id: str
    label: str
    check_url: str
    identity: Callable[[Any], str]


SERVICES: dict[str, Service] = {
    service.id: service
    for service in (
        Service("github", "GitHub", "https://api.github.com/user", _github),
        Service("cloudflare", "Cloudflare", "https://api.cloudflare.com/client/v4/user/tokens/verify", _cloudflare),
        Service("vercel", "Vercel", "https://api.vercel.com/v2/user", _vercel),
        Service("supabase", "Supabase", "https://api.supabase.com/v1/projects", _supabase),
    )
}


@dataclass(frozen=True, slots=True)
class Check:
    """El resultado de comprobar un token. `detail` es quién es (si anduvo) o qué falló."""

    ok: bool
    detail: str


async def check_token(service: Service, token: str, *, transport: httpx.AsyncBaseTransport | None = None) -> Check:
    """Pregunta al servicio si el token sirve. Los textos de error son fijos y no llevan el token."""
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
        "User-Agent": "daimon",
    }
    try:
        async with httpx.AsyncClient(transport=transport, follow_redirects=False, timeout=CHECK_TIMEOUT) as client:
            response = await client.get(service.check_url, headers=headers)
    except httpx.HTTPError as exc:
        logger.warning("complemento %s: %s", service.id, type(exc).__name__)
        return Check(False, f"No se pudo conectar con {service.label}. Revisá la conexión y probá de nuevo.")
    # Cloudflare contesta 400 a un token mal formado; los demás, 401 o 403.
    if response.status_code in (400, 401, 403):
        return Check(False, f"{service.label} rechazó el token: revisá que esté completo y que no haya vencido.")
    if response.status_code != 200:
        return Check(False, f"{service.label} respondió con un error. Probá de nuevo en un rato.")
    try:
        identity = service.identity(response.json())
        if not isinstance(identity, str) or not identity:
            raise TypeError("identidad vacía")
    except (ValueError, KeyError, TypeError):
        return Check(False, f"{service.label} respondió algo inesperado.")
    return Check(True, identity[:120])


class ConnectorVault:
    """Los tokens de los complementos, cifrados en disco. Es la bóveda del correo con otros archivos.

    Importa `cryptography` recién al construirse: sin ella el host arranca igual y las rutas
    informan que los complementos no están disponibles.
    """

    def __init__(self, config_path: Path | None = None) -> None:
        from .mail.vault import MailVault

        base = config_path or default_config_path()
        self._vault = MailVault(base.with_name("connector-tokens.json"), base.with_name("connector-tokens.key"))

    def locked(self) -> bool:
        """True si hay tokens guardados que no se pueden abrir (clave perdida o archivo dañado)."""
        return self._vault.locked()

    def connected(self) -> dict[str, str]:
        """Los servicios con token guardado y cuándo se conectó cada uno. No abre ningún token."""
        return {
            entry.email: entry.connected_at
            for entry in self._vault.accounts()
            if entry.email in SERVICES and entry.status == "ok"
        }

    def put(self, service_id: str, token: str) -> str:
        """Guarda o reemplaza el token de un servicio. Devuelve cuándo quedó conectado."""
        return self._vault.put_account(service_id, token).connected_at

    def token(self, service_id: str) -> str:
        """El token guardado. KeyError si el servicio no está conectado."""
        return self._vault.refresh_token(service_id)

    def delete(self, service_id: str) -> None:
        self._vault.delete_account(service_id)

    def reset(self) -> None:
        """Borra todos los tokens y la clave: la salida cuando la bóveda quedó cerrada."""
        self._vault.reset()
