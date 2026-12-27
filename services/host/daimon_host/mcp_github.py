"""GitHub en Conexiones: el inicio de sesión por código (device flow) para su servidor MCP oficial.

El servidor MCP de GitHub (`api.githubcopilot.com/mcp/`) no deja que un cliente se registre solo,
que es lo que hace el OAuth del SDK con los demás servicios. Daimon usa entonces su propia app
OAuth de GitHub, «Daimon», con el flujo por código: la persona abre github.com/login/device,
escribe el código que le muestra Daimon y autoriza. Ese flujo no lleva secreto, y el id de la app
es público. El token no vence (es de una app OAuth) y se guarda en la bóveda de conexiones como
cualquier otro.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import Protocol

from .auth_github import GithubDeviceClient, GithubServiceError, read_int, read_string

#: La app OAuth «Daimon» de GitHub (creada el 12/12/2026), con el flujo por código prendido.
CLIENT_ID = "Ov23li6nOp1CmOsdxxwj"
#: GitHub no tiene un permiso de sólo lectura para los repos privados: `repo` los abre enteros.
#: Lo que pueden hacer los bots lo decide el permiso de la conexión, que nace en sólo lectura.
ALCANCES = "repo read:org read:user notifications"
_DIRECCIONES = ("https://github.com/",)

_MOTIVOS = {
    "access_denied": "No se dio permiso en GitHub. Podés intentarlo de nuevo.",
    "expired_token": "El código venció antes de que lo autorizaras. Tocá Conectar otra vez.",
}
_RECHAZO = "GitHub no aceptó la conexión. Probá de nuevo."
_VENCIDO = _MOTIVOS["expired_token"]


class ClienteGithub(Protocol):
    def pedir_codigo(self) -> Mapping[str, object]: ...

    def pedir_token(self, device_code: str) -> Mapping[str, object]: ...


class GithubDispositivo:
    """El cliente de verdad: las dos llamadas del flujo por código, con la app de Daimon."""

    def __init__(self, client_id: str = CLIENT_ID) -> None:
        self._id = client_id
        self._http = GithubDeviceClient()

    def pedir_codigo(self) -> Mapping[str, object]:
        return self._http.request_device_code(self._id, scope=ALCANCES)

    def pedir_token(self, device_code: str) -> Mapping[str, object]:
        return self._http.poll_access_token(self._id, device_code)


class FalloGithub(Exception):
    """La conexión con GitHub no se pudo hacer. El texto es para la persona."""


@dataclass(frozen=True, slots=True)
class Codigo:
    dispositivo: str
    usuario: str
    direccion: str
    intervalo: int
    vence: int


def leer_codigo(pedido: Mapping[str, object]) -> Codigo:
    """El código que dio GitHub. Una dirección que no es de github.com no se abre nunca."""
    dispositivo = read_string(pedido, "device_code")
    usuario = read_string(pedido, "user_code")
    direccion = read_string(pedido, "verification_uri")
    if not (dispositivo and usuario and direccion and direccion.startswith(_DIRECCIONES)):
        raise FalloGithub("GitHub no devolvió un código para conectar. Probá de nuevo.")
    return Codigo(dispositivo, usuario, direccion, read_int(pedido, "interval", 5), read_int(pedido, "expires_in", 900))


async def esperar_token(
    cliente: ClienteGithub, codigo: Codigo, dormir: Callable[[float], Awaitable[None]]
) -> tuple[str, str | None]:
    """Consulta a GitHub cada `intervalo` segundos hasta que la persona autoriza. (token, alcances).

    Un corte de red no corta la espera: se vuelve a preguntar hasta que el código venza.
    """
    intervalo = codigo.intervalo
    transcurrido = 0
    while transcurrido < codigo.vence:
        await dormir(intervalo)
        transcurrido += intervalo
        try:
            respuesta = await asyncio.to_thread(cliente.pedir_token, codigo.dispositivo)
        except GithubServiceError:
            continue
        token = read_string(respuesta, "access_token")
        if token:
            return token, read_string(respuesta, "scope")
        error = respuesta.get("error")
        if error == "authorization_pending":
            continue
        if error == "slow_down":
            intervalo = read_int(respuesta, "interval", intervalo + 5)
            continue
        raise FalloGithub(_MOTIVOS.get(str(error), _RECHAZO))
    raise FalloGithub(_VENCIDO)
