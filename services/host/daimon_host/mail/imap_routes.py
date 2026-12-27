"""Rutas de las cuentas IMAP: los proveedores conocidos, conectar una cuenta, quitarla y empezar de nuevo.

Outlook y Hotmail entran con su botón (`outlook.py`): se abre el navegador para entrar con Microsoft y la
vuelta (`/v1/mail/outlook/callback`) guarda la cuenta, sin contraseña.

La contraseña entra una sola vez, se prueba contra los dos servidores y recién entonces se guarda
cifrada. Ninguna respuesta la devuelve, y los errores son textos fijos (nunca lo que dijo el servidor).
"""

from __future__ import annotations

import logging
import webbrowser
from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import HTMLResponse

from .imap_cuentas import NO_POR_IMAP, PROVEEDORES, BovedaImap, CuentaInvalida, armar_cuenta, probar
from .outlook import ConexionFallida
from .routes import _abrir_sin_caer, _instalar_filtro_de_acceso, _pagina
from .vault import VaultLocked, normalizar

logger = logging.getLogger(__name__)

_CERRADA = (
    "Las cuentas guardadas no se pueden leer desde esta compu. Para seguir hay que empezar de nuevo: "
    "se borran y se vuelven a conectar."
)
_MAL_ARMADO = "Faltan datos de la cuenta, o llegaron mal."
_SIN_CUENTA = "Esa cuenta no está conectada."
_NO_SE_PUDO_GUARDAR = "No se pudo guardar la cuenta en esta compu. Probá de nuevo."
_NO_SE_PUDO_BORRAR = "No se pudo quitar la cuenta de esta compu. Probá de nuevo."
_YA_ES_GMAIL = "Esa dirección ya está conectada como Gmail."
_SIN_OUTLOOK = "Este Daimon no tiene el inicio de sesión de Outlook prendido."
_OUTLOOK_CANCELADO = "No se conectó la cuenta de Outlook: se canceló en Microsoft. Podés cerrar esta pestaña."
_OUTLOOK_INCOMPLETO = "Microsoft no devolvió los datos para conectar la cuenta. Empezá de nuevo desde Daimon."
_OUTLOOK_OK = "Listo: la cuenta de Outlook quedó conectada. Podés cerrar esta pestaña y volver a Daimon."
_CAMPOS = (
    "email",
    "password",
    "username",
    "imap_host",
    "imap_port",
    "imap_security",
    "smtp_host",
    "smtp_port",
    "smtp_security",
)


def build_imap_router(
    boveda: BovedaImap,
    *,
    gmail_accounts: Callable[[], set[str]] = set,
    on_account_removed: Callable[[str], None] | None = None,
    probar_cuenta: Callable[[Any], None] = probar,
    outlook: Any = None,
    open_browser: Callable[[str], bool] = webbrowser.open,
) -> APIRouter:
    """Arma las rutas `/v1/mail/imap…`.

    Args:
        boveda: Dónde se guardan las cuentas.
        gmail_accounts: Las cuentas de Gmail conectadas: la misma dirección no se conecta dos veces.
        on_account_removed: Se llama con cada cuenta que se quita, para que los bots retiren lo pendiente.
        probar_cuenta: Entra a los servidores antes de guardar; inyectable para pruebas.
        outlook: El inicio de sesión con Microsoft (`OutlookMail`). Sin él no hay botón de Outlook.
        open_browser: Abre la URL de Microsoft; inyectable para pruebas.
    """
    router = APIRouter(prefix="/v1/mail", tags=["mail"])
    if outlook is not None:
        _instalar_filtro_de_acceso()

    @router.get("/imap")
    def status() -> dict[str, Any]:
        locked = boveda.locked()
        try:
            cuentas = [] if locked else boveda.accounts()
        except VaultLocked:
            locked, cuentas = True, []
        return {
            "locked": locked,
            "accounts": [
                {"email": c.email, "status": c.status, "connected_at": c.connected_at, **_servidores(boveda, c.email)}
                for c in cuentas
            ],
            "providers": [
                {"id": p.id, "label": p.label, "domains": list(p.domains), "hint": p.hint} for p in PROVEEDORES
            ],
            "unsupported": NO_POR_IMAP,
            "outlook": outlook is not None,
        }

    @router.post("/imap/outlook")
    async def conectar_outlook() -> dict[str, Any]:
        if outlook is None:
            raise HTTPException(status_code=409, detail=_SIN_OUTLOOK)
        auth_url = await run_in_threadpool(outlook.begin_connect)
        abierto = await run_in_threadpool(_abrir_sin_caer, open_browser, auth_url)
        return {"auth_url": auth_url, "opened": abierto}

    @router.get("/outlook/callback", response_class=HTMLResponse)
    def vuelta_outlook(state: str | None = None, code: str | None = None, error: str | None = None) -> HTMLResponse:
        if outlook is None:
            return _pagina(_SIN_OUTLOOK, 409)
        if error:
            return _pagina(_OUTLOOK_CANCELADO, 400)
        if not state or not code:
            return _pagina(_OUTLOOK_INCOMPLETO, 400)
        try:
            outlook.finish_connect(state, code)
        except ConexionFallida as exc:
            return _pagina(str(exc), 400)
        return _pagina(_OUTLOOK_OK, 200)

    @router.post("/imap/accounts")
    async def conectar(request: Request) -> dict[str, Any]:
        # Se valida a mano: el 422 de FastAPI repetiría el cuerpo, contraseña incluida.
        try:
            cuerpo = await request.json()
        except ValueError:
            cuerpo = None
        if not isinstance(cuerpo, dict):
            raise HTTPException(status_code=400, detail=_MAL_ARMADO)
        try:
            cuenta = armar_cuenta({k: cuerpo.get(k) for k in _CAMPOS})
        except CuentaInvalida as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
        if cuenta.email in gmail_accounts():
            raise HTTPException(status_code=409, detail=_YA_ES_GMAIL)
        if boveda.locked():
            raise HTTPException(status_code=409, detail=_CERRADA)
        # Primero se entra a los servidores: una cuenta que no entra no llega al disco.
        try:
            await run_in_threadpool(probar_cuenta, cuenta)
        except CuentaInvalida as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
        try:
            guardada = await run_in_threadpool(boveda.put, cuenta)
        except VaultLocked:
            raise HTTPException(status_code=409, detail=_CERRADA) from None
        except OSError as exc:
            logger.warning("correo IMAP: no se pudo guardar la cuenta (%s)", type(exc).__name__)
            raise HTTPException(status_code=500, detail=_NO_SE_PUDO_GUARDAR) from None
        return {
            **cuenta.publica(),
            "status": guardada.status,
            "connected_at": guardada.connected_at,
        }

    @router.delete("/imap/accounts/{email}")
    def desconectar(email: str) -> dict[str, bool]:
        correo = normalizar(email)
        try:
            if correo not in boveda.emails():
                raise HTTPException(status_code=404, detail=_SIN_CUENTA)
            boveda.delete(correo)
        except VaultLocked:
            raise HTTPException(status_code=409, detail=_CERRADA) from None
        except OSError as exc:
            logger.warning("correo IMAP: no se pudo quitar la cuenta (%s)", type(exc).__name__)
            raise HTTPException(status_code=500, detail=_NO_SE_PUDO_BORRAR) from None
        _avisar(on_account_removed, correo)
        return {"ok": True}

    # DELETE y no POST: un POST sin cuerpo lo puede disparar una página ajena sin permiso previo.
    @router.delete("/imap")
    def reiniciar() -> dict[str, bool]:
        try:
            cuentas = sorted(boveda.emails())
        except VaultLocked:
            cuentas = []
        try:
            boveda.reset()
        except OSError as exc:
            logger.warning("correo IMAP: no se pudo empezar de nuevo (%s)", type(exc).__name__)
            raise HTTPException(status_code=500, detail=_NO_SE_PUDO_BORRAR) from None
        for correo in cuentas:
            _avisar(on_account_removed, correo)
        return {"ok": True}

    return router


def _servidores(boveda: BovedaImap, email: str) -> dict[str, Any]:
    """Los servidores de la cuenta para mostrarlos (sin la contraseña). Vacío si no se pueden leer."""
    try:
        cuenta = boveda.get(email)
    except (KeyError, VaultLocked, ValueError, TypeError):
        return {}
    return {"imap_host": cuenta.imap_host, "smtp_host": cuenta.smtp_host, "provider": cuenta.provider}


def _avisar(callback: Callable[[str], None] | None, email: str) -> None:
    if callback is None:
        return
    try:
        callback(email)
    except Exception as exc:  # noqa: BLE001 - quitar la cuenta no puede fallar por lo que cuelga de ella
        logger.warning("correo IMAP: no se pudo retirar lo pendiente de una cuenta quitada (%s)", type(exc).__name__)
