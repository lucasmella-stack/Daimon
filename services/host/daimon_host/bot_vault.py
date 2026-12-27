"""La bóveda de cada bot: usuarios y claves de los sitios donde entra con su computadora.

Cada bot tiene la suya (el de LinkedIn no ve la de GitHub). Va cifrada con la misma bóveda que el
correo (AES-GCM, `bot-vault.json/.key`). Ni la pantalla ni el modelo ven nunca una clave: la app
lista nombre, sitio y usuario; el bot pide que se escriba (`boveda_escribir`) y la computadora la
tipea sólo si la página con el foco es del sitio guardado (`services/bot-computer/secreto.py`).

Lo financiero no entra: Trade Republic lo maneja la persona, a mano.
"""

from __future__ import annotations

import json
import re
import secrets
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from .config import default_config_path

MAX_ENTRADAS = 50
MAX_CAMPO = 300
MAX_CLAVE = 1000
#: Sitios que no entran a la bóveda: ahí el bot no opera nunca.
PROHIBIDOS: tuple[str, ...] = ("traderepublic.com",)
#: Dominios donde cualquiera publica en un subdominio: guardarlos enteros mandaría la clave a la
#: página de cualquiera (`atacante.github.io`). Se guarda el sitio completo (`lucas.github.io`).
COMPARTIDOS: frozenset[str] = frozenset({
    "github.io", "gitlab.io", "vercel.app", "netlify.app", "pages.dev", "workers.dev", "herokuapp.com",
    "web.app", "firebaseapp.com", "appspot.com", "blogspot.com", "azurewebsites.net", "cloudfront.net",
    "onrender.com", "fly.dev", "glitch.me", "repl.co", "wordpress.com", "substack.com", "notion.site",
})  # fmt: skip
#: Los de país en dos partes (`com.ar`, `co.uk`): son sufijos, no sitios.
_SUFIJO_PAIS = re.compile(r"^(com|co|net|org|gov|gob|edu|ac|nom|mil|ltd|plc)\.[a-z]{2}$")
_HOST = re.compile(r"^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")


class BovedaError(ValueError):
    """Un dato que no se puede guardar. El texto va a la pantalla tal cual."""


@dataclass(frozen=True, slots=True)
class Entrada:
    id: str
    nombre: str
    sitio: str
    usuario: str

    def publico(self) -> dict[str, Any]:
        return {"id": self.id, "name": self.nombre, "site": self.sitio, "user": self.usuario}


def normalizar_sitio(valor: str) -> str:
    """`https://www.GitHub.com/login` → `github.com`. El sitio es el dominio, sin www ni ruta."""
    texto = valor.strip().lower()
    if not texto:
        raise BovedaError("Falta el sitio, por ejemplo github.com.")
    host = urlsplit(texto if "://" in texto else f"https://{texto}").hostname or ""
    host = host.removeprefix("www.").rstrip(".")
    if not _HOST.fullmatch(host):
        raise BovedaError("El sitio va como un dominio, por ejemplo github.com.")
    if host in COMPARTIDOS or _SUFIJO_PAIS.fullmatch(host):
        raise BovedaError(
            f"{host} lo comparten muchos sitios: guardá el sitio completo, por ejemplo tu-usuario.{host}."
        )
    for prohibido in PROHIBIDOS:
        if host == prohibido or host.endswith("." + prohibido):
            raise BovedaError("Trade Republic no entra a la bóveda: esa cuenta la manejás vos, a mano.")
    return host


def _texto(valor: object, nombre: str, tope: int, *, vacio: bool = False, tal_cual: bool = False) -> str:
    if not isinstance(valor, str) or len(valor) > tope or (not vacio and not valor.strip()):
        raise BovedaError(f"{nombre} tiene que ser texto, de hasta {tope} caracteres.")
    # Una clave puede tener espacios que cuentan: se guarda tal cual.
    return valor if tal_cual else valor.strip()


class BovedaBot:
    def __init__(self, config_path: Path | None = None) -> None:
        from .mail.vault import MailVault

        base = config_path or default_config_path()
        self._vault = MailVault(base.with_name("bot-vault.json"), base.with_name("bot-vault.key"))
        self._lock = threading.Lock()

    def _leer(self, bot_id: str) -> list[dict[str, str]]:
        try:
            return list(json.loads(self._vault.refresh_token(bot_id))["entradas"])
        except KeyError:
            return []

    def _guardar(self, bot_id: str, entradas: list[dict[str, str]]) -> None:
        if entradas:
            self._vault.put_account(bot_id, json.dumps({"entradas": entradas}))
        else:
            self._vault.delete_account(bot_id)

    def lista(self, bot_id: str) -> list[Entrada]:
        """Lo que se puede mostrar: nombre, sitio y usuario. Nunca la clave."""
        return [Entrada(e["id"], e["nombre"], e["sitio"], e["usuario"]) for e in self._leer(bot_id)]

    def agregar(self, bot_id: str, nombre: object, sitio: object, usuario: object, clave: object) -> Entrada:
        nombre_ = _texto(nombre, "El nombre", MAX_CAMPO)
        sitio_ = normalizar_sitio(sitio if isinstance(sitio, str) else "")
        usuario_ = _texto(usuario, "El usuario", MAX_CAMPO, vacio=True)
        clave_ = _texto(clave, "La clave", MAX_CLAVE, tal_cual=True)
        with self._lock:
            entradas = self._leer(bot_id)
            if len(entradas) >= MAX_ENTRADAS:
                raise BovedaError(f"La bóveda de un bot guarda hasta {MAX_ENTRADAS} claves.")
            if any(e["nombre"].lower() == nombre_.lower() for e in entradas):
                raise BovedaError("Ya hay una clave con ese nombre: borrala o usá otro nombre.")
            nueva = {
                "id": secrets.token_hex(6),
                "nombre": nombre_,
                "sitio": sitio_,
                "usuario": usuario_,
                "clave": clave_,
            }
            self._guardar(bot_id, [*entradas, nueva])
        return Entrada(nueva["id"], nombre_, sitio_, usuario_)

    def editar(
        self, bot_id: str, entrada_id: str, nombre: object, sitio: object, usuario: object, clave: object
    ) -> Entrada | None:
        """Cambia una entrada. Con la clave vacía sigue la guardada, salvo que cambie el sitio: ahí hay
        que escribirla de nuevo, para que nadie la mande a otra página sin saberla."""
        nombre_ = _texto(nombre, "El nombre", MAX_CAMPO)
        sitio_ = normalizar_sitio(sitio if isinstance(sitio, str) else "")
        usuario_ = _texto(usuario, "El usuario", MAX_CAMPO, vacio=True)
        clave_ = _texto(clave, "La clave", MAX_CLAVE, vacio=True, tal_cual=True)
        with self._lock:
            entradas = self._leer(bot_id)
            actual = next((e for e in entradas if e["id"] == entrada_id), None)
            if actual is None:
                return None
            if any(e is not actual and e["nombre"].lower() == nombre_.lower() for e in entradas):
                raise BovedaError("Ya hay una clave con ese nombre: borrala o usá otro nombre.")
            if not clave_.strip():
                if sitio_ != actual["sitio"]:
                    raise BovedaError("Cambiaste el sitio: escribí la contraseña de nuevo.")
                clave_ = actual["clave"]
            actual.update(nombre=nombre_, sitio=sitio_, usuario=usuario_, clave=clave_)
            self._guardar(bot_id, entradas)
        return Entrada(entrada_id, nombre_, sitio_, usuario_)

    def borrar(self, bot_id: str, entrada_id: str) -> bool:
        with self._lock:
            entradas = self._leer(bot_id)
            quedan = [e for e in entradas if e["id"] != entrada_id]
            if len(quedan) == len(entradas):
                return False
            self._guardar(bot_id, quedan)
            return True

    def borrar_todo(self, bot_id: str) -> None:
        with self._lock:
            self._vault.delete_account(bot_id)

    def para_escribir(self, bot_id: str, nombre: str) -> tuple[str, str, str] | None:
        """(sitio, usuario, clave) de la entrada con ese nombre, para mandarla a la computadora."""
        buscado = nombre.strip().lower()
        for e in self._leer(bot_id):
            if e["nombre"].lower() == buscado:
                return e["sitio"], e["usuario"], e["clave"]
        return None
