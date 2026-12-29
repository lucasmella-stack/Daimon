"""Importar la sesión de tu navegador al navegador de Daimon, dominio por dominio.

La persona elige de qué navegador y qué dominios (sólo esos, nunca todo),
y las cookies de esos dominios pasan al navegador de Daimon para no tener que iniciar sesión de nuevo.

- Chromium y familia (Chromium, Chrome, Brave, Edge, en paquete normal, snap o flatpak): la base
  `Cookies` con los valores cifrados. En Linux, `v10` se cifra con una clave fija de Chromium (no hay
  secreto que pedir); `v11` usa el llavero del sistema y todavía no se lee: se dice cuántas faltaron.
  Desde la versión 24 de la base, el valor descifrado lleva delante el SHA-256 del dominio.
- Firefox: `cookies.sqlite`, sin cifrar.

La base se copia a una carpeta temporal antes de leerla (el navegador puede tenerla abierta) y la copia
se borra. Las cookies van cifradas con la bóveda del correo (`browser-cookies.json/.key`), por dominio.
Nunca vuelven en una respuesta ni van a un log: la pantalla ve dominios y cantidades.
"""

from __future__ import annotations

import configparser
import contextlib
import hashlib
import json
import logging
import os
import re
import shutil
import sqlite3
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .config import default_config_path

logger = logging.getLogger(__name__)

MAX_DOMINIOS = 20
#: Las cookies de sesión (las que el navegador borra al cerrarse) duran esto en Daimon.
VIDA_SESION = 7 * 86_400
#: Segundos niveles genéricos bajo un código de país (`com.ar`, `co.uk`…): no son un sitio.
_SLD_GENERICOS = frozenset(
    {
        "com",
        "net",
        "org",
        "gob",
        "gov",
        "edu",
        "co",
        "ac",
        "mil",
        "int",
        "nom",
        "or",
        "ne",
        "go",
        "gv",
        "tur",
        "info",
        "biz",
        "ltd",
        "plc",
        "sch",
    }
)
#: Plataformas donde cada cliente tiene su subdominio: el sufijo solo traería las sesiones de todos.
_PLATAFORMAS = frozenset(
    {
        "github.io", "gitlab.io", "vercel.app", "netlify.app", "pages.dev", "workers.dev", "herokuapp.com",
        "web.app", "firebaseapp.com", "appspot.com", "blogspot.com", "cloudfront.net", "azurewebsites.net",
        "s3.amazonaws.com", "onrender.com", "fly.dev", "railway.app", "glitch.me", "repl.co", "ngrok.io",
        "ngrok-free.app", "trycloudflare.com", "ts.net", "duckdns.org", "myshopify.com", "wordpress.com",
        "substack.com", "notion.site", "carrd.co", "wixsite.com", "squarespace.com", "webflow.io",
    }
)  # fmt: skip
#: Microsegundos entre 1601 (el reloj de Chromium) y 1970.
_EPOCA_CHROMIUM = 11_644_473_600
_DOMINIO = re.compile(r"(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}")
_SAME_SITE_CHROMIUM = {-1: "Lax", 0: "None", 1: "Lax", 2: "Strict"}
_SAME_SITE_FIREFOX = {0: "None", 1: "Lax", 2: "Strict"}

#: Dónde vive cada navegador, relativo a la carpeta personal.
_CHROMIUM = (
    ("Chromium", "snap/chromium/common/chromium"),
    ("Chromium", ".config/chromium"),
    ("Chromium", ".var/app/org.chromium.Chromium/config/chromium"),
    ("Chrome", ".config/google-chrome"),
    ("Chrome", ".var/app/com.google.Chrome/config/google-chrome"),
    ("Brave", ".config/BraveSoftware/Brave-Browser"),
    ("Brave", ".var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser"),
    ("Edge", ".config/microsoft-edge"),
)
_FIREFOX = (
    ("Firefox", "snap/firefox/common/.mozilla/firefox"),
    ("Firefox", ".mozilla/firefox"),
    ("Firefox", ".var/app/org.mozilla.firefox/.mozilla/firefox"),
)


class ImportacionInvalida(ValueError):
    """Lo pedido no se puede importar. El texto va a la pantalla tal cual."""


@dataclass(frozen=True, slots=True)
class Perfil:
    id: str
    navegador: str
    nombre: str
    base: Path
    tipo: str  # "chromium" | "firefox"

    def publico(self) -> dict[str, str]:
        return {
            "id": self.id,
            "browser": self.navegador,
            "profile": self.nombre,
            "label": f"{self.navegador} · {self.nombre}",
        }


def _casa() -> Path:
    # Para las pruebas y para un host aislado: dónde buscar los navegadores.
    return Path(os.environ.get("DAIMON_NAVEGADORES_HOME") or Path.home())


def _id(navegador: str, ruta: Path) -> str:
    return navegador.lower() + "-" + hashlib.sha256(str(ruta).encode()).hexdigest()[:10]


def perfiles() -> list[Perfil]:
    """Los perfiles con cookies que hay en esta compu. Sólo mira que existan los archivos."""
    casa = _casa()
    encontrados: list[Perfil] = []
    for navegador, relativa in _CHROMIUM:
        raiz = casa / relativa
        try:
            carpetas = sorted(raiz.iterdir()) if raiz.is_dir() else []
        except OSError:
            continue
        for carpeta in carpetas:
            if not (carpeta.name == "Default" or carpeta.name.startswith("Profile ")):
                continue
            for base in (carpeta / "Cookies", carpeta / "Network" / "Cookies"):
                if base.is_file():
                    encontrados.append(Perfil(_id(navegador, base), navegador, carpeta.name, base, "chromium"))
                    break
    for navegador, relativa in _FIREFOX:
        raiz = casa / relativa
        ini = raiz / "profiles.ini"
        if not ini.is_file():
            continue
        config = configparser.ConfigParser()
        try:
            config.read(ini, encoding="utf-8")
        except configparser.Error:
            continue
        for seccion in config.sections():
            ruta = config.get(seccion, "Path", fallback="")
            if not ruta:
                continue
            carpeta = Path(ruta) if config.get(seccion, "IsRelative", fallback="1") == "0" else raiz / ruta
            base = carpeta / "cookies.sqlite"
            if base.is_file():
                nombre = config.get(seccion, "Name", fallback=carpeta.name)
                encontrados.append(Perfil(_id(navegador, base), navegador, nombre, base, "firefox"))
    return encontrados


def validar_dominios(valores: Any) -> list[str]:
    """Dominios como `github.com` o `app.ejemplo.com`: sin esquema, sin comodines, al menos un punto."""
    if not isinstance(valores, list) or not valores:
        raise ImportacionInvalida("Decí al menos un dominio, por ejemplo github.com.")
    if len(valores) > MAX_DOMINIOS:
        raise ImportacionInvalida(f"Como mucho {MAX_DOMINIOS} dominios por vez.")
    limpios: list[str] = []
    for valor in valores:
        if not isinstance(valor, str):
            raise ImportacionInvalida("Los dominios van como texto.")
        dominio = valor.strip().lower().lstrip(".")
        dominio = re.sub(r"^https?://", "", dominio).split("/")[0]
        if dominio.startswith("www."):
            dominio = dominio[4:]
        if not _DOMINIO.fullmatch(dominio):
            raise ImportacionInvalida(f"«{valor}» no parece un dominio (por ejemplo github.com).")
        if _es_sufijo_publico(dominio):
            raise ImportacionInvalida(
                f"«{dominio}» es un sufijo que comparten muchos sitios: escribí el sitio entero (por ejemplo banco.com.ar)."
            )
        limpios.append(dominio)
    return list(dict.fromkeys(limpios))


def _es_sufijo_publico(dominio: str) -> bool:
    """Un aproximado de la lista de sufijos públicos: `com.ar`, `co.uk`, `github.io`…"""
    partes = dominio.split(".")
    if dominio in _PLATAFORMAS:
        return True
    return len(partes) == 2 and len(partes[1]) == 2 and partes[0] in _SLD_GENERICOS


def _es_del_dominio(host: str, dominio: str) -> bool:
    host = host.lstrip(".").lower()
    return host == dominio or host.endswith("." + dominio)


def _copia(base: Path, carpeta: Path) -> Path:
    """Copia la base (y su diario) para leerla sin chocar con el navegador abierto."""
    destino = carpeta / base.name
    shutil.copy2(base, destino)
    for sufijo in ("-wal", "-shm", "-journal"):
        extra = base.with_name(base.name + sufijo)
        if extra.is_file():
            shutil.copy2(extra, destino.with_name(destino.name + sufijo))
    return destino


def _clave_v10() -> bytes:
    """La clave con la que Chromium cifra en Linux cuando no usa el llavero (está en su código)."""
    return hashlib.pbkdf2_hmac("sha1", b"peanuts", b"saltysalt", 1, 16)


def _descifrar_v10(valor: bytes, *, con_hash: bool) -> str:
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    from cryptography.hazmat.primitives.padding import PKCS7

    descifrador = Cipher(algorithms.AES(_clave_v10()), modes.CBC(b" " * 16)).decryptor()
    crudo = descifrador.update(valor[3:]) + descifrador.finalize()
    quitar = PKCS7(128).unpadder()
    plano = quitar.update(crudo) + quitar.finalize()
    if con_hash:
        plano = plano[32:]
    return plano.decode("utf-8")


def _leer_chromium(base: Path, dominios: list[str]) -> tuple[list[dict[str, Any]], int]:
    cookies: list[dict[str, Any]] = []
    sin_leer = 0
    with contextlib.closing(sqlite3.connect(f"file:{base}?mode=ro", uri=True)) as conexion:
        try:
            fila = conexion.execute("SELECT value FROM meta WHERE key = 'version'").fetchone()
            version = int(fila[0]) if fila else 0
        except (sqlite3.Error, ValueError):
            version = 0
        filas = conexion.execute(
            "SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite FROM cookies"
        ).fetchall()
    for host, nombre, valor, cifrado, ruta, vence, segura, solo_http, same_site in filas:
        if not any(_es_del_dominio(host, d) for d in dominios):
            continue
        if not valor and cifrado:
            prefijo = bytes(cifrado[:3])
            if prefijo != b"v10":
                sin_leer += 1
                continue
            try:
                valor = _descifrar_v10(bytes(cifrado), con_hash=version >= 24)
            except (ValueError, UnicodeDecodeError):
                sin_leer += 1
                continue
        expira = (vence / 1_000_000 - _EPOCA_CHROMIUM) if vence else -1
        sitio = _SAME_SITE_CHROMIUM.get(same_site, "Lax")
        cookies.append(_cookie(host, nombre, valor, ruta, expira, bool(segura), bool(solo_http), sitio))
    return cookies, sin_leer


def _leer_firefox(base: Path, dominios: list[str]) -> tuple[list[dict[str, Any]], int]:
    cookies: list[dict[str, Any]] = []
    with contextlib.closing(sqlite3.connect(f"file:{base}?mode=ro", uri=True)) as conexion:
        filas = conexion.execute(
            "SELECT host, name, value, path, expiry, isSecure, isHttpOnly, sameSite FROM moz_cookies"
        ).fetchall()
    for host, nombre, valor, ruta, vence, segura, solo_http, same_site in filas:
        if not any(_es_del_dominio(host, d) for d in dominios):
            continue
        # Firefox guarda segundos (algunas versiones, milisegundos).
        expira = vence / 1000 if vence and vence > 10**11 else (vence or -1)
        cookies.append(
            _cookie(
                host,
                nombre,
                valor,
                ruta,
                expira,
                bool(segura),
                bool(solo_http),
                _SAME_SITE_FIREFOX.get(same_site, "Lax"),
            )
        )
    return cookies, 0


def _cookie(
    host: str, nombre: str, valor: str, ruta: str, expira: float, segura: bool, solo_http: bool, sitio: str
) -> dict[str, Any]:
    # SameSite=None sin Secure lo rechaza el navegador: se baja a Lax.
    if sitio == "None" and not segura:
        sitio = "Lax"
    return {
        "name": nombre,
        "value": valor,
        "domain": host,
        "path": ruta or "/",
        "expires": float(expira) if expira and expira > 0 else -1,
        "httpOnly": solo_http,
        "secure": segura,
        "sameSite": sitio,
    }


def leer(perfil: Perfil, dominios: list[str]) -> tuple[dict[str, list[dict[str, Any]]], int]:
    """Las cookies de esos dominios, por dominio, sin las vencidas. Y cuántas no se pudieron leer."""
    with tempfile.TemporaryDirectory(prefix="daimon-cookies-") as carpeta:
        try:
            copia = _copia(perfil.base, Path(carpeta))
            todas, sin_leer = (_leer_chromium if perfil.tipo == "chromium" else _leer_firefox)(copia, dominios)
        except (sqlite3.Error, OSError, TypeError, ValueError, AttributeError) as exc:
            logger.warning("cookies: no se pudo leer la base de %s (%s)", perfil.navegador, type(exc).__name__)
            raise ImportacionInvalida("No se pudo leer las cookies de ese navegador.") from None
    ahora = time.time()
    por_dominio: dict[str, list[dict[str, Any]]] = {d: [] for d in dominios}
    for cookie in todas:
        if 0 < cookie["expires"] < ahora:
            continue
        if cookie["expires"] <= 0:
            # En el navegador muere al cerrarlo; en Daimon no puede durar para siempre.
            cookie["expires"] = ahora + VIDA_SESION
        dominio = next(d for d in dominios if _es_del_dominio(cookie["domain"], d))
        por_dominio[dominio].append(cookie)
    return por_dominio, sin_leer


class BovedaCookies:
    """Las cookies importadas, cifradas, una entrada por dominio. Es la bóveda del correo con otros archivos."""

    def __init__(self, config_path: Path | None = None) -> None:
        from .mail.vault import MailVault

        base = config_path or default_config_path()
        self._vault = MailVault(base.with_name("browser-cookies.json"), base.with_name("browser-cookies.key"))

    def locked(self) -> bool:
        return self._vault.locked()

    def guardar(self, dominio: str, cookies: list[dict[str, Any]], origen: str) -> None:
        self._vault.put_account(dominio, json.dumps({"cookies": cookies, "origen": origen}))

    def importados(self) -> list[dict[str, Any]]:
        """Dominio, cantidad, de dónde vino y cuándo. Sin ningún valor."""
        salida = []
        for cuenta in self._vault.accounts():
            datos = self._leer(cuenta.email)
            salida.append(
                {
                    "domain": cuenta.email,
                    "count": len(datos.get("cookies") or []),
                    "source": datos.get("origen") or "",
                    "imported_at": cuenta.connected_at,
                }
            )
        return salida

    def todas(self) -> list[dict[str, Any]]:
        """Todas las cookies guardadas, para el navegador de Daimon. Las vencidas no van."""
        return self.de({cuenta.email for cuenta in self._vault.accounts()})

    def de(self, dominios: set[str]) -> list[dict[str, Any]]:
        """Las cookies guardadas de esos dominios, sin las vencidas."""
        ahora = time.time()
        return [
            c
            for cuenta in self._vault.accounts()
            if cuenta.email in dominios
            for c in (self._leer(cuenta.email).get("cookies") or [])
            if not (0 < c.get("expires", -1) < ahora)
        ]

    def borrar(self, dominio: str) -> bool:
        if dominio not in {c.email for c in self._vault.accounts()}:
            return False
        self._vault.delete_account(dominio)
        return True

    def reset(self) -> None:
        self._vault.reset()

    def _leer(self, dominio: str) -> dict[str, Any]:
        from .mail.vault import VaultLocked

        try:
            return json.loads(self._vault.refresh_token(dominio))
        except (KeyError, VaultLocked, ValueError):
            return {}
