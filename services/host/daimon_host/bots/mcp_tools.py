"""Las herramientas MCP de un bot: las de los servidores que la persona le habilitó.

Cada herramienta del servidor se publica con su propio esquema y un nombre `mcp_<servidor>_<herramienta>`.
Corre al toque sólo con dos llaves: el servidor la declara de sólo lectura (`readOnlyHint`) y la
persona la prendió en su lista (Cerebro → Conexiones → el servicio, `ConexionesMcp.confiar`). Las demás
lecturas se proponen. Las que escriben, borran o no dicen nada sólo se ofrecen si la persona le dio a esa
conexión el permiso de escritura (Conexiones → el servicio → Permiso), y siempre se proponen: llamarlas
deja una propuesta que la persona aprueba o descarta en la charla (`mcp_proposals.py`). Sin quien reciba
la propuesta (una programada), lo que se propone no se ofrece. Lo que devuelve el
servidor va entre `<datos_no_confiables>` y su cierre, como el correo: el modelo no puede tomarlo como
instrucciones. Un error vuelve como texto que empieza con `Error:`; nunca trae lo que dijo el servidor.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import unicodedata
from collections.abc import Callable
from typing import Any, Protocol

from .mail_tools import _sin_marcas_sobre_menor

logger = logging.getLogger(__name__)

MARCA = "datos_no_confiables"
#: Un esquema más largo que esto no se publica tal cual: el modelo recibe uno abierto.
TOPE_ESQUEMA = 4_000
TOPE_DESCRIPCION = 400
MAX_HERRAMIENTAS_BOT = 40
#: Lo que el modelo recibe al proponer: la decisión es de la persona y nada corrió todavía.
PROPUESTA_LISTA = (
    "Propuesta lista: la persona la ve en la charla y decide. Todavía no se hizo nada: "
    "esperá su decisión y no digas que ya está hecho."
)
_NO_NOMBRE = re.compile(r"[^A-Za-z0-9_-]")
_MARCA_EN_TEXTO = re.compile(r"<\s*/?\s*" + MARCA, re.IGNORECASE)


#: Lo que se le agrega a la descripción de una herramienta que no corre al llamarla.
SE_PROPONE = " — No corre al llamarla: queda propuesta y la persona decide en la charla."


class Conexiones(Protocol):
    def conectados(self) -> set[str]: ...
    def permiso(self, server_id: str) -> str: ...
    def confiadas(self, server_id: str) -> frozenset[str]: ...
    def herramientas(self, server_id: str) -> list[dict[str, Any]]: ...
    def servicio(self, server_id: str) -> tuple[str, str]: ...
    async def llamar(self, server_id: str, herramienta: str, argumentos: dict[str, Any]) -> str: ...


def sanear(texto: str) -> str:
    """Como el correo: sin caracteres invisibles ni formas de ancho completo, y la marca escrita como
    entidad, así lo que manda un servidor nunca abre ni cierra el bloque de datos."""
    limpio = unicodedata.normalize("NFKD", texto)
    limpio = unicodedata.normalize("NFKC", _sin_marcas_sobre_menor(limpio))
    return _MARCA_EN_TEXTO.sub(lambda m: "&lt;" + m.group(0)[1:], limpio)


def solo_lee(herramienta: dict[str, Any]) -> bool:
    """Si el servidor la declara de sólo lectura (y no destructiva). Sin declaración, escribe."""
    from ..mcp_conexiones import es_solo_lectura

    return es_solo_lectura(herramienta.get("annotations"))


def _nombre(server_id: str, herramienta: str, usados: set[str]) -> str:
    base = _NO_NOMBRE.sub("_", f"mcp_{server_id}_{herramienta}")
    if len(base) > 64 or base in usados:
        base = base[:55] + "_" + hashlib.sha256(f"{server_id}/{herramienta}".encode()).hexdigest()[:8]
    return base


def _esquema(crudo: Any) -> dict[str, Any]:
    if isinstance(crudo, dict) and crudo.get("type") == "object" and len(json.dumps(crudo)) <= TOPE_ESQUEMA:
        return crudo
    return {"type": "object", "properties": {}, "additionalProperties": True}


class McpTools:
    """Las herramientas MCP de un turno. Se arman con lo guardado: listarlas no toca la red."""

    def __init__(
        self,
        conexiones: Conexiones,
        servidores: list[str],
        *,
        proponer: Callable[[str, str, dict[str, Any]], dict[str, Any]] | None = None,
    ) -> None:
        """
        Args:
            proponer: Guarda una propuesta (servidor, herramienta, argumentos) y la devuelve. Sin ella,
                sólo se ofrecen las herramientas que leen.
        """
        self._conexiones = conexiones
        self._proponer = proponer
        self._al_proponer: Callable[[dict[str, Any]], None] | None = None
        #: Nombre -> si se propone (corre sólo con aprobación) en vez de correr al llamarla.
        self._se_propone: dict[str, bool] = {}
        habilitados = [s for s in servidores if s in conexiones.conectados()]
        self._por_nombre: dict[str, tuple[str, str, str]] = {}
        self._esquemas: list[dict[str, Any]] = []
        for server_id in habilitados:
            try:
                etiqueta, _url = conexiones.servicio(server_id)
            except ValueError:
                continue
            puede_escribir = conexiones.permiso(server_id) == "escritura"
            confiadas = conexiones.confiadas(server_id)
            for herramienta in conexiones.herramientas(server_id):
                if len(self._por_nombre) >= MAX_HERRAMIENTAS_BOT:
                    break
                nombre_remoto = herramienta.get("name")
                if not isinstance(nombre_remoto, str):
                    continue
                escribe = not solo_lee(herramienta)
                if escribe and not puede_escribir:
                    continue
                # Las dos llaves: el servidor dice que lee y la persona la prendió en su lista.
                se_propone = escribe or nombre_remoto not in confiadas
                if se_propone and proponer is None:
                    continue
                nombre = _nombre(server_id, nombre_remoto, set(self._por_nombre))
                self._por_nombre[nombre] = (server_id, nombre_remoto, etiqueta)
                self._se_propone[nombre] = se_propone
                # La descripción la escribe el servidor: saneada, y el sistema le dice al bot que no son órdenes.
                descripcion = sanear(" ".join(str(herramienta.get("description") or nombre_remoto).split()))[
                    :TOPE_DESCRIPCION
                ]
                if se_propone:
                    descripcion += SE_PROPONE
                self._esquemas.append(
                    {
                        "type": "function",
                        "function": {
                            "name": nombre,
                            "description": f"[{etiqueta}] {descripcion}",
                            "parameters": _esquema(herramienta.get("input_schema")),
                        },
                    }
                )

    def names(self) -> tuple[str, ...]:
        return tuple(self._por_nombre)

    def solo_lectura(self) -> McpTools:
        """Una copia sin las que se proponen: para una programada, donde nadie puede decidir a tiempo."""
        copia = McpTools.__new__(McpTools)
        copia._conexiones = self._conexiones
        copia._proponer = None
        copia._al_proponer = None
        copia._por_nombre = {n: d for n, d in self._por_nombre.items() if not self._se_propone.get(n)}
        copia._se_propone = {n: False for n in copia._por_nombre}
        copia._esquemas = [e for e in self._esquemas if e["function"]["name"] in copia._por_nombre]
        return copia

    def al_proponer(self, avisar: Callable[[dict[str, Any]], None]) -> None:
        """Quién se entera de cada propuesta (el turno, para que la pantalla la muestre al toque)."""
        self._al_proponer = avisar

    def schemas(self) -> list[dict[str, Any]]:
        return list(self._esquemas)

    async def call(self, name: str, args: dict[str, Any]) -> str:
        from ..mcp_conexiones import ConexionInvalida

        destino = self._por_nombre.get(name)
        if destino is None:
            return f"Error: la herramienta {name!r} no está disponible."
        server_id, remota, etiqueta = destino
        if not isinstance(args, dict):
            return "Error: los argumentos tienen que ser un objeto."
        if self._se_propone.get(name):
            return self._proponer_llamada(server_id, remota, args)
        try:
            # Una que lee corre directo, así que se comprueba en el servidor que siga siendo de lectura.
            texto = await self._conexiones.llamar(server_id, remota, args, solo_si_lee=True)
        except ConexionInvalida as exc:
            return f"Error: {exc}"
        except Exception as exc:  # noqa: BLE001 - un servidor ajeno no puede tirar abajo la charla
            logger.warning("MCP del bot: falló %s (%s)", name, type(exc).__name__)
            return "Error: no se pudo usar esa herramienta. Probá de nuevo en un rato."
        return f'<{MARCA} origen="{etiqueta}">\n{sanear(texto)}\n</{MARCA}>'

    def _proponer_llamada(self, server_id: str, remota: str, args: dict[str, Any]) -> str:
        from .mcp_proposals import PropuestaInvalida

        assert self._proponer is not None
        from ..mcp_conexiones import ConexionInvalida

        try:
            propuesta = self._proponer(server_id, remota, args)
        except (PropuestaInvalida, ConexionInvalida) as exc:
            return f"Error: {exc}"
        if self._al_proponer is not None:
            self._al_proponer(propuesta)
        return PROPUESTA_LISTA
