"""Las herramientas de servidores de un bot: mirar D-Control y proponer acciones, nunca aprobarlas.

Se habla directo con D-Control con el token que guarda el host (``d_control_client``), por
``POST /api/tools/<nombre>?format=model``: ese formato ya devuelve el texto con los campos externos
envueltos como dato no confiable, y es lo único que le llega al modelo. No existe una herramienta
que apruebe: una propuesta queda pendiente hasta que una persona la decide en D-Control.

Un error vuelve como texto corto que empieza con ``Error:``; nunca trae la URL, el token ni el
mensaje de D-Control. Sin redirecciones y sin cookies.
"""

from __future__ import annotations

import http.cookiejar
import logging
import re
from collections.abc import Callable
from typing import Any

import httpx

from ..d_control_client import DControlConfig, load_d_control_config

__all__ = ["NOMBRES_SERVIDORES", "ServerTools"]

logger = logging.getLogger(__name__)

TIMEOUT = 15.0
NOMBRES_SERVIDORES: tuple[str, ...] = ("estado_servidores", "ver_proyecto", "ver_incidentes", "proponer_accion")
#: Herramienta de Daimon -> herramienta del catálogo de D-Control.
_REMOTAS = {
    "estado_servidores": "estado_general",
    "ver_proyecto": "ver_proyecto",
    "ver_incidentes": "ver_incidentes",
    "proponer_accion": "proponer_accion",
}
#: Cierre fijo de una propuesta: nada se ejecutó, una persona decide en D-Control.
_PENDIENTE = "Pendiente de aprobación en D-Control"
_TOPE_OBJETIVO = 200
_ID_SEGURO = re.compile(r"[A-Za-z0-9_.:-]{1,64}")
_PROPUESTA_ERRORES = {
    400: "Error: Argumentos no válidos",
    403: "Error: Acción no permitida en D-Control",
    429: "Error: Demasiadas propuestas pendientes; espera a que se aprueben",
}
_ERRORES = {
    400: "Error: D-Control no aceptó esos argumentos.",
    401: "Error: D-Control rechazó el token de Daimon.",
    403: "Error: el token de Daimon no permite esa operación en D-Control.",
    404: "Error: D-Control no encontró eso.",
}


class _Pedido(ValueError):
    """Un pedido mal armado por el modelo; su texto va al modelo."""


def _texto(args: dict[str, Any], clave: str, *, maximo: int) -> str:
    valor = args.get(clave)
    if not isinstance(valor, str) or not valor.strip() or len(valor) > maximo:
        raise _Pedido(f"Error: falta {clave} (texto de hasta {maximo} letras).")
    return valor.strip()


def _cuerpo(name: str, args: dict[str, Any]) -> dict[str, Any]:
    if name == "ver_proyecto":
        return {"slug": _texto(args, "slug", maximo=100)}
    if name == "ver_incidentes":
        estado = args.get("estado")
        if estado is None:
            return {}
        if estado not in ("abiertos", "todos"):
            raise _Pedido('Error: estado va "abiertos" o "todos".')
        return {"estado": estado}
    if name == "proponer_accion":
        datos = args.get("args")
        if not isinstance(datos, dict):
            raise _Pedido("Error: args tiene que ser un objeto con los argumentos de la acción.")
        return {"action": _texto(args, "action", maximo=64), "args": datos}
    return {}


def _seguro(valor: Any) -> str:
    return valor if isinstance(valor, str) and _ID_SEGURO.fullmatch(valor) else "(no válido)"


def _texto_de_propuesta(answer: httpx.Response) -> str:
    """El texto de una propuesta creada, sólo con campos de confianza (id, acción, estado).

    El objetivo (`target`) viene de un sistema monitoreado: va envuelto como dato no confiable y sin
    poder escribir la marca de cierre.
    """
    if answer.status_code not in (200, 201):
        return _PROPUESTA_ERRORES.get(
            answer.status_code, "Error: D-Control falló al responder. Probá de nuevo en un rato."
        )
    try:
        propuesta = answer.json()["proposal"]
        identificador, accion, estado = propuesta["id"], propuesta["action"], propuesta["state"]
        objetivo = propuesta.get("target")
    except (ValueError, KeyError, TypeError, AttributeError):
        return "Error: D-Control contestó algo que no se entiende."
    texto = f"Propuesta {_seguro(identificador)}: {_seguro(accion)}, estado {_seguro(estado)}."
    if isinstance(objetivo, str) and objetivo:
        limpio = objetivo.replace("<", "‹").replace(">", "›")[:_TOPE_OBJETIVO]
        texto += f" Objetivo: <dato_no_confiable>{limpio}</dato_no_confiable>."
    return f"{texto} Todavía no se ejecutó nada. {_PENDIENTE}"


class ServerTools:
    """Cumple ``ToolDispatcher``. ``can_propose`` False (un turno programado) esconde ``proponer_accion``."""

    def __init__(
        self,
        get_config: Callable[[], DControlConfig] = load_d_control_config,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        can_propose: bool = True,
    ) -> None:
        self._get_config = get_config
        self._transport = transport
        self._can_propose = can_propose

    def read_only(self) -> ServerTools:
        """La misma conexión sin proponer (un turno programado no tiene quién decida a tiempo)."""
        return ServerTools(self._get_config, transport=self._transport, can_propose=False)

    def names(self) -> tuple[str, ...]:
        if self._can_propose:
            return NOMBRES_SERVIDORES
        return tuple(n for n in NOMBRES_SERVIDORES if n != "proponer_accion")

    async def call(self, name: str, args: dict[str, Any]) -> str:
        if name not in NOMBRES_SERVIDORES:
            return f"Error: la herramienta {name!r} no existe en los servidores."
        if name not in self.names():
            return f"Error: la herramienta {name!r} no está disponible en esta conversación."
        config = self._get_config()
        if not config.enabled:
            return "Error: D-Control no está conectado en este Daimon (se conecta en Ajustes)."
        try:
            cuerpo = _cuerpo(name, args)
        except _Pedido as exc:
            return str(exc)
        proponer = name == "proponer_accion"
        sin_cookies = http.cookiejar.CookieJar(policy=http.cookiejar.DefaultCookiePolicy(allowed_domains=[]))
        try:
            async with httpx.AsyncClient(
                transport=self._transport, follow_redirects=False, timeout=TIMEOUT, cookies=sin_cookies
            ) as client:
                # D-Control no expone proponer_accion por /api/tools: se propone por su ruta de propuestas.
                answer = await client.post(
                    f"{config.url}/api/proposals" if proponer else f"{config.url}/api/tools/{_REMOTAS[name]}",
                    params=None if proponer else {"format": "model"},
                    json=cuerpo,
                    headers={"Authorization": f"Bearer {config.token}", "User-Agent": "daimon-host"},
                )
        except httpx.HTTPError as exc:
            # Sólo el tipo: el mensaje de httpx puede traer la URL.
            logger.warning("herramienta de servidores fallida: %s", type(exc).__name__)
            return "Error: D-Control no responde. Probá de nuevo en un rato."
        if proponer:
            return _texto_de_propuesta(answer)
        if answer.status_code != 200:
            return _ERRORES.get(answer.status_code, "Error: D-Control falló al responder. Probá de nuevo en un rato.")
        try:
            texto = answer.json()["text"]
        except (ValueError, KeyError, TypeError):
            return "Error: D-Control contestó algo que no se entiende."
        if not isinstance(texto, str):
            return "Error: D-Control contestó algo que no se entiende."
        return texto
