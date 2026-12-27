"""Enviar correo por Gmail: un solo intento por pedido, con un resultado que se puede contar.

Es el mixin de `GmailMailBox` (gmail.py): usa su `_pedir`, `_mensaje` y `_cuerpo_borrador`, y los
auxiliares de gmail.py se toman al usarse (el import va al final para que cualquiera de los dos
módulos se pueda importar primero). Nunca se reintenta un envío: un 5xx o un corte después de pedirlo
es `SendOutcomeUnknown`, porque el correo pudo haber salido. Sólo un 401 vuelve a intentar, con el token
renovado: un 401 no aplicó nada.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from email.utils import getaddresses
from typing import Any

import httpx

from .gmail_text import message_body, reply_headers, tiene_formato_propio
from .mailbox import MailError, SendOutcomeUnknown

logger = logging.getLogger(__name__)

_RESULTADO_INCIERTO = "No se sabe si Gmail mandó el correo: mirá la carpeta de Enviados antes de hacer nada más."
_BORRADOR_CAMBIO = (
    "El borrador cambió en Gmail desde que lo propusiste: pedí una propuesta nueva con lo que tiene ahora."
)
_BORRADOR_CON_COPIA_OCULTA = (
    "Este borrador tiene copia oculta: no se puede proponer sin mostrar a quién va. Revisalo en Gmail."
)


#: Errores de httpx que pasan antes de que la petición salga. Un corte de lectura o de protocolo, no.
_NO_SALIO_POR_RED = (
    httpx.ConnectError,
    httpx.ConnectTimeout,
    httpx.PoolTimeout,
    httpx.ProxyError,
    httpx.LocalProtocolError,
)


def _direcciones_canon(valores: Sequence[str]) -> list[str]:
    """Sólo las direcciones, sin nombres: `"Ana" <ana@x>` y `ana@x` son el mismo destinatario."""
    return [direccion for valor in valores for _nombre, direccion in getaddresses([valor])]


def _cuerpo_canon(texto: str) -> str:
    return texto.replace("\r\n", "\n").replace("\r", "\n")


def _mismo_borrador(actual: Mapping[str, Any], expected: Mapping[str, Any]) -> bool:
    """Lo propuesto y lo que hay en Gmail son el mismo correo: mismas direcciones, asunto y texto.

    Las cabeceras crudas no se comparan: Gmail puede devolver un nombre o dos copias en un solo campo.
    """
    return (
        _direcciones_canon([actual.get("to") or ""]) == _direcciones_canon([expected.get("to") or ""])
        and _direcciones_canon(actual.get("cc") or []) == _direcciones_canon(expected.get("cc") or [])
        and actual.get("subject") == expected.get("subject")
        and _cuerpo_canon(actual.get("body") or "") == _cuerpo_canon(expected.get("body") or "")
    )


def _id_de(respuesta: httpx.Response) -> str:
    """El id del mensaje enviado. Después de un 2xx el envío ya salió: si la respuesta no se entiende, igual cuenta."""
    try:
        return str(_gmail._json(respuesta).get("id") or "")
    except MailError:
        return ""


class EnvioGmail:
    """Las operaciones de envío y de propuesta de `GmailMailBox`."""

    def check_recipients(self, to: str, cc: Sequence[str] = ()) -> tuple[str, list[str]]:
        """Valida y devuelve sólo las direcciones que van a salir, sin nombres: lo que se muestra es lo que sale."""
        _gmail._direcciones([to], obligatorio=True)
        _gmail._direcciones(list(cc), obligatorio=False)
        para = ", ".join(direccion for _nombre, direccion in getaddresses([to]))
        copia = [direccion for valor in cc for _nombre, direccion in getaddresses([valor])]
        return para, copia

    def reply_context(self, message_id: str) -> dict[str, Any]:
        origen = self._mensaje(_gmail._id(message_id, "id del correo al que se responde"), formato=_gmail._META)
        cabeceras = _gmail._cabeceras(_gmail._payload(origen))
        return {
            "thread_id": origen.get("threadId"),
            "in_reply_to": cabeceras.get("message-id"),
            "references": cabeceras.get("references"),
            "subject": cabeceras.get("subject", ""),
        }

    def read_draft(self, draft_id: str) -> dict[str, Any]:
        return self._leer_borrador(draft_id)[0]

    def send_message(
        self,
        to: str,
        subject: str,
        body: str,
        cc: Sequence[str] = (),
        thread_id: str | None = None,
        in_reply_to: str | None = None,
        references: str | None = None,
    ) -> str:
        # `in_reply_to` es el Message-ID del correo al que se responde: el de este mensaje sale de ahí.
        cabeceras = reply_headers({"message_id": in_reply_to, "references": references})
        hilo = _gmail._id(thread_id, "id del hilo") if thread_id else None
        cuerpo = self._cuerpo_borrador(to, subject, body, cc, hilo, cabeceras)["message"]
        return self._enviar("messages/send", cuerpo)

    def send_draft(self, draft_id: str, expected: Mapping[str, Any]) -> str:
        """Manda lo aprobado (`expected`), no lo que Gmail tenga al enviar: si el borrador cambió, no manda.

        Después del envío borra el borrador sólo si sigue igual: si la persona lo editó, es una edición nueva.
        """
        actual, cabeceras_respuesta = self._leer_borrador(draft_id)
        if not _mismo_borrador(actual, expected):
            raise MailError(_BORRADOR_CAMBIO)
        hilo = _gmail._id(actual["thread_id"], "id del hilo") if actual.get("thread_id") else None
        cuerpo = self._cuerpo_borrador(
            expected.get("to") or "",
            expected.get("subject") or "",
            expected.get("body") or "",
            list(expected.get("cc") or []),
            hilo,
            cabeceras_respuesta,
        )["message"]
        enviado = self._enviar("messages/send", cuerpo)
        self._limpiar_borrador(actual["id"], expected)
        return enviado

    def _leer_borrador(self, draft_id: str) -> tuple[dict[str, Any], dict[str, str]]:
        """El borrador como se propone, y sus cabeceras de respuesta (In-Reply-To, References) si las tiene."""
        did = _gmail._id(draft_id, "id del borrador")
        mensaje = _gmail._mapa(
            _gmail._json(self._pedir("GET", f"drafts/{did}", params=[("format", "full")], leer=True)).get("message")
        )
        payload = _gmail._payload(mensaje)
        if tiene_formato_propio(payload):
            raise MailError(_gmail._BORRADOR_CON_FORMATO)
        cabeceras = _gmail._cabeceras(payload)
        if cabeceras.get("bcc"):
            raise MailError(_BORRADOR_CON_COPIA_OCULTA)
        borrador = {
            "id": did,
            "to": cabeceras.get("to", ""),
            "cc": [cabeceras["cc"]] if cabeceras.get("cc") else [],
            "subject": cabeceras.get("subject", ""),
            "body": message_body(payload),
            "thread_id": mensaje.get("threadId"),
        }
        cabeceras_respuesta = {
            nombre: valor
            for nombre, valor in (
                ("In-Reply-To", cabeceras.get("in-reply-to")),
                ("References", cabeceras.get("references")),
            )
            if valor
        }
        return borrador, cabeceras_respuesta

    def _limpiar_borrador(self, draft_id: str, expected: Mapping[str, Any]) -> None:
        """Borra el borrador que acaba de salir, si sigue igual a lo aprobado. Un fallo no cambia el envío."""
        try:
            if _mismo_borrador(self.read_draft(draft_id), expected):
                self._pedir("DELETE", f"drafts/{draft_id}")
        except Exception as exc:  # noqa: BLE001 - el correo ya salió: el fallo se registra sin contenido
            logger.warning("no se pudo limpiar el borrador después de enviarlo (%s)", type(exc).__name__)

    def _enviar(self, ruta: str, cuerpo: dict[str, Any]) -> str:
        """Un solo envío. Sólo un 401 (que no aplicó nada) renueva el token y vuelve a pedirlo."""
        renovado = False
        while True:
            token = self._mail.access_token(self._email)
            try:
                respuesta = self._http.request("POST", ruta, json=cuerpo, headers={"Authorization": f"Bearer {token}"})
            except _NO_SALIO_POR_RED:
                # Falló antes de mandar la petición: el correo no pudo salir.
                raise MailError(_gmail._SIN_GMAIL) from None
            except httpx.HTTPError:
                # Se pidió y se cortó: puede haber salido.
                raise SendOutcomeUnknown(_RESULTADO_INCIERTO) from None
            estado = respuesta.status_code
            if estado == 401 and not renovado:
                self._mail.forget_token(self._email)
                renovado = True
                continue
            if estado >= 500:
                raise SendOutcomeUnknown(_RESULTADO_INCIERTO, estado=estado)
            if estado >= 300:
                raise _gmail._error_de_api(estado)
            return _id_de(respuesta)


# Al final: gmail.py importa este módulo arriba, y los auxiliares se toman al usarse.
from . import gmail as _gmail  # noqa: E402
