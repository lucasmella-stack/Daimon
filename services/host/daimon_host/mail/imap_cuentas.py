"""Las cuentas de correo que no son Gmail: IMAP para leer y SMTP para mandar, con contraseña de aplicación.

Una cuenta guarda su servidor de entrada, el de salida y la contraseña, todo cifrado con la bóveda del
correo en archivos propios (`imap-accounts.json`, `imap-accounts.key`). Antes de guardarla se entra a
los dos servidores con esos datos: una cuenta que no entra no se guarda. Nunca se manda un correo para
probar.

TLS siempre (IMAPS o STARTTLS, con el certificado verificado). Sin cifrar sólo hacia loopback, que es
donde corren los puentes locales (Proton Bridge) y los servidores de las pruebas.

Los proveedores conocidos se reconocen por el dominio de la dirección y completan los servidores. Los
textos de error son fijos: nunca repiten la contraseña ni lo que contestó el servidor.
"""

from __future__ import annotations

import contextlib
import imaplib
import ipaddress
import json
import logging
import smtplib
import ssl
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Literal

from ..config import default_config_path
from .vault import MailAccount, MailVault, normalizar

logger = logging.getLogger(__name__)

Seguridad = Literal["ssl", "starttls", "plain"]
#: Cómo se entra: con la contraseña (de aplicación), o con un token de OAuth (Outlook, `outlook.py`).
Autenticacion = Literal["password", "xoauth2"]
TIEMPO = 15.0


@dataclass(frozen=True, slots=True)
class Proveedor:
    """Un proveedor conocido: dónde están sus servidores y qué contraseña pide."""

    id: str
    label: str
    domains: tuple[str, ...]
    imap: tuple[str, int, Seguridad]
    smtp: tuple[str, int, Seguridad]
    #: Cómo se arma el usuario de IMAP: la dirección entera o la parte antes de la @.
    imap_user: Literal["email", "local"] = "email"
    #: Dónde se crea la contraseña de aplicación, en palabras (las direcciones cambian).
    hint: str = ""


PROVEEDORES: tuple[Proveedor, ...] = (
    Proveedor(
        "icloud",
        "iCloud",
        ("icloud.com", "me.com", "mac.com"),
        ("imap.mail.me.com", 993, "ssl"),
        ("smtp.mail.me.com", 587, "starttls"),
        imap_user="local",
        hint="Creá una contraseña específica de app en tu cuenta de Apple, en Inicio de sesión y seguridad.",
    ),
    Proveedor(
        "yahoo",
        "Yahoo",
        ("yahoo.com", "yahoo.com.ar", "yahoo.es", "yahoo.com.mx", "ymail.com", "rocketmail.com"),
        ("imap.mail.yahoo.com", 993, "ssl"),
        ("smtp.mail.yahoo.com", 465, "ssl"),
        hint="Generá una contraseña de aplicación en Seguridad de la cuenta de Yahoo.",
    ),
    Proveedor(
        "aol",
        "AOL",
        ("aol.com",),
        ("imap.aol.com", 993, "ssl"),
        ("smtp.aol.com", 465, "ssl"),
        hint="Generá una contraseña de aplicación en Seguridad de la cuenta de AOL.",
    ),
    Proveedor(
        "fastmail",
        "Fastmail",
        ("fastmail.com", "fastmail.fm"),
        ("imap.fastmail.com", 993, "ssl"),
        ("smtp.fastmail.com", 465, "ssl"),
        hint="Creá una contraseña de app en Ajustes → Privacidad y seguridad de Fastmail.",
    ),
    Proveedor(
        "zoho",
        "Zoho Mail",
        ("zoho.com", "zohomail.com"),
        ("imap.zoho.com", 993, "ssl"),
        ("smtp.zoho.com", 465, "ssl"),
        hint="Activá IMAP en los ajustes de Zoho Mail y generá una contraseña de aplicación.",
    ),
    Proveedor(
        "gmx",
        "GMX",
        ("gmx.com", "gmx.us"),
        ("imap.gmx.com", 993, "ssl"),
        ("mail.gmx.com", 587, "starttls"),
        hint="Activá el acceso por IMAP en los ajustes de GMX.",
    ),
)

#: Dominios que no entran por acá, con el motivo que se le dice a la persona.
NO_POR_IMAP: dict[str, str] = {
    **dict.fromkeys(
        ("gmail.com", "googlemail.com"),
        "Las cuentas de Gmail se conectan con el botón de Gmail, sin contraseña.",
    ),
    **dict.fromkeys(
        ("outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.es", "hotmail.es", "hotmail.com.ar"),
        "Outlook y Hotmail no aceptan contraseña por IMAP: se conectan con el botón de Outlook, entrando con tu cuenta de Microsoft.",
    ),
}

ENTRADA_RECHAZADA = (
    "El servidor de entrada rechazó el usuario o la contraseña. La mayoría de los proveedores pide una "
    "contraseña de aplicación, no la de siempre."
)
TOKEN_RECHAZADO = (
    "Microsoft no dejó entrar a la cuenta con el permiso guardado. Volvé a conectarla con el botón de Outlook."
)
SALIDA_RECHAZADA = (
    "El servidor de salida rechazó el usuario o la contraseña. La mayoría de los proveedores pide una "
    "contraseña de aplicación, no la de siempre."
)


class CuentaInvalida(ValueError):
    """Los datos de la cuenta no sirven o el servidor no los aceptó. El texto va a la pantalla tal cual."""


@dataclass(frozen=True, slots=True, repr=False)
class CuentaImap:
    """Todo lo que hace falta para entrar a una cuenta. `password` nunca sale en un repr.

    Con `auth="xoauth2"` (Outlook), `password` guarda el refresh token y se entra con un access token.
    """

    email: str
    password: str
    imap_host: str
    imap_port: int
    imap_security: Seguridad
    imap_user: str
    smtp_host: str
    smtp_port: int
    smtp_security: Seguridad
    smtp_user: str
    provider: str = "otro"
    auth: Autenticacion = "password"

    def __repr__(self) -> str:
        return f"CuentaImap(email={self.email!r}, imap={self.imap_host}:{self.imap_port}, smtp={self.smtp_host}:{self.smtp_port})"

    def publica(self) -> dict[str, Any]:
        """Lo que se puede mostrar: todo menos la contraseña."""
        datos = asdict(self)
        datos.pop("password")
        return datos


def proveedor_de(email: str) -> Proveedor | None:
    dominio = normalizar(email).rpartition("@")[2]
    return next((p for p in PROVEEDORES if dominio in p.domains), None)


def _es_loopback(host: str) -> bool:
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _host(valor: Any, nombre: str) -> str:
    if not isinstance(valor, str) or not valor.strip():
        raise CuentaInvalida(f"Falta el servidor de {nombre}.")
    host = valor.strip().lower().rstrip(".")
    if len(host) > 253 or any(c in host for c in " /:@?#\\") or not all(ord(c) < 128 for c in host):
        raise CuentaInvalida(f"El servidor de {nombre} no parece un nombre de servidor.")
    return host


def _puerto(valor: Any, nombre: str) -> int:
    if isinstance(valor, bool) or not isinstance(valor, int) or not 1 <= valor <= 65535:
        raise CuentaInvalida(f"El puerto de {nombre} tiene que ser un número entre 1 y 65535.")
    return valor


def _seguridad(valor: Any, host: str, nombre: str) -> Seguridad:
    if valor not in ("ssl", "starttls", "plain"):
        raise CuentaInvalida(f"La seguridad del servidor de {nombre} tiene que ser ssl o starttls.")
    if valor == "plain" and not _es_loopback(host):
        raise CuentaInvalida(f"El servidor de {nombre} tiene que usar cifrado (ssl o starttls).")
    return valor


def armar_cuenta(datos: dict[str, Any]) -> CuentaImap:
    """Valida lo que llegó y completa con el proveedor si el dominio se conoce.

    Lo que la persona escribe gana sobre lo del proveedor: así se puede corregir un servidor.
    """
    email = datos.get("email")
    if not isinstance(email, str) or "@" not in email or any(c.isspace() for c in email.strip()):
        raise CuentaInvalida("Esa dirección no parece un correo.")
    email = normalizar(email)
    local, _, dominio = email.rpartition("@")
    if not local or "." not in dominio:
        raise CuentaInvalida("Esa dirección no parece un correo.")
    if dominio in NO_POR_IMAP:
        raise CuentaInvalida(NO_POR_IMAP[dominio])
    password = datos.get("password")
    if not isinstance(password, str) or not password.strip():
        raise CuentaInvalida("Falta la contraseña de aplicación.")
    # IMAP y SMTP mandan la contraseña en ASCII: una con «ñ» rompía el login con un error sin explicar.
    if len(password) > 1024 or any(c in password for c in "\r\n\x00") or not password.isascii():
        raise CuentaInvalida("La contraseña tiene caracteres que no pueden ir.")
    proveedor = proveedor_de(email)
    imap_def = proveedor.imap if proveedor else (None, 993, "ssl")
    smtp_def = proveedor.smtp if proveedor else (None, 465, "ssl")
    imap_host = _host(datos.get("imap_host") or imap_def[0], "entrada")
    smtp_host = _host(datos.get("smtp_host") or smtp_def[0], "salida")
    usuario_def = local if proveedor and proveedor.imap_user == "local" else email
    usuario = datos.get("username")
    if usuario is not None and (
        not isinstance(usuario, str)
        or len(usuario) > 320
        or any(c in usuario for c in "\r\n\x00")
        or not usuario.isascii()
    ):
        raise CuentaInvalida("El usuario tiene caracteres que no pueden ir.")
    return CuentaImap(
        email=email,
        password=password,
        imap_host=imap_host,
        imap_port=_puerto(datos.get("imap_port") or imap_def[1], "entrada"),
        imap_security=_seguridad(datos.get("imap_security") or imap_def[2], imap_host, "entrada"),
        imap_user=(usuario or "").strip() or usuario_def,
        smtp_host=smtp_host,
        smtp_port=_puerto(datos.get("smtp_port") or smtp_def[1], "salida"),
        smtp_security=_seguridad(datos.get("smtp_security") or smtp_def[2], smtp_host, "salida"),
        smtp_user=(usuario or "").strip() or email,
        provider=proveedor.id if proveedor else "otro",
    )


def _contexto() -> ssl.SSLContext:
    return ssl.create_default_context()


#: Quién da el access token de una cuenta XOAUTH2. Lo pone el host al arrancar (`usar_tokens`).
_dar_token: Callable[[CuentaImap], str] | None = None


def usar_tokens(dar_token: Callable[[CuentaImap], str] | None) -> None:
    """Registra quién da el access token de las cuentas que entran con OAuth (Outlook)."""
    global _dar_token
    _dar_token = dar_token


def _token(cuenta: CuentaImap) -> str:
    if _dar_token is None:
        raise CuentaInvalida("Este Daimon no tiene el inicio de sesión de Outlook prendido.")
    return _dar_token(cuenta)


def _una_vez(cadena: str) -> Callable[[bytes], bytes]:
    """La respuesta a AUTHENTICATE: la cadena la primera vez; vacía si el servidor vuelve a preguntar (así
    contesta Microsoft un token rechazado, y XOAUTH2 pide responder vacío para que diga NO)."""
    enviada = False

    def responder(_: bytes) -> bytes:
        nonlocal enviada
        if enviada:
            return b""
        enviada = True
        return cadena.encode()

    return responder


def _xoauth2(usuario: str, token: str) -> str:
    """La cadena de SASL XOAUTH2 (sin codificar: imaplib y smtplib la pasan a base64)."""
    return f"user={usuario}\x01auth=Bearer {token}\x01\x01"


def abrir_imap(cuenta: CuentaImap) -> imaplib.IMAP4:
    """Entra al servidor de entrada. `CuentaInvalida` con un texto fijo si no se puede."""
    try:
        if cuenta.imap_security == "ssl":
            conexion: imaplib.IMAP4 = imaplib.IMAP4_SSL(
                cuenta.imap_host, cuenta.imap_port, ssl_context=_contexto(), timeout=TIEMPO
            )
        else:
            conexion = imaplib.IMAP4(cuenta.imap_host, cuenta.imap_port, timeout=TIEMPO)
            if cuenta.imap_security == "starttls":
                conexion.starttls(ssl_context=_contexto())
    except ssl.SSLError as exc:
        logger.warning("correo IMAP: TLS falló con el servidor de entrada (%s)", type(exc).__name__)
        raise CuentaInvalida(
            "El servidor de entrada no tiene un certificado válido o no habla TLS en ese puerto."
        ) from None
    except (OSError, imaplib.IMAP4.error) as exc:
        logger.warning("correo IMAP: no se pudo conectar con el servidor de entrada (%s)", type(exc).__name__)
        raise CuentaInvalida("No se pudo conectar con el servidor de entrada: revisá el nombre y el puerto.") from None
    try:
        if cuenta.auth == "xoauth2":
            token = _token(cuenta)
            conexion.authenticate("XOAUTH2", _una_vez(_xoauth2(cuenta.imap_user, token)))
        else:
            conexion.login(cuenta.imap_user, cuenta.password)
    except CuentaInvalida:
        _cerrar_imap(conexion)
        raise
    except imaplib.IMAP4.error:
        _cerrar_imap(conexion)
        raise CuentaInvalida(TOKEN_RECHAZADO if cuenta.auth == "xoauth2" else ENTRADA_RECHAZADA) from None
    except OSError as exc:
        logger.warning("correo IMAP: se cortó la conexión al entrar (%s)", type(exc).__name__)
        _cerrar_imap(conexion)
        raise CuentaInvalida("Se cortó la conexión con el servidor de entrada. Probá de nuevo.") from None
    return conexion


def _cerrar_imap(conexion: imaplib.IMAP4) -> None:
    with contextlib.suppress(OSError, imaplib.IMAP4.error):
        conexion.logout()


def abrir_smtp(cuenta: CuentaImap) -> smtplib.SMTP:
    """Entra al servidor de salida. `CuentaInvalida` con un texto fijo si no se puede."""
    try:
        if cuenta.smtp_security == "ssl":
            conexion: smtplib.SMTP = smtplib.SMTP_SSL(
                cuenta.smtp_host, cuenta.smtp_port, timeout=TIEMPO, context=_contexto()
            )
        else:
            conexion = smtplib.SMTP(cuenta.smtp_host, cuenta.smtp_port, timeout=TIEMPO)
            conexion.ehlo()
            if cuenta.smtp_security == "starttls":
                # `smtplib` no falla si el servidor contesta otra cosa que 220: sigue sin cifrar y
                # el login mandaría la contraseña en claro. Sin 220, no se entra.
                codigo, _ = conexion.starttls(context=_contexto())
                if codigo != 220:
                    _cerrar_smtp(conexion)
                    raise CuentaInvalida(
                        "El servidor de salida no aceptó cifrar la conexión: no se mandó la contraseña."
                    )
                conexion.ehlo()
    except ssl.SSLError as exc:
        logger.warning("correo SMTP: TLS falló con el servidor de salida (%s)", type(exc).__name__)
        raise CuentaInvalida(
            "El servidor de salida no tiene un certificado válido o no habla TLS en ese puerto."
        ) from None
    except (OSError, smtplib.SMTPException) as exc:
        logger.warning("correo SMTP: no se pudo conectar con el servidor de salida (%s)", type(exc).__name__)
        raise CuentaInvalida("No se pudo conectar con el servidor de salida: revisá el nombre y el puerto.") from None
    try:
        if cuenta.auth == "xoauth2":
            token = _token(cuenta)
            # Con un desafío (Microsoft rechazó el token) se contesta vacío, como pide XOAUTH2.
            conexion.auth(
                "XOAUTH2",
                lambda challenge=None: "" if challenge is not None else _xoauth2(cuenta.smtp_user, token),
                initial_response_ok=True,
            )
        else:
            conexion.login(cuenta.smtp_user, cuenta.password)
    except CuentaInvalida:
        _cerrar_smtp(conexion)
        raise
    except smtplib.SMTPAuthenticationError:
        _cerrar_smtp(conexion)
        raise CuentaInvalida(TOKEN_RECHAZADO if cuenta.auth == "xoauth2" else SALIDA_RECHAZADA) from None
    except (OSError, smtplib.SMTPException) as exc:
        logger.warning("correo SMTP: el servidor de salida no dejó entrar (%s)", type(exc).__name__)
        _cerrar_smtp(conexion)
        raise CuentaInvalida("El servidor de salida no dejó entrar. Revisá el puerto y la seguridad.") from None
    return conexion


def _cerrar_smtp(conexion: smtplib.SMTP) -> None:
    try:
        conexion.quit()
    except (OSError, smtplib.SMTPException):
        conexion.close()


def probar(cuenta: CuentaImap) -> None:
    """Entra a los dos servidores y sale, sin leer ni mandar nada. `CuentaInvalida` si alguno falla."""
    conexion = abrir_imap(cuenta)
    try:
        estado, _ = conexion.select('"INBOX"', readonly=True)
        if estado != "OK":
            raise CuentaInvalida("El servidor de entrada no deja abrir la bandeja de entrada.")
    except (OSError, imaplib.IMAP4.error):
        raise CuentaInvalida("El servidor de entrada no deja abrir la bandeja de entrada.") from None
    finally:
        _cerrar_imap(conexion)
    _cerrar_smtp(abrir_smtp(cuenta))


class BovedaImap:
    """Las cuentas IMAP cifradas. Es la bóveda del correo con otros archivos: los datos de conexión
    van juntos como el secreto de cada cuenta."""

    def __init__(self, config_path: Path | None = None) -> None:
        base = config_path or default_config_path()
        self._vault = MailVault(base.with_name("imap-accounts.json"), base.with_name("imap-accounts.key"))

    def locked(self) -> bool:
        return self._vault.locked()

    def accounts(self) -> list[MailAccount]:
        return self._vault.accounts()

    def emails(self) -> set[str]:
        return {cuenta.email for cuenta in self._vault.accounts()}

    def put(self, cuenta: CuentaImap) -> MailAccount:
        return self._vault.put_account(cuenta.email, json.dumps(asdict(cuenta)))

    def get(self, email: str) -> CuentaImap:
        """La cuenta guardada. KeyError si no está; `VaultLocked` si no se puede abrir."""
        datos = json.loads(self._vault.refresh_token(email))
        return CuentaImap(**datos)

    def delete(self, email: str) -> None:
        self._vault.delete_account(email)

    def set_status(self, email: str, status: str) -> None:
        self._vault.set_status(email, status)

    def reset(self) -> None:
        self._vault.reset()


__all__ = [
    "NO_POR_IMAP",
    "PROVEEDORES",
    "BovedaImap",
    "CuentaImap",
    "CuentaInvalida",
    "Proveedor",
    "abrir_imap",
    "abrir_smtp",
    "armar_cuenta",
    "probar",
    "proveedor_de",
    "usar_tokens",
]
