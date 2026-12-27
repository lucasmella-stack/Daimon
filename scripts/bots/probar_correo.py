#!/usr/bin/env python3
"""Prueba la conexión de Gmail con una cuenta real, paso por paso.

Uso, desde la raíz del repo, con la cuenta ya conectada desde Conexiones:

    cd services/host && uv run python ../../scripts/bots/probar_correo.py <correo>

La bóveda es la que usa el host de esa misma máquina: `mail-accounts.json` en la carpeta
de configuración de Daimon. Si APPDATA está puesta, la carpeta sale de ahí, así que una
APPDATA distinta prueba otra bóveda. El script toca la cuenta de verdad: correrlo sólo
cuando la persona lo pida.

Cada paso imprime su etiqueta con OK o con el motivo: el código HTTP de Google, o que no
hubo respuesta. Nunca imprime el token, el contenido de un mensaje ni ids ajenos. Un 403
dice qué permiso falta y sigue con el resto. Si Google ya no acepta el token (invalid_grant),
la cuenta queda marcada "reconnect" en la bóveda y hay que reconectarla desde Conexiones.

El correo de prueba va sólo a la dirección del perfil de la cuenta: si el correo que se pasa
no es esa cuenta, se frena antes de crear nada. El borrador se borra enseguida; el correo de
prueba queda en Enviados.
"""

from __future__ import annotations

import argparse
import base64
import sys
from email.message import EmailMessage
from pathlib import Path
from typing import Any

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services" / "host"))

from daimon_host.mail.google import GoogleMail, MailUnavailable, NeedsReconnect  # noqa: E402
from daimon_host.mail.vault import MailVault, normalizar  # noqa: E402

API = "https://gmail.googleapis.com/gmail/v1/users/me"
_ASUNTO = "Prueba de Daimon"
_CUERPO = "Prueba de conexión de Daimon. Se puede borrar."
_TIMEOUT = httpx.Timeout(20.0)
_SIN_RESPUESTA_ENVIO = "sin respuesta de Google; puede que el correo ya haya salido, mirá la bandeja antes de repetir"
# GoogleMail lo pide para armar la conexión; este script no conecta nada, así que no se usa.
_REDIRECT = "http://127.0.0.1:8180/v1/mail/oauth/callback"
_PERMISO = {
    "búsqueda": "gmail.modify",
    "borrador": "gmail.compose",
    "envío": "gmail.send",
    "filtros": "gmail.settings.basic",
}


def _informar(etiqueta: str, detalle: str) -> None:
    print(f"{etiqueta}: {detalle}", flush=True)


def _pedir(
    http: httpx.Client,
    acceso: str,
    metodo: str,
    url: str,
    *,
    permiso: str | None = None,
    aceptar: range = range(200, 300),
    sin_respuesta: str = "sin respuesta de Google",
    **kwargs: Any,
) -> tuple[str, httpx.Response | None]:
    """Hace un pedido a la API. Devuelve (detalle, respuesta): el detalle es "OK" o el motivo del fallo."""
    try:
        respuesta = http.request(metodo, url, headers={"Authorization": f"Bearer {acceso}"}, **kwargs)
    except httpx.HTTPError:
        return sin_respuesta, None
    if respuesta.status_code in aceptar:
        return "OK", respuesta
    if respuesta.status_code == 403 and permiso:
        return f"HTTP 403 (falta el permiso {permiso})", None
    return f"HTTP {respuesta.status_code}", None


def _correo_del_perfil(respuesta: httpx.Response) -> str:
    try:
        datos = respuesta.json()
    except ValueError:
        return ""
    valor = datos.get("emailAddress") if isinstance(datos, dict) else None
    return normalizar(valor) if isinstance(valor, str) else ""


def _mensaje_crudo(para: str) -> str:
    """El mensaje en RFC 822 y base64url, dirigido sólo a `para`."""
    mensaje = EmailMessage()
    mensaje["To"] = para
    mensaje["Subject"] = _ASUNTO
    mensaje.set_content(_CUERPO)
    return base64.urlsafe_b64encode(mensaje.as_bytes()).decode("ascii")


def ejecutar(correo: str, vault: MailVault, *, transport: httpx.BaseTransport | None = None) -> int:
    """Corre los pasos contra Google. 0 si todos dieron OK, 1 si alguno falló."""
    pedido = normalizar(correo)
    mail = GoogleMail(vault, redirect_uri=_REDIRECT, transport=transport)
    try:
        acceso = mail.access_token(pedido)
    except (NeedsReconnect, MailUnavailable) as error:
        _informar("perfil", str(error))
        return 1

    fallidos: list[str] = []
    with httpx.Client(transport=transport, timeout=_TIMEOUT) as http:

        def paso(etiqueta: str, metodo: str, url: str, **kwargs: Any) -> httpx.Response | None:
            detalle, respuesta = _pedir(http, acceso, metodo, url, **kwargs)
            _informar(etiqueta, detalle)
            if respuesta is None:
                fallidos.append(etiqueta)
            return respuesta

        perfil = paso("perfil", "GET", f"{API}/profile")
        if perfil is None:
            return 1
        de_perfil = _correo_del_perfil(perfil)
        if not de_perfil or de_perfil != pedido:
            _informar("cuenta", "la cuenta de Google no es la que se pasó; no se envió ni se creó nada")
            return 1

        paso(
            "búsqueda",
            "GET",
            f"{API}/messages",
            permiso=_PERMISO["búsqueda"],
            params={"q": "in:inbox", "maxResults": 1},
        )

        crudo = _mensaje_crudo(de_perfil)
        borrador = paso(
            "borrador",
            "POST",
            f"{API}/drafts",
            permiso=_PERMISO["borrador"],
            json={"message": {"raw": crudo}},
        )
        if borrador is not None:
            # Se borra antes de seguir con los demás pasos: no queda nada aunque después algo falle.
            id_borrador = _id_del_borrador(borrador)
            if id_borrador is None:
                _informar("borrador (borrar)", "Google no devolvió el id; hay que borrarlo a mano")
                fallidos.append("borrador (borrar)")
            else:
                detalle, _ = _pedir(
                    http,
                    acceso,
                    "DELETE",
                    f"{API}/drafts/{id_borrador}",
                    permiso=_PERMISO["borrador"],
                    aceptar=(200, 204),
                )
                if detalle != "OK":
                    _informar("borrador (borrar)", detalle)
                    fallidos.append("borrador (borrar)")

        paso(
            "envío",
            "POST",
            f"{API}/messages/send",
            permiso=_PERMISO["envío"],
            sin_respuesta=_SIN_RESPUESTA_ENVIO,
            json={"raw": crudo},
        )
        # Gmail contesta 204 sin cuerpo cuando la cuenta no tiene filtros: cualquier 2xx es OK.
        paso("filtros", "GET", f"{API}/settings/filters", permiso=_PERMISO["filtros"])

    return 1 if fallidos else 0


def _id_del_borrador(respuesta: httpx.Response) -> str | None:
    try:
        datos = respuesta.json()
    except ValueError:
        return None
    valor = datos.get("id") if isinstance(datos, dict) else None
    return valor if isinstance(valor, str) and valor else None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Prueba la conexión de Gmail con la cuenta real.")
    parser.add_argument("correo", help="la cuenta de Gmail conectada en Daimon")
    args = parser.parse_args(argv)
    return ejecutar(args.correo, MailVault())


if __name__ == "__main__":
    sys.exit(main())
