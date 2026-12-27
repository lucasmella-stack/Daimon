"""Las rutas del correo: estado, cliente de Google, conectar, desconectar y reiniciar.

El callback de Google vuelve al navegador de la misma máquina (server.py arma la URL con
DAIMON_HOST_PORT) y es una página para la persona, no JSON: se puede cerrar. Ninguna
respuesta lleva el secreto del cliente ni un token. Los textos de error vienen de los
módulos de correo, en castellano, y acá se escapan antes de volver a HTML.
"""

from __future__ import annotations

import html
import logging
import webbrowser
from collections.abc import Callable
from typing import Any
from urllib.parse import parse_qsl, urlencode

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .google import ConnectFailed, GoogleMail
from .vault import MailAccount, MailVault, VaultLocked, normalizar

logger = logging.getLogger(__name__)

_CALLBACK_OK = "Listo, ya podés volver a Daimon."
_CALLBACK_CANCELADO = (
    "Google no dio permiso para conectar la cuenta. Podés cerrar esta ventana y volver a intentarlo desde Daimon."
)
_CALLBACK_INCOMPLETO = "Falta la respuesta de Google. Empezá la conexión de nuevo desde Daimon."
_SIN_CUENTA = "Esa cuenta de Gmail no está conectada."
_NO_SE_PUDO_QUITAR = "No se pudo quitar la cuenta de Gmail de esta compu. Probá de nuevo."
_CLIENTE_MAL_ARMADO = "Falta el id o el secreto del cliente de Google, o llegaron vacíos."
_ID_INCOMPLETO = (
    "El id del cliente tiene que ser el valor entero, el que termina en .apps.googleusercontent.com. "
    "Copialo completo de la consola de Google."
)
# Sufijo que Google le pone a todo id de cliente de OAuth.
_SUFIJO_CLIENTE = ".apps.googleusercontent.com"
_NO_SE_PUDO_GUARDAR_CLIENTE = "No se pudo guardar el cliente de Google en esta compu. Probá de nuevo."
_NO_SE_PUDO_REINICIAR = (
    "No se pudo borrar la configuración de correo. Revisá los permisos de la carpeta de Daimon y probá de nuevo."
)

_PAGINA = """<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Daimon · Gmail</title>
<style>
body {{ margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f6f1e7; color: #2b2a26; font-family: system-ui, sans-serif; }}
main {{ max-width: 28rem; padding: 2rem; text-align: center; line-height: 1.5; }}
</style>
</head>
<body><main><p>{mensaje}</p></main></body>
</html>
"""
_CABECERAS_PAGINA = {"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"}


#: Las vueltas de OAuth: la de Google y la de Microsoft (Outlook). Las dos traen `code` y `state`.
_RUTAS_CALLBACK = frozenset({"/v1/mail/oauth/callback", "/v1/mail/outlook/callback"})
_CAMPOS_SECRETOS = frozenset({"code", "state"})


class _QuitarSecretosDelAcceso(logging.Filter):
    """Saca `code` y `state` de la query del callback en el log de acceso de uvicorn.

    uvicorn escribe la ruta completa, con la query. El código (de Google o de Microsoft) y el `state`
    son de un solo uso, pero no tienen que quedar en un log. Sólo se tocan esas rutas; el resto sale igual.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        # Formato de uvicorn: (cliente, método, ruta con query, versión HTTP, estado).
        args = record.args
        if not isinstance(args, tuple) or len(args) < 3 or not isinstance(args[2], str):
            return True
        ruta, separador, query = args[2].partition("?")
        if ruta not in _RUTAS_CALLBACK or not separador:
            return True
        campos = [(k, v) for k, v in parse_qsl(query, keep_blank_values=True) if k not in _CAMPOS_SECRETOS]
        nueva = ruta + ("?" + urlencode(campos) if campos else "")
        record.args = args[:2] + (nueva,) + args[3:]
        return True


def _instalar_filtro_de_acceso() -> None:
    """Pone el filtro una sola vez en el logger de acceso de uvicorn."""
    registro = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, _QuitarSecretosDelAcceso) for f in registro.filters):
        registro.addFilter(_QuitarSecretosDelAcceso())


class MailClient(BaseModel):
    """El cliente de OAuth que la persona copia de la consola de Google."""

    model_config = ConfigDict(str_strip_whitespace=True)

    client_id: str = Field(min_length=1, max_length=512)
    client_secret: str = Field(min_length=1, max_length=512)


def build_mail_router(
    vault: MailVault,
    mail: GoogleMail,
    *,
    open_browser: Callable[[str], bool] = webbrowser.open,
    on_account_removed: Callable[[str], None] | None = None,
    imap: Any = None,
) -> APIRouter:
    """Arma las rutas `/v1/mail…`.

    Args:
        vault: La bóveda de las cuentas y el cliente.
        mail: El flujo con Google (conectar, renovar, desconectar).
        open_browser: Abre la URL de autorización. Sólo recibe la que arma `mail`; inyectable para tests.
        on_account_removed: Se llama con el correo de cada cuenta que se quita (o todas, al reiniciar).
            Así los bots retiran sus pendientes sin que este paquete conozca a `bots/`.
        imap: Las cuentas IMAP (`BovedaImap`). Si llega, el estado las suma a `accounts` con
            `kind: "imap"` (así los selectores de cuenta de los bots las ofrecen) y desconectar
            también las quita.
    """
    router = APIRouter()
    _instalar_filtro_de_acceso()

    @router.get("/v1/mail/status")
    def status() -> dict[str, Any]:
        locked = vault.locked()
        try:
            cliente = vault.client_id()
            cuentas = vault.accounts()
        except VaultLocked:
            # Un archivo dañado no se puede leer: se informa, no se tira un 500.
            cliente, cuentas = None, []
        lista = [_cuenta(cuenta) for cuenta in cuentas]
        return {
            "client_id": cliente,
            "locked": locked,
            "accounts": lista + _cuentas_imap(imap, {c["email"] for c in lista}),
        }

    @router.put("/v1/mail/client")
    async def guardar_cliente(request: Request) -> dict[str, str]:
        # El cuerpo se valida acá y no como parámetro: el 422 de FastAPI repite lo que mandó,
        # y el secreto no puede volver en una respuesta de error.
        try:
            cuerpo = MailClient.model_validate(await request.json())
        except (ValueError, ValidationError):
            raise HTTPException(status_code=422, detail=_CLIENTE_MAL_ARMADO) from None
        # Un id cortado (sólo los dígitos de arriba) pasaba acá y Google lo rechazaba después.
        if not _id_completo(cuerpo.client_id):
            raise HTTPException(status_code=422, detail=_ID_INCOMPLETO)
        try:
            await run_in_threadpool(vault.set_client, cuerpo.client_id, cuerpo.client_secret)
        except VaultLocked as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None
        except OSError:
            logger.warning("no se pudo guardar el cliente de correo en el archivo de cuentas")
            raise HTTPException(status_code=500, detail=_NO_SE_PUDO_GUARDAR_CLIENTE) from None
        return {"client_id": cuerpo.client_id}

    @router.post("/v1/mail/connect")
    async def conectar() -> dict[str, Any]:
        try:
            auth_url = await run_in_threadpool(mail.begin_connect)
        except ConnectFailed as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None
        abierto = await run_in_threadpool(_abrir_sin_caer, open_browser, auth_url)
        return {"auth_url": auth_url, "opened": abierto}

    @router.get("/v1/mail/oauth/callback", response_class=HTMLResponse)
    def callback(state: str | None = None, code: str | None = None, error: str | None = None) -> HTMLResponse:
        if error:
            return _pagina(_CALLBACK_CANCELADO, 400)
        if not state or not code:
            return _pagina(_CALLBACK_INCOMPLETO, 400)
        try:
            mail.finish_connect(state, code)
        except ConnectFailed as exc:
            return _pagina(str(exc), 400)
        return _pagina(_CALLBACK_OK, 200)

    @router.delete("/v1/mail/accounts/{email}")
    def desconectar(email: str) -> dict[str, bool]:
        try:
            if normalizar(email) not in {cuenta.email for cuenta in vault.accounts()}:
                # Una cuenta IMAP se quita de su bóveda; no hay permiso que revocar en ningún lado.
                if imap is not None and _quitar_imap(imap, normalizar(email)):
                    _avisar_cuenta_quitada(on_account_removed, normalizar(email))
                    return {"revoked": True}
                raise HTTPException(status_code=404, detail=_SIN_CUENTA)
            revocada = mail.disconnect(email)
        except VaultLocked as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None
        except OSError:
            logger.warning("no se pudo quitar una cuenta de correo del archivo de cuentas")
            raise HTTPException(status_code=500, detail=_NO_SE_PUDO_QUITAR) from None
        _avisar_cuenta_quitada(on_account_removed, normalizar(email))
        return {"revoked": revocada}

    @router.post("/v1/mail/reset")
    def reiniciar() -> dict[str, bool]:
        try:
            cuentas = [cuenta.email for cuenta in vault.accounts()]
        except VaultLocked:
            cuentas = []
        # Primero se olvidan los tokens cacheados: aunque el borrado falle, ninguno sigue en uso.
        mail.forget_all()
        try:
            vault.reset()
        except OSError:
            raise HTTPException(status_code=500, detail=_NO_SE_PUDO_REINICIAR) from None
        for cuenta in cuentas:
            _avisar_cuenta_quitada(on_account_removed, cuenta)
        return {"ok": True}

    return router


def _avisar_cuenta_quitada(callback: Callable[[str], None] | None, email: str) -> None:
    """Avisa que una cuenta ya no está. Si el aviso falla, la cuenta igual quedó quitada: sólo se registra."""
    if callback is None:
        return
    try:
        callback(email)
    except Exception as exc:  # noqa: BLE001 - quitar la cuenta no puede fallar por lo que cuelga de ella
        logger.warning("no se pudo retirar lo pendiente de una cuenta de correo quitada (%s)", type(exc).__name__)


def _cuenta(cuenta: MailAccount, kind: str = "gmail") -> dict[str, str]:
    return {"email": cuenta.email, "status": cuenta.status, "connected_at": cuenta.connected_at, "kind": kind}


def _cuentas_imap(imap: Any, gmail: set[str]) -> list[dict[str, str]]:
    """Las cuentas IMAP para el estado. Ilegibles o sin bóveda, ninguna: el estado no se cae por ellas."""
    if imap is None:
        return []
    try:
        return [_cuenta(c, "imap") for c in imap.accounts() if c.email not in gmail]
    except VaultLocked:
        return []


def _quitar_imap(imap: Any, email: str) -> bool:
    """Quita la cuenta IMAP si está. False si no estaba."""
    if email not in imap.emails():
        return False
    imap.delete(email)
    return True


def _id_completo(client_id: str) -> bool:
    """El id entero: termina en el sufijo de Google y tiene algo antes. El valor ya viene sin espacios."""
    return client_id.endswith(_SUFIJO_CLIENTE) and len(client_id) > len(_SUFIJO_CLIENTE)


def _abrir_sin_caer(open_browser: Callable[[str], bool], url: str) -> bool:
    """Abre el navegador. Si no se puede, la persona copia la URL que igual se devuelve."""
    try:
        return bool(open_browser(url))
    except Exception as exc:
        # Sólo el tipo: el mensaje de un navegador puede traer la URL, y la URL lleva el estado.
        logger.warning("no se pudo abrir el navegador para conectar Gmail (%s)", type(exc).__name__)
        return False


def _pagina(mensaje: str, estado: int) -> HTMLResponse:
    return HTMLResponse(
        _PAGINA.format(mensaje=html.escape(mensaje)),
        status_code=estado,
        headers=_CABECERAS_PAGINA,
    )
