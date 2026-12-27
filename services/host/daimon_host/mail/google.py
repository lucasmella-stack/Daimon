"""El flujo con Google para Gmail: PKCE, el token de acceso y la desconexión.

La conexión arranca con `begin_connect` (la URL de autorización, con un desafío PKCE y
un `state` de un solo uso que vence a los 10 minutos) y termina con `finish_connect`,
que canjea el código, comprueba que Google dio los cuatro permisos, lee el correo de la
cuenta y la guarda en la bóveda. Si algo falla después de recibir tokens, se revoca el token
nuevo sólo si no puede cortar una cuenta que ya funciona (ver `finish_connect`).

El access token vive sólo en memoria y se renueva con el refresh token de la bóveda.
Un `invalid_grant` marca la cuenta como "reconnect"; un corte de red no. Los textos de los
errores son para la persona: no llevan códigos de Google ni el cuerpo de la respuesta (puede
repetir tokens). El código de estado y el campo `error` quedan en los atributos `estado` y
`codigo` de la excepción, para logs y tests.
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import re
import secrets
import threading
import time
from collections.abc import Callable
from typing import Any
from urllib.parse import urlencode

import httpx

from .vault import MailAccount, MailVault, VaultLocked, normalizar

REQUIRED_SCOPES: tuple[str, ...] = (
    "https://www.googleapis.com/auth/gmail.modify",
    "https://www.googleapis.com/auth/gmail.compose",
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/gmail.settings.basic",
)
AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile"

_VENCIMIENTO_CONEXION = 600.0
_MARGEN_TOKEN = 60.0
_TIMEOUT = httpx.Timeout(15.0)
_CODIGO_ERROR = re.compile(r"[a-z_]{1,64}")

_BOVEDA_CERRADA = (
    "La bóveda de correo está cerrada: la clave falta o no sirve para los datos guardados. "
    "Para empezar de cero hay que borrar las cuentas y el cliente guardados."
)
_SIN_CLIENTE = "Falta cargar el cliente de Google para conectar Gmail."
_ESTADO_INVALIDO = "La conexión con Google venció o ya se usó. Empezá de nuevo."
_SIN_GOOGLE = "No se pudo hablar con Google. Probá de nuevo en un rato."
_CODIGO_RECHAZADO = "Google no aceptó la autorización. Empezá de nuevo."
_SIN_REFRESCO = "Google no dio permiso para renovar la conexión. Empezá de nuevo y aceptá todos los permisos."
_FALTA_PERMISO = "Falta el permiso {permisos} en la conexión. Empezá de nuevo y aceptá todos los permisos."
_FALTAN_PERMISOS = "Faltan los permisos {permisos} en la conexión. Empezá de nuevo y aceptá todos los permisos."
_PERFIL_FALLO = "Google no devolvió los datos de la cuenta de Gmail. Probá de nuevo."
_NO_CONECTADA = "Esa cuenta de Gmail no está conectada."
_VENCIDA = "La conexión con Gmail venció. Hay que volver a conectar la cuenta."
_RENOVAR_SIN_RED = "No se pudo renovar el acceso a Gmail: Google no respondió. Probá de nuevo en un rato."
_RENOVAR_FALLO = "Google no pudo renovar el acceso a Gmail. Probá de nuevo más tarde."
_CLIENTE_RECHAZADO = "Google rechazó la configuración de la app: revisá el id y el secreto del cliente cargados."
_CODIGOS_CLIENTE = frozenset({"invalid_client", "unauthorized_client"})
_GUARDAR_FALLO = "No se pudo guardar la cuenta de Gmail en esta compu. Probá de nuevo."
_BOVEDA_RECONECTAR = (
    "La bóveda de correo está cerrada: hay que borrar las cuentas y el cliente guardados y conectar de nuevo."
)


class _ErrorCorreo(Exception):
    """Base de los errores del correo. El texto es para la persona; `estado` y `codigo` son para logs y tests."""

    def __init__(self, mensaje: str, *, estado: int | None = None, codigo: str | None = None) -> None:
        super().__init__(mensaje)
        self.estado = estado
        self.codigo = codigo


class ConnectFailed(_ErrorCorreo):
    """La conexión con Google no se pudo terminar. Su texto se le muestra a la persona."""


class NeedsReconnect(_ErrorCorreo):
    """La cuenta no sirve hasta que la persona la vuelva a conectar."""


class MailUnavailable(_ErrorCorreo):
    """Google no respondió o falló algo que no es culpa de la cuenta: se puede reintentar.

    La excepción es de la cuenta, no del cliente, salvo que `codigo` sea invalid_client o
    unauthorized_client: entonces hay que revisar el id y el secreto del cliente.
    """


class GoogleMail:
    """Conecta, renueva y desconecta cuentas de Gmail con la bóveda y Google."""

    def __init__(
        self,
        vault: MailVault,
        *,
        redirect_uri: str,
        transport: httpx.BaseTransport | None = None,
        now: Callable[[], float] = time.time,
    ) -> None:
        self._vault = vault
        self._redirect_uri = redirect_uri
        self._http = httpx.Client(transport=transport, timeout=_TIMEOUT)
        self._now = now
        self._pendientes: dict[str, tuple[str, float]] = {}
        self._pendientes_lock = threading.Lock()
        self._tokens: dict[str, tuple[str, float]] = {}
        self._tokens_lock = threading.Lock()

    def begin_connect(self) -> str:
        """Devuelve la URL de autorización de Google y deja el `state` pendiente."""
        client_id, _ = self._cliente_para_conectar()
        verificador = secrets.token_urlsafe(64)
        estado = secrets.token_urlsafe(32)
        desafio = _s256(verificador)
        ahora = self._now()
        with self._pendientes_lock:
            self._podar(ahora)
            self._pendientes[estado] = (verificador, ahora)
        query = urlencode(
            {
                "client_id": client_id,
                "redirect_uri": self._redirect_uri,
                "response_type": "code",
                "scope": " ".join(REQUIRED_SCOPES),
                "state": estado,
                "code_challenge": desafio,
                "code_challenge_method": "S256",
                "access_type": "offline",
                "prompt": "consent",
            }
        )
        return f"{AUTH_URL}?{query}"

    def finish_connect(self, state: str, code: str) -> MailAccount:
        """Canjea el código, comprueba los permisos y guarda la cuenta. El `state` es de un solo uso.

        Política de revocación (la única de la conexión, ver `_revocar_si_corresponde`): si algo falla
        después de recibir tokens, se revoca el token nuevo sólo si no puede cortar una cuenta que ya
        funciona. Eso pasa con una cuenta nueva (su correo se conoce y no está guardado) o cuando la
        bóveda no tiene cuentas. Reconectar una cuenta guardada, o un correo desconocido con cuentas
        guardadas, no revoca.
        """
        verificador = self._tomar_pendiente(state)
        client_id, client_secret = self._cliente_para_conectar()
        try:
            respuesta = self._http.post(
                TOKEN_URL,
                data={
                    "code": code,
                    "client_id": client_id,
                    "client_secret": client_secret,
                    "redirect_uri": self._redirect_uri,
                    "grant_type": "authorization_code",
                    "code_verifier": verificador,
                },
            )
        except httpx.HTTPError:
            raise ConnectFailed(_SIN_GOOGLE) from None
        datos = _datos(respuesta)
        acceso = datos.get("access_token")
        refresco = datos.get("refresh_token")
        if respuesta.status_code != 200 or not _es_texto(acceso):
            codigo = _codigo(respuesta)
            if _es_texto(refresco):
                # En esta rama no se lee el perfil: el correo se desconoce.
                self._revocar_si_corresponde(refresco, None)
            mensaje = _CLIENTE_RECHAZADO if codigo in _CODIGOS_CLIENTE else _CODIGO_RECHAZADO
            raise ConnectFailed(mensaje, estado=respuesta.status_code, codigo=codigo)

        # Lo que se revoca si la conexión no termina: el refresco nuevo o, si Google no dio refresco, el access.
        nuevo = refresco if _es_texto(refresco) else acceso
        # El perfil se lee antes de decidir, también con un permiso faltante: así se sabe de qué cuenta es.
        correo: str | None = None
        error_perfil: ConnectFailed | None = None
        try:
            correo = self._perfil(acceso)
        except ConnectFailed as exc:
            error_perfil = exc
        faltan = _permisos_faltantes(datos.get("scope"))
        fallo: ConnectFailed | None
        if not _es_texto(refresco):
            fallo = ConnectFailed(_SIN_REFRESCO)
        elif faltan:
            plantilla = _FALTAN_PERMISOS if len(faltan) > 1 else _FALTA_PERMISO
            fallo = ConnectFailed(plantilla.format(permisos=", ".join(faltan)))
        else:
            fallo = error_perfil
        if fallo is not None:
            self._revocar_si_corresponde(nuevo, correo)
            raise fallo
        if correo is None:
            # Sin error de perfil el correo ya está leído: esto sólo cubre a los tipos.
            raise ConnectFailed(_PERFIL_FALLO)

        try:
            # Si la cuenta ya estaba guardada, su refresh anterior no se revoca (ver la política en `finish_connect`).
            cuenta = self._vault.put_account(correo, refresco)
        except VaultLocked:
            self._revocar_si_corresponde(nuevo, correo)
            raise ConnectFailed(_BOVEDA_CERRADA) from None
        except OSError:
            self._revocar_si_corresponde(nuevo, correo)
            raise ConnectFailed(_GUARDAR_FALLO) from None

        with self._tokens_lock:
            self._tokens[cuenta.email] = (acceso, self._now() + _segundos(datos) - _MARGEN_TOKEN)
        return cuenta

    def access_token(self, email: str) -> str:
        """Devuelve un access token vigente, renovándolo si hace falta."""
        correo = normalizar(email)
        with self._tokens_lock:
            cacheado = self._tokens.get(correo)
            if cacheado is not None and self._now() < cacheado[1]:
                return cacheado[0]
            self._tokens.pop(correo, None)
        # La renovación es un pedido a Google: se hace fuera del candado, para no frenar a las demás cuentas.
        # Dos hilos pueden renovar a la vez; gana el último que guarda, y los dos tokens sirven.
        acceso, vence = self._renovar(correo)
        with self._tokens_lock:
            self._tokens[correo] = (acceso, self._now() + vence - _MARGEN_TOKEN)
        return acceso

    def forget_token(self, email: str) -> None:
        """Olvida el access token cacheado de la cuenta: el próximo `access_token` renueva con el refresh token."""
        with self._tokens_lock:
            self._tokens.pop(normalizar(email), None)

    def disconnect(self, email: str) -> bool:
        """Revoca el permiso en Google y borra la cuenta. True sólo si Google confirmó la revocación.

        Lanza VaultLocked si el archivo de cuentas está dañado: ni la cuenta ni su token se pueden
        leer ni borrar, y sólo `MailVault.reset()` lo arregla. Quien llame debe traducirlo a un
        mensaje para la persona.
        """
        correo = normalizar(email)
        with self._tokens_lock:
            self._tokens.pop(correo, None)
        revocado = False
        try:
            refresco = self._vault.refresh_token(correo)
        except (KeyError, VaultLocked):
            refresco = None
        if refresco is not None:
            revocado = self._revocar(refresco)
        self._vault.delete_account(correo)
        return revocado

    def forget_all(self) -> None:
        """Olvida los access tokens cacheados y las conexiones a medio hacer. No toca la bóveda."""
        with self._tokens_lock:
            self._tokens.clear()
        with self._pendientes_lock:
            self._pendientes.clear()

    def _cliente_para_conectar(self) -> tuple[str, str]:
        try:
            cliente = self._vault.client()
        except VaultLocked:
            raise ConnectFailed(_BOVEDA_CERRADA) from None
        if cliente is None:
            raise ConnectFailed(_SIN_CLIENTE)
        return cliente

    def _tomar_pendiente(self, state: str) -> str:
        """Saca el `state` de la lista de pendientes: sólo sirve una vez y dentro de 10 minutos."""
        with self._pendientes_lock:
            pendiente = self._pendientes.pop(state, None)
        if pendiente is None:
            raise ConnectFailed(_ESTADO_INVALIDO)
        verificador, creado = pendiente
        if self._now() - creado >= _VENCIMIENTO_CONEXION:
            raise ConnectFailed(_ESTADO_INVALIDO)
        return verificador

    def _podar(self, ahora: float) -> None:
        vencidos = [e for e, (_, creado) in self._pendientes.items() if ahora - creado >= _VENCIMIENTO_CONEXION]
        for estado in vencidos:
            del self._pendientes[estado]

    def _perfil(self, acceso: str) -> str:
        try:
            respuesta = self._http.get(PROFILE_URL, headers={"Authorization": f"Bearer {acceso}"})
        except httpx.HTTPError:
            raise ConnectFailed(_SIN_GOOGLE) from None
        correo = _datos(respuesta).get("emailAddress")
        if respuesta.status_code != 200 or not _es_texto(correo) or "@" not in correo:
            raise ConnectFailed(_PERFIL_FALLO, estado=respuesta.status_code, codigo=_codigo(respuesta))
        return correo

    def _renovar(self, correo: str) -> tuple[str, float]:
        """Canjea el refresh token por un access token. Devuelve el token y sus segundos de vida."""
        try:
            refresco = self._vault.refresh_token(correo)
            cliente = self._vault.client()
        except KeyError:
            raise NeedsReconnect(_NO_CONECTADA) from None
        except VaultLocked:
            raise NeedsReconnect(_BOVEDA_RECONECTAR) from None
        if cliente is None:
            raise MailUnavailable(_SIN_CLIENTE)
        client_id, client_secret = cliente
        try:
            respuesta = self._http.post(
                TOKEN_URL,
                data={
                    "client_id": client_id,
                    "client_secret": client_secret,
                    "refresh_token": refresco,
                    "grant_type": "refresh_token",
                },
            )
        except httpx.HTTPError:
            raise MailUnavailable(_RENOVAR_SIN_RED) from None
        datos = _datos(respuesta)
        estado = respuesta.status_code
        codigo = _codigo(respuesta)
        if estado != 200:
            if codigo == "invalid_grant":
                with contextlib.suppress(KeyError, VaultLocked, OSError):
                    self._vault.set_status(correo, "reconnect")
                raise NeedsReconnect(_VENCIDA, estado=estado, codigo=codigo)
            if codigo in _CODIGOS_CLIENTE:
                raise MailUnavailable(_CLIENTE_RECHAZADO, estado=estado, codigo=codigo)
            raise MailUnavailable(_RENOVAR_FALLO, estado=estado, codigo=codigo)
        acceso = datos.get("access_token")
        if not _es_texto(acceso):
            raise MailUnavailable(_RENOVAR_FALLO, estado=estado, codigo=codigo)
        return acceso, _segundos(datos)

    def _revocar(self, token: str) -> bool:
        """Pide a Google que revoque el token. Nunca lanza: el resultado sólo sirve para `disconnect`."""
        try:
            respuesta = self._http.post(REVOKE_URL, data={"token": token})
        except httpx.HTTPError:
            return False
        return respuesta.status_code == 200

    def _revocar_si_corresponde(self, token: str, correo: str | None) -> None:
        """Revoca el token nuevo de una conexión que no terminó, sólo si no puede cortar una cuenta que funciona.

        Se revoca si la bóveda no tiene cuentas, o si el correo se conoce y no está guardado (cuenta nueva).
        No se revoca si el correo es desconocido y hay cuentas guardadas, ni si la cuenta ya estaba
        guardada (reconectar): Google corta la concesión entera de esa persona y ese cliente, y eso
        mataría una cuenta que ya funciona. Si la bóveda no se puede leer, tampoco: no se sabe qué hay.
        """
        try:
            guardadas = {cuenta.email for cuenta in self._vault.accounts()}
        except (VaultLocked, OSError):
            return
        if not guardadas or (correo is not None and normalizar(correo) not in guardadas):
            self._revocar(token)


def _s256(verificador: str) -> str:
    digest = hashlib.sha256(verificador.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _datos(respuesta: httpx.Response) -> dict[str, Any]:
    """El cuerpo como dict, o vacío si no es JSON de objeto. Nunca se reenvía tal cual."""
    try:
        datos = respuesta.json()
    except ValueError:
        return {}
    return datos if isinstance(datos, dict) else {}


def _codigo(respuesta: httpx.Response) -> str | None:
    """El campo `error` de Google si es un identificador simple; nada más del cuerpo."""
    codigo = _datos(respuesta).get("error")
    if isinstance(codigo, str) and _CODIGO_ERROR.fullmatch(codigo):
        return codigo
    return None


def _permisos_faltantes(scope: object) -> list[str]:
    concedidos = set(scope.split()) if isinstance(scope, str) else set()
    return [permiso.rsplit("/", 1)[-1] for permiso in REQUIRED_SCOPES if permiso not in concedidos]


def _segundos(datos: dict[str, Any]) -> float:
    try:
        return float(datos.get("expires_in", 0))
    except (TypeError, ValueError):
        return 0.0


def _es_texto(valor: object) -> bool:
    return isinstance(valor, str) and bool(valor)
