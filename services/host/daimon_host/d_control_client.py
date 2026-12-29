"""Configuración de la conexión de Daimon con D-Control (URL y token de sólo lectura/propuesta).

Daimon no tenía un almacén genérico de secretos de conectores: los de los proveedores viven en
``provider-connection-secrets.json`` junto a ``host.json``. Para no mezclar esto con ese registro
se usa el almacén más chico posible a su lado: ``d-control-connector.json`` (modo 0600, escritura
atómica, la misma rutina privada que el de los proveedores). Campos: ``url`` y ``token``.

El token nunca sale del host: la puerta (``d_control_gate``) lo pone en el pedido a D-Control y
ningún método de acá lo muestra, ni enmascarado.
"""

from __future__ import annotations

import ipaddress
import logging
import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

from .config import default_config_path
from .provider_connections import _private_json_write, _read_object

logger = logging.getLogger(__name__)

__all__ = ["DControlConfig", "load_d_control_config", "save_d_control_config", "valid_d_control_url"]


def _config_path(config_path: Path | None = None) -> Path:
    return (config_path or default_config_path()).with_name("d-control-connector.json")


def _is_loopback(hostname: str) -> bool:
    if hostname == "localhost" or hostname.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(hostname).is_loopback
    except ValueError:
        return False


def valid_d_control_url(value: str) -> bool:
    """https, o http sólo hacia loopback; sin credenciales, query ni fragmento."""
    try:
        parsed = urlsplit(value.strip())
        hostname = parsed.hostname
        parsed.port  # noqa: B018 - valida el puerto
    except ValueError:
        return False
    if not hostname or parsed.username is not None or parsed.password is not None or parsed.query or parsed.fragment:
        return False
    return parsed.scheme == "https" or (parsed.scheme == "http" and _is_loopback(hostname))


@dataclass(frozen=True, slots=True, repr=False)
class DControlConfig:
    url: str = ""
    token: str = ""

    @property
    def enabled(self) -> bool:
        return bool(self.url and self.token and valid_d_control_url(self.url))

    def __repr__(self) -> str:  # el token no debe salir ni en un log de depuración
        return f"DControlConfig(url={self.url!r}, token={'***' if self.token else ''!r})"


def load_d_control_config(config_path: Path | None = None) -> DControlConfig:
    """Lee el almacén en cada llamada: cambiar la conexión no pide reiniciar el host."""
    path = _config_path(config_path)
    try:
        if path.stat().st_mode & 0o077 and os.name == "posix":  # en Windows siempre dice 0666
            logger.warning("D-Control: %s es legible por otros (debe ser 0600); se ignora", path.name)
            return DControlConfig()
    except OSError:
        return DControlConfig()
    raw = _read_object(path)
    url, token = raw.get("url"), raw.get("token")
    return DControlConfig(
        url=url.strip().rstrip("/") if isinstance(url, str) else "",
        token=token.strip() if isinstance(token, str) else "",
    )


def save_d_control_config(url: str, token: str, config_path: Path | None = None) -> None:
    if not valid_d_control_url(url):
        raise ValueError("la URL de D-Control debe ser https (o http a loopback) sin credenciales")
    if not token.strip():
        raise ValueError("falta el token de D-Control")
    _private_json_write(_config_path(config_path), {"url": url.strip().rstrip("/"), "token": token.strip()})
