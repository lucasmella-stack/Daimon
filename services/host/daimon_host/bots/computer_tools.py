"""Las herramientas con las que un bot opera su computadora: mirar la pantalla, el mouse y el teclado.

Hablan con la API del contenedor (`services/bot-computer/api.py`) por el loopback de esta máquina,
con el token de esa computadora; el modelo nunca ve la dirección ni el token. La captura no vuelve
como texto: queda para que el bucle del agente la mande como imagen (`take_images`), y el modelo la
mira en el paso siguiente.

Mientras la persona tiene el control, ninguna acción corre: el bot espera. Para entrar a un sitio
usa su bóveda (`boveda_lista`, `boveda_escribir`): la clave va directo a la computadora, que la
escribe sólo si la página con el foco es de ese sitio; el modelo nunca la ve. Para lo que no le toca
(claves que no tiene, códigos, pagos, captchas, datos personales) usa `pedir_control`, que avisa en
la charla y termina el turno.
"""

from __future__ import annotations

import asyncio
import base64
import logging
from typing import Any

import httpx

from ..bot_computers import ComputadoraError, Computadoras
from ..bot_vault import BovedaBot

__all__ = ["NOMBRES_PC", "ComputerTools"]

logger = logging.getLogger(__name__)

NOMBRES_PC: tuple[str, ...] = (
    "pantalla_ver",
    "pantalla_clic",
    "pantalla_escribir",
    "pantalla_teclas",
    "pantalla_desplazar",
    "pedir_control",
    "boveda_lista",
    "boveda_escribir",
)
ANCHO, ALTO = 1280, 800
TIMEOUT = 20.0
MAX_TEXTO = 2000
MAX_MOTIVO = 300
#: Lo que dice la herramienta cuando la persona está usando la computadora.
_TOMADA = (
    "Error: la persona tiene el control de tu computadora. No hagas nada en ella hasta que te la "
    "devuelva; si querés, contale qué ibas a hacer."
)


class _Pedido(ValueError):
    """Un pedido mal armado por el modelo; su texto va al modelo."""


class _Tomada(Exception):
    """La computadora rechazó la acción porque la persona tiene el control."""


def _entero(args: dict[str, Any], clave: str, minimo: int, maximo: int) -> int:
    valor = args.get(clave)
    if isinstance(valor, float) and valor.is_integer():
        valor = int(valor)
    if isinstance(valor, bool) or not isinstance(valor, int) or not minimo <= valor <= maximo:
        raise _Pedido(f"{clave} tiene que ser un número entero entre {minimo} y {maximo}")
    return valor


class ComputerTools:
    """Las herramientas de la computadora de un bot, para un turno."""

    def __init__(
        self,
        computadoras: Computadoras,
        bot_id: str,
        *,
        boveda: BovedaBot | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._pcs = computadoras
        self._bot = bot_id
        self._boveda = boveda
        self._transport = transport
        self._imagenes: list[str] = []
        #: Si el bot pidió el control en este turno: el turno tiene que terminar ahí.
        self.pidio_control = False
        #: Si tocó algo en la computadora (clic, teclas…): un turno así no se reintenta solo.
        self.actuo = False
        self.pedido_actual: str | None = None

    def names(self) -> tuple[str, ...]:
        return NOMBRES_PC

    def take_images(self) -> list[str]:
        """Las capturas tomadas desde la última vez, como data URL, para mandarle al modelo."""
        imagenes, self._imagenes = self._imagenes, []
        return imagenes

    async def call(self, name: str, args: dict[str, Any]) -> str:
        if name not in NOMBRES_PC:
            return f"Error: la herramienta {name!r} no es de la computadora."
        try:
            if name == "pedir_control":
                return self._pedir_control(args)
            if self.pidio_control:
                # Ya pidió ayuda: lo que pidió que haga la persona no lo hace él en el mismo turno.
                return (
                    "Error: ya le pediste el control a la persona. No toques la computadora: terminá el turno "
                    "y esperá a que te la devuelva."
                )
            if name == "boveda_lista":
                return self._boveda_lista()
            if self._pcs.control(self._bot) == "persona":
                return _TOMADA
            if name == "boveda_escribir":
                return await self._boveda_escribir(args)
            if name == "pantalla_ver":
                return await self._ver()
            return await self._actuar(name, args)
        except _Pedido as exc:
            return f"Error: {exc}."
        except _Tomada:
            return _TOMADA
        except ComputadoraError as exc:
            return f"Error: {exc} Pedile a la persona que la encienda desde el botón «Computadora» de la charla."
        except httpx.HTTPError as exc:
            logger.warning("computadora del bot: la API no contestó (%s)", type(exc).__name__)
            return "Error: tu computadora no contestó. Probá de nuevo en unos segundos."

    # --- mirar --------------------------------------------------------------------------------------

    async def _ver(self) -> str:
        respuesta = await self._pedir("GET", "/screenshot")
        if respuesta.headers.get("content-type", "").split(";")[0] != "image/png" or not respuesta.content:
            return "Error: no se pudo sacar la captura."
        self._imagenes.append("data:image/png;base64," + base64.b64encode(respuesta.content).decode("ascii"))
        return (
            f"Captura tomada: la ves en el mensaje que sigue ({ANCHO}×{ALTO} píxeles; x crece hacia la "
            "derecha, y hacia abajo). Usá esas coordenadas para hacer clic."
        )

    # --- actuar -------------------------------------------------------------------------------------

    async def _actuar(self, name: str, args: dict[str, Any]) -> str:
        if name == "pantalla_clic":
            x, y = _entero(args, "x", 0, ANCHO - 1), _entero(args, "y", 0, ALTO - 1)
            boton = str(args.get("boton") or "izquierdo").strip().lower()
            if boton not in ("izquierdo", "derecho"):
                raise _Pedido("boton va 'izquierdo' o 'derecho'")
            doble = args.get("doble") is True
            tipo = "right_click" if boton == "derecho" else "double_click" if doble else "click"
            await self._accion({"type": tipo, "x": x, "y": y})
            return f"Hecho: clic {'doble ' if doble and boton == 'izquierdo' else ''}{boton} en ({x}, {y}). Mirá la pantalla para ver qué pasó."
        if name == "pantalla_escribir":
            texto = args.get("texto")
            if not isinstance(texto, str) or not texto or len(texto) > MAX_TEXTO:
                raise _Pedido(f"texto tiene que ser texto, de 1 a {MAX_TEXTO} caracteres")
            await self._accion({"type": "type", "text": texto})
            return f"Hecho: escribí {len(texto)} caracteres donde estaba el cursor."
        if name == "pantalla_teclas":
            teclas = args.get("teclas")
            if not isinstance(teclas, str) or not teclas.strip():
                raise _Pedido("teclas va como 'Return', 'ctrl+l' o 'alt+Tab'")
            await self._accion({"type": "key", "keys": teclas.strip()})
            return f"Hecho: apreté {teclas.strip()}."
        cantidad = _entero(args, "cantidad", -20, 20)
        await self._accion({"type": "scroll", "dy": cantidad})
        return f"Hecho: rueda {'abajo' if cantidad > 0 else 'arriba'} {abs(cantidad)} pasos."

    async def _accion(self, cuerpo: dict[str, Any]) -> None:
        self.actuo = True
        respuesta = await self._pedir("POST", "/action", json=cuerpo)
        if respuesta.status_code in (400, 403):
            # La API dice qué estuvo mal (teclas raras, texto largo): es para el modelo.
            try:
                cuerpo_error = respuesta.json()
            except ValueError:
                cuerpo_error = None
            detalle = str(cuerpo_error.get("error") or "")[:200] if isinstance(cuerpo_error, dict) else ""
            raise _Pedido(detalle or "la computadora no aceptó esa acción")
        if respuesta.status_code == 409:
            # La persona la tomó entre que el bot miró y actuó: la computadora misma lo frena.
            raise _Tomada
        if respuesta.status_code != 200:
            raise ComputadoraError("La computadora no hizo la acción.")

    async def _pedir(self, metodo: str, ruta: str, **kwargs: Any) -> httpx.Response:
        direccion, token = await asyncio.to_thread(self._pcs.api, self._bot)
        async with httpx.AsyncClient(
            base_url=direccion,
            timeout=TIMEOUT,
            follow_redirects=False,
            trust_env=False,
            transport=self._transport,
        ) as cliente:
            return await cliente.request(metodo, ruta, headers={"Authorization": f"Bearer {token}"}, **kwargs)

    # --- la bóveda -----------------------------------------------------------------------------------

    def _boveda_lista(self) -> str:
        entradas = self._boveda.lista(self._bot) if self._boveda is not None else []
        if not entradas:
            return "Tu bóveda está vacía. Para entrar a un sitio, pedile a la persona el control con pedir_control."
        # El usuario no se muestra: el modelo puede ser de la nube y no lo necesita para escribirlo.
        filas = "; ".join(f"{e.nombre} ({e.sitio}{', con usuario' if e.usuario else ''})" for e in entradas)
        return (
            f"Claves guardadas: {filas}. Para usar una: abrí su página de ingreso en Chromium, hacé clic en el "
            "campo y llamá a boveda_escribir con el nombre y el campo. No las ves nunca."
        )

    async def _boveda_escribir(self, args: dict[str, Any]) -> str:
        nombre, campo = args.get("nombre"), args.get("campo")
        if campo not in ("usuario", "clave"):
            raise _Pedido("campo va 'usuario' o 'clave'")
        if not isinstance(nombre, str) or not nombre.strip():
            raise _Pedido("nombre es el de una clave de boveda_lista")
        datos = self._boveda.para_escribir(self._bot, nombre) if self._boveda is not None else None
        if datos is None:
            return (
                f"Error: no hay ninguna clave llamada {nombre.strip()!r} en tu bóveda (mirá boveda_lista). Si "
                "hace falta entrar, usá pedir_control para que la persona lo haga."
            )
        sitio, usuario, clave = datos
        texto = clave if campo == "clave" else usuario
        if not texto:
            raise _Pedido(f"esa entrada no tiene {campo} guardado")
        self.actuo = True
        respuesta = await self._pedir("POST", "/secret", json={"text": texto, "site": sitio, "field": campo})
        if respuesta.status_code == 409:
            raise _Tomada
        if respuesta.status_code in (400, 422):
            try:
                detalle = str((respuesta.json() or {}).get("error") or "")[:300]
            except (ValueError, AttributeError):
                detalle = ""
            raise _Pedido(detalle or "la computadora no la escribió")
        if respuesta.status_code != 200:
            raise ComputadoraError("La computadora no la escribió.")
        que = "la clave" if campo == "clave" else "el usuario"
        return f"Hecho: escribí {que} de {nombre.strip()} ({sitio}) donde estaba el cursor. Mirá la pantalla."

    # --- pedir ayuda --------------------------------------------------------------------------------

    def _pedir_control(self, args: dict[str, Any]) -> str:
        motivo = args.get("motivo")
        if not isinstance(motivo, str) or not motivo.strip() or len(motivo) > MAX_MOTIVO:
            raise _Pedido(f"motivo tiene que decir qué hace falta, en hasta {MAX_MOTIVO} caracteres")
        motivo = " ".join(motivo.split())
        self._pcs.pedir_control(self._bot, motivo)
        self.pidio_control = True
        self.pedido_actual = motivo
        return (
            "Listo: la persona ve tu pedido en la charla, con el botón para tomar el control. No toques la "
            "computadora mientras tanto. Terminá el turno diciéndole en una frase qué necesitás que haga; "
            "cuando te la devuelva y te escriba, seguís."
        )
