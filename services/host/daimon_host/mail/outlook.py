"""Outlook y Hotmail: el inicio de sesión con Microsoft y el token para entrar por IMAP y SMTP.

Microsoft ya no deja entrar con contraseña por IMAP: pide OAuth (XOAUTH2). Daimon tiene su propia app
registrada en Azure (cliente público, sin secreto, como Thunderbird): una sola sirve para todos los que
la instalan, y cada persona entra con su cuenta.

El flujo es el de una app de escritorio: código con PKCE y vuelta a `http://127.0.0.1:<puerto>/v1/mail/
outlook/callback` (Microsoft ignora el puerto en loopback, no el camino). La cuenta se guarda en la
bóveda IMAP como las demás, con el refresh token en lugar de la contraseña y `auth="xoauth2"`; el
access token vive sólo en memoria. Si Microsoft rota el refresh token, se guarda el nuevo.

Los textos de error son para la persona: nunca llevan lo que contestó Microsoft (puede repetir tokens).
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import logging
import os
import secrets
import threading
import time
from collections.abc import Callable
from dataclasses import replace
from typing import Any
from urllib.parse import urlencode

import httpx

from .imap_cuentas import BovedaImap, CuentaImap, CuentaInvalida, probar
from .vault import VaultLocked, normalizar

logger = logging.getLogger(__name__)

#: La app «Daimon» registrada en Azure (9/12/2026). No es secreta: va dentro de la app.
CLIENT_ID = "1ab6eca8-bcd2-4d92-b928-f7151ba5124c"
AUTH_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"
TOKEN_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/token"
SCOPES: tuple[str, ...] = (
    "https://outlook.office.com/IMAP.AccessAsUser.All",
    "https://outlook.office.com/SMTP.Send",
    "offline_access",
    "openid",
    "email",
)
#: Los dos que hacen falta para leer y mandar: sin alguno, la cuenta no sirve.
_PERMISOS = ("IMAP.AccessAsUser.All", "SMTP.Send")

IMAP_HOST = ("outlook.office365.com", 993, "ssl")
SMTP_HOST = ("smtp-mail.outlook.com", 587, "starttls")

_VENCIMIENTO_CONEXION = 600.0
_MARGEN_TOKEN = 60.0
_TIMEOUT = httpx.Timeout(15.0)

_ESTADO_INVALIDO = "La conexión con Microsoft venció o ya se usó. Empezá de nuevo."
_SIN_MICROSOFT = "No se pudo hablar con Microsoft. Probá de nuevo en un rato."
_CODIGO_RECHAZADO = "Microsoft no aceptó la autorización. Empezá de nuevo."
_SIN_REFRESCO = "Microsoft no dio permiso para mantener la conexión. Empezá de nuevo y aceptá todos los permisos."
_FALTAN_PERMISOS = "Microsoft no dio permiso para leer y mandar correo. Empezá de nuevo y aceptá todos los permisos."
_SIN_CORREO = "Microsoft no dijo cuál es la dirección de la cuenta. Probá de nuevo."
_CERRADA = "Las cuentas guardadas no se pueden leer desde esta compu: hay que empezar de nuevo."
_VENCIDA = "La conexión con Outlook venció. Hay que volver a conectar la cuenta."


class ConexionFallida(Exception):
    """No se pudo conectar la cuenta. El texto va a la pantalla tal cual."""


class OutlookMail:
    """Conectar una cuenta de Outlook y darle a IMAP/SMTP un access token vigente."""

    def __init__(
        self,
        boveda: BovedaImap,
        *,
        redirect_uri: str,
        client_id: str | None = None,
        transport: httpx.BaseTransport | None = None,
        now: Callable[[], float] = time.monotonic,
        probar_cuenta: Callable[[CuentaImap], None] = probar,
    ) -> None:
        self._boveda = boveda
        self._redirect_uri = redirect_uri
        self._client_id = client_id or os.environ.get("DAIMON_OUTLOOK_CLIENT_ID", "").strip() or CLIENT_ID
        self._http = httpx.Client(transport=transport, timeout=_TIMEOUT)
        self._now = now
        self._probar = probar_cuenta
        self._lock = threading.Lock()
        self._pendientes: dict[str, tuple[str, float]] = {}
        self._tokens: dict[str, tuple[str, float]] = {}

    def begin_connect(self) -> str:
        """La URL para entrar con Microsoft, con un desafío PKCE y un `state` de un solo uso."""
        verificador = secrets.token_urlsafe(64)
        estado = secrets.token_urlsafe(32)
        ahora = self._now()
        with self._lock:
            self._podar(ahora)
            self._pendientes[estado] = (verificador, ahora + _VENCIMIENTO_CONEXION)
        return f"{AUTH_URL}?" + urlencode(
            {
                "client_id": self._client_id,
                "response_type": "code",
                "response_mode": "query",
                "redirect_uri": self._redirect_uri,
                "scope": " ".join(SCOPES),
                "state": estado,
                "code_challenge": _s256(verificador),
                "code_challenge_method": "S256",
                "prompt": "select_account",
            }
        )

    def finish_connect(self, state: str, code: str) -> CuentaImap:
        """Canjea el código, entra a los dos servidores y recién ahí guarda la cuenta."""
        with self._lock:
            self._podar(self._now())
            pendiente = self._pendientes.pop(state, None)
        if pendiente is None:
            raise ConexionFallida(_ESTADO_INVALIDO)
        verificador, _ = pendiente
        datos = self._token(
            {
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": self._redirect_uri,
                "code_verifier": verificador,
            },
            rechazo=_CODIGO_RECHAZADO,
        )
        refresco = datos.get("refresh_token")
        acceso = datos.get("access_token")
        if not isinstance(refresco, str) or not refresco or not isinstance(acceso, str) or not acceso:
            raise ConexionFallida(_SIN_REFRESCO)
        if not _tiene_permisos(datos.get("scope")):
            raise ConexionFallida(_FALTAN_PERMISOS)
        correo = _correo_del_id_token(datos.get("id_token"))
        if correo is None:
            raise ConexionFallida(_SIN_CORREO)
        cuenta = cuenta_outlook(correo, refresco)
        with self._lock:
            self._tokens[correo] = (acceso, self._now() + _segundos(datos))
        try:
            self._probar(cuenta)
        except CuentaInvalida as exc:
            self.forget_token(correo)
            raise ConexionFallida(str(exc)) from None
        try:
            self._boveda.put(cuenta)
        except VaultLocked:
            raise ConexionFallida(_CERRADA) from None
        return cuenta

    def access_token(self, cuenta: CuentaImap) -> str:
        """Un access token vigente para la cuenta; lo renueva si venció. `CuentaInvalida` si no se puede."""
        correo = normalizar(cuenta.email)
        with self._lock:
            guardado = self._tokens.get(correo)
            if guardado and guardado[1] - _MARGEN_TOKEN > self._now():
                return guardado[0]
        try:
            datos = self._token(
                {"grant_type": "refresh_token", "refresh_token": cuenta.password},
                rechazo=_VENCIDA,
            )
        except ConexionFallida as exc:
            if str(exc) == _VENCIDA:
                # Microsoft rechazó el refresh token: la pantalla pide volver a conectar.
                try:
                    self._boveda.set_status(correo, "reconnect")
                except (KeyError, VaultLocked, OSError) as error:
                    logger.warning("correo Outlook: no se pudo marcar la cuenta vencida (%s)", type(error).__name__)
            raise CuentaInvalida(str(exc)) from None
        acceso = datos.get("access_token")
        if not isinstance(acceso, str) or not acceso:
            raise CuentaInvalida(_VENCIDA)
        nuevo = datos.get("refresh_token")
        if isinstance(nuevo, str) and nuevo and nuevo != cuenta.password:
            # Microsoft rota el refresh token: el viejo deja de servir en algún momento.
            try:
                self._boveda.put(replace(cuenta, password=nuevo))
            except (VaultLocked, OSError) as exc:
                # El token de ahora sirve igual; el próximo canje lo vuelve a intentar.
                logger.warning("correo Outlook: no se pudo guardar el refresh token nuevo (%s)", type(exc).__name__)
        with self._lock:
            self._tokens[correo] = (acceso, self._now() + _segundos(datos))
        return acceso

    def forget_token(self, email: str) -> None:
        with self._lock:
            self._tokens.pop(normalizar(email), None)

    def _token(self, campos: dict[str, str], *, rechazo: str) -> dict[str, Any]:
        cuerpo = {"client_id": self._client_id, "scope": " ".join(SCOPES), **campos}
        try:
            respuesta = self._http.post(TOKEN_URL, data=cuerpo)
        except httpx.HTTPError:
            raise ConexionFallida(_SIN_MICROSOFT) from None
        try:
            datos = respuesta.json()
        except ValueError:
            datos = None
        if not isinstance(datos, dict):
            raise ConexionFallida(_SIN_MICROSOFT)
        if respuesta.status_code >= 500:
            raise ConexionFallida(_SIN_MICROSOFT)
        if respuesta.status_code != 200:
            raise ConexionFallida(rechazo)
        return datos

    def _podar(self, ahora: float) -> None:
        for estado in [e for e, (_, vence) in self._pendientes.items() if vence <= ahora]:
            del self._pendientes[estado]


def cuenta_outlook(email: str, refresh_token: str) -> CuentaImap:
    """La cuenta de Outlook como la guarda la bóveda IMAP: servidores de Microsoft y XOAUTH2."""
    correo = normalizar(email)
    return CuentaImap(
        email=correo,
        password=refresh_token,
        imap_host=IMAP_HOST[0],
        imap_port=IMAP_HOST[1],
        imap_security="ssl",
        imap_user=correo,
        smtp_host=SMTP_HOST[0],
        smtp_port=SMTP_HOST[1],
        smtp_security="starttls",
        smtp_user=correo,
        provider="outlook",
        auth="xoauth2",
    )


def _s256(verificador: str) -> str:
    digest = hashlib.sha256(verificador.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _tiene_permisos(scope: object) -> bool:
    texto = scope.lower() if isinstance(scope, str) else ""
    return all(permiso.lower() in texto for permiso in _PERMISOS)


def _correo_del_id_token(id_token: object) -> str | None:
    """La dirección de la cuenta, del id_token que Microsoft devolvió por TLS en el canje (sin verificar la
    firma: no se usa para autorizar nada, sólo para saber qué cuenta es)."""
    if not isinstance(id_token, str) or id_token.count(".") != 2:
        return None
    carga = id_token.split(".")[1]
    try:
        reclamos = json.loads(base64.urlsafe_b64decode(carga + "=" * (-len(carga) % 4)))
    except (ValueError, binascii.Error):
        return None
    if not isinstance(reclamos, dict):
        return None
    for clave in ("email", "preferred_username"):
        valor = reclamos.get(clave)
        if isinstance(valor, str) and "@" in valor:
            return normalizar(valor)
    return None


def _segundos(datos: dict[str, Any]) -> float:
    valor = datos.get("expires_in")
    try:
        return max(float(valor), 0.0)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return 0.0


__all__ = ["CLIENT_ID", "ConexionFallida", "OutlookMail", "cuenta_outlook"]
