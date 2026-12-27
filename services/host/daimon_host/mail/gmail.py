"""Gmail por la API REST, sin SDK de Google: el buzón que usan los bots (`MailBox`).

Cada pedido toma un access token de `GoogleMail` (que lo renueva con la bóveda) y habla con
gmail.googleapis.com por httpx. Los envíos están en `gmail_send.py`, que nunca usa `drafts.send`. No
existen aquí `messages.delete` ni `batchDelete`: el único borrado es el del borrador que `send_draft`
acaba de mandar. Los errores de la API salen como `MailError` en
castellano y sin el cuerpo de Google, que puede repetir tokens o el contenido del correo.
`NeedsReconnect` y `MailUnavailable` pasan tal cual: son de la cuenta, no de la API.
"""

from __future__ import annotations

import base64
import html
import logging
import re
import time
from collections.abc import Callable, Mapping, Sequence
from email.message import EmailMessage
from email.utils import formataddr, getaddresses
from typing import Any

import httpx

from .gmail_send import EnvioGmail
from .gmail_text import attachments, decode_base64url, message_body, reply_headers, tiene_formato_propio
from .google import GoogleMail
from .mailbox import MailError
from .vault import normalizar

BASE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/"
_TIMEOUT = httpx.Timeout(20.0)
# Mensajes, hilos y borradores: 128 caracteres. Adjuntos: Gmail los da de cientos. Etiquetas y filtros: 256.
_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
_ID_ETIQUETA = re.compile(r"[A-Za-z0-9_-]{1,256}")
_ID_ADJUNTO = re.compile(r"[A-Za-z0-9_-]{1,2048}")
_PAGINA = re.compile(r"[A-Za-z0-9_=-]{1,512}")
_DIRECCION = re.compile(r"[^\s@<>:;,()\[\]\\\"]+@[^\s@<>:;,()\[\]\\\"]+")
# Un nombre entre comillas puede llevar ":" o ";": se reemplaza antes de buscar la sintaxis de grupo.
_CITAS = re.compile(r'"(?:[^"\\]|\\.)*"')
# Lo que Python toma por salto de línea además de CR y LF: una cabecera no puede llevarlos.
_SALTOS = "\r\n\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029"
_LOTE = 1000
_LIMITE_MAX = 50
_ESPERA_REINTENTO = 1.0
_CABECERAS_META = ("From", "To", "Cc", "Subject", "Date", "Message-ID", "References", "In-Reply-To")
_META = [("format", "metadata"), *(("metadataHeaders", c) for c in _CABECERAS_META)]
# Criterios de filtro de Gmail que Daimon usa, con su tipo. Cualquier otro se rechaza (un "forward", por ejemplo).
_CRITERIOS: dict[str, type] = {
    "from": str,
    "to": str,
    "subject": str,
    "query": str,
    "negatedQuery": str,
    "hasAttachment": bool,
    "excludeChats": bool,
    "size": int,
    "sizeComparison": str,
}
# Un filtro sólo con negativos o tamaños matchea casi todo: hace falta alguno que limite.
_POSITIVOS = ("from", "to", "subject", "query")
_SIN_GMAIL = "No se pudo hablar con Gmail. Probá de nuevo en un rato."
_GMAIL_CAIDO = "Gmail está ocupado o no respondió bien. Probá de nuevo en un rato."
_RESPUESTA_RARA = "Gmail mandó una respuesta que no se entiende. Probá de nuevo."
_SIN_REENVIO = "Los filtros de Daimon no reenvían correo: sólo etiquetan o archivan."
_FILTRO_NO_MANDA = (
    "Un filtro no puede mandar correos a la papelera, a spam ni a categorías de Gmail: sólo etiqueta o archiva."
)
# Un filtro futuro a la papelera o a spam se vacía solo a los 30 días: sólo estas etiquetas de sistema entran.
_ETIQUETAS_DE_SISTEMA_EN_FILTRO = frozenset({"INBOX", "UNREAD", "STARRED", "IMPORTANT"})
_ETIQUETAS_PROHIBIDAS_EN_FILTRO = frozenset({"TRASH", "SPAM"})
_NO_CODIFICA = "No se pudo armar el correo: el texto tiene caracteres que no se pueden codificar."
_BORRADOR_CON_FORMATO = (
    "Este borrador tiene adjuntos o un formato (HTML) que el bot no puede editar sin perderlos: editalo en Gmail."
)


class GmailMailBox(EnvioGmail):
    """El buzón de una cuenta de Gmail conectada. Implementa `MailBox`."""

    def __init__(
        self,
        mail: GoogleMail,
        email: str,
        *,
        transport: httpx.BaseTransport | None = None,
        espera: Callable[[float], None] = time.sleep,
    ) -> None:
        self._mail = mail
        self._email = normalizar(email)
        self._http = httpx.Client(base_url=BASE_URL, transport=transport, timeout=_TIMEOUT)
        self._espera = espera
        # httpx en INFO escribe cada URL, y la búsqueda lleva la consulta en la URL: no se loguea.
        logging.getLogger("httpx").setLevel(logging.WARNING)

    def close(self) -> None:
        self._http.close()

    def search(self, query: str, limit: int, page_token: str | None = None) -> dict[str, Any]:
        _texto(query, "texto de búsqueda", obligatorio=False)
        params: dict[str, Any] = {"q": query, "maxResults": _limite(limit)}
        if page_token is not None:
            params["pageToken"] = _pagina(page_token)
        datos = _json(self._pedir("GET", "messages", params=params, leer=True))
        resultados: list[dict[str, Any]] = []
        cortada = False
        for item in datos.get("messages") or []:
            if not isinstance(item, Mapping) or not _valido(item.get("id")):
                continue
            try:
                resultados.append(_resumen(self._mensaje(item["id"], formato=_META)))
            except MailError as exc:
                if exc.estado == 404:  # se borró entre la lista y el detalle: se saltea
                    continue
                if exc.estado == 429 and resultados:  # sin cuota: lo que ya se trajo sirve
                    cortada = True
                    break
                raise
        siguiente = datos.get("nextPageToken")
        # Si la búsqueda se cortó, la página siguiente de Gmail dejaría correos sin ver: no se ofrece.
        return {
            "results": resultados,
            "next_page": siguiente if not cortada and _valido(siguiente, _PAGINA) else None,
        }

    def read_message(self, message_id: str) -> dict[str, Any]:
        mid = _id(message_id, "id del correo")
        return _completo(self._mensaje(mid, formato=[("format", "full")]))

    def read_thread(self, thread_id: str) -> list[dict[str, Any]]:
        tid = _id(thread_id, "id del hilo")
        hilo = _json(self._pedir("GET", f"threads/{tid}", params={"format": "full"}, leer=True))
        return [_completo(m) for m in hilo.get("messages") or [] if isinstance(m, Mapping)]

    def read_attachment(self, message_id: str, attachment_id: str) -> bytes:
        mid = _id(message_id, "id del correo")
        aid = _id(attachment_id, "id del adjunto", _ID_ADJUNTO)
        datos = _json(self._pedir("GET", f"messages/{mid}/attachments/{aid}", leer=True))
        try:
            return decode_base64url(datos.get("data"))
        except (TypeError, ValueError):
            raise MailError("Gmail mandó un adjunto que no se pudo leer.") from None

    def labels(self) -> list[dict[str, Any]]:
        datos = _json(self._pedir("GET", "labels", leer=True))
        return [_etiqueta(e) for e in datos.get("labels") or [] if isinstance(e, Mapping)]

    def create_label(self, name: str) -> dict[str, Any]:
        nombre = _texto(name, "nombre de la etiqueta")
        cuerpo = {"name": nombre, "labelListVisibility": "labelShow", "messageListVisibility": "show"}
        return _etiqueta(_json(self._pedir("POST", "labels", cuerpo=cuerpo)))

    def organize(self, ids: Sequence[str], add: Sequence[str], remove: Sequence[str]) -> int:
        """Agrega y quita etiquetas en lotes de mil. Si un lote falla, los anteriores ya quedaron aplicados."""
        lista = [_id(i, "id del correo") for i in ids]
        agregar = [_etiqueta_id(x) for x in add]
        quitar = [_etiqueta_id(x) for x in remove]
        if not agregar and not quitar:
            raise MailError("Hay que decir qué etiquetas agregar o quitar.")
        for inicio in range(0, len(lista), _LOTE):
            lote = lista[inicio : inicio + _LOTE]
            self._pedir(
                "POST",
                "messages/batchModify",
                cuerpo={"ids": lote, "addLabelIds": agregar, "removeLabelIds": quitar},
            )
        return len(lista)

    def drafts(self, limit: int) -> list[dict[str, Any]]:
        datos = _json(self._pedir("GET", "drafts", params={"maxResults": _limite(limit)}, leer=True))
        resultados = []
        for item in datos.get("drafts") or []:
            if not isinstance(item, Mapping) or not _valido(item.get("id")):
                continue
            borrador = _json(self._pedir("GET", f"drafts/{item['id']}", params=_META, leer=True))
            mensaje = _mapa(borrador.get("message"))
            cab = _cabeceras(mensaje.get("payload"))
            resultados.append(
                {
                    "id": borrador.get("id"),
                    "message_id": mensaje.get("id"),
                    "thread_id": mensaje.get("threadId"),
                    "to": cab.get("to", ""),
                    "subject": cab.get("subject", ""),
                    "snippet": html.unescape(str(mensaje.get("snippet") or "")),
                }
            )
        return resultados

    def create_draft(
        self,
        to: str,
        subject: str,
        body: str,
        cc: Sequence[str] = (),
        thread_id: str | None = None,
        reply_to_message_id: str | None = None,
    ) -> dict[str, Any]:
        hilo, cabeceras = self._hilo_de_respuesta(thread_id, reply_to_message_id)
        cuerpo = self._cuerpo_borrador(to, subject, body, cc, hilo, cabeceras)
        return _ref_borrador(_json(self._pedir("POST", "drafts", cuerpo=cuerpo)))

    def update_draft(
        self,
        draft_id: str,
        to: str | None = None,
        subject: str | None = None,
        body: str | None = None,
        cc: Sequence[str] | None = None,
        thread_id: str | None = None,
        reply_to_message_id: str | None = None,
    ) -> dict[str, Any]:
        """PUT reemplaza el mensaje entero: por eso se lee el borrador antes y lo que no llega se toma de ahí.

        Sin `reply_to_message_id` el borrador sigue en su hilo, con sus cabeceras In-Reply-To y References.
        Un borrador con adjuntos o HTML no se edita: el PUT lo reescribiría como texto plano y perdería eso.
        La copia oculta (Bcc) se conserva.
        """
        did = _id(draft_id, "id del borrador")
        actual = _mapa(
            _json(self._pedir("GET", f"drafts/{did}", params=[("format", "full")], leer=True)).get("message")
        )
        if tiene_formato_propio(_payload(actual)):
            raise MailError(_BORRADOR_CON_FORMATO)
        previo = _cabeceras(actual.get("payload"))
        if reply_to_message_id:
            hilo, cabeceras = self._hilo_de_respuesta(thread_id, reply_to_message_id)
        else:
            hilo = _id(thread_id, "id del hilo") if thread_id else actual.get("threadId")
            cabeceras = {
                nombre: valor
                for nombre, valor in (
                    ("In-Reply-To", previo.get("in-reply-to")),
                    ("References", previo.get("references")),
                )
                if valor
            }
        cuerpo = self._cuerpo_borrador(
            to if to else previo.get("to", ""),
            subject if subject else previo.get("subject", ""),
            body if body else message_body(_payload(actual)),
            cc if cc is not None else ([previo["cc"]] if previo.get("cc") else []),
            hilo,
            cabeceras,
            cco=[previo["bcc"]] if previo.get("bcc") else [],
        )
        return _ref_borrador(_json(self._pedir("PUT", f"drafts/{did}", cuerpo=cuerpo)))

    def filters(self) -> list[dict[str, Any]]:
        datos = _json(self._pedir("GET", "settings/filters", leer=True))
        return [_filtro(f) for f in datos.get("filter") or [] if isinstance(f, Mapping)]

    def create_filter(self, criteria: dict[str, Any], add: Sequence[str], remove: Sequence[str]) -> dict[str, Any]:
        criterios = _criterios(criteria)
        agregar = [_etiqueta_de_filtro(x) for x in add]
        quitar = [_etiqueta_de_filtro(x) for x in remove]
        if not agregar and not quitar:
            raise MailError("El filtro tiene que agregar o quitar alguna etiqueta.")
        cuerpo = {"criteria": criterios, "action": {"addLabelIds": agregar, "removeLabelIds": quitar}}
        return _filtro(_json(self._pedir("POST", "settings/filters", cuerpo=cuerpo)))

    def delete_filter(self, filter_id: str) -> None:
        self._pedir("DELETE", f"settings/filters/{_id(filter_id, 'id del filtro', _ID_ETIQUETA)}")

    def _mensaje(self, mid: str, *, formato: list[tuple[str, str]]) -> dict[str, Any]:
        return _json(self._pedir("GET", f"messages/{mid}", params=formato, leer=True))

    def _hilo_de_respuesta(
        self, thread_id: str | None, reply_to_message_id: str | None
    ) -> tuple[str | None, dict[str, str]]:
        """El hilo y las cabeceras de respuesta de un correo al que se responde (vacíos si no hay ninguno)."""
        hilo = _id(thread_id, "id del hilo") if thread_id else None
        cabeceras_hilo: dict[str, str] = {}
        if reply_to_message_id:
            origen = self._mensaje(_id(reply_to_message_id, "id del correo al que se responde"), formato=_META)
            cab = _cabeceras(origen.get("payload"))
            cabeceras_hilo = reply_headers(
                {
                    "message_id": cab.get("message-id"),
                    "references": cab.get("references"),
                    "in_reply_to": cab.get("in-reply-to"),
                }
            )
            hilo = hilo or origen.get("threadId")
        return hilo, cabeceras_hilo

    def _cuerpo_borrador(
        self,
        to: str,
        subject: str,
        body: str,
        cc: Sequence[str],
        hilo: str | None,
        cabeceras_hilo: Mapping[str, str],
        cco: Sequence[str] = (),
    ) -> dict[str, Any]:
        """El cuerpo para Gmail: el mensaje en `raw` y, si tiene hilo, su threadId y sus cabeceras de respuesta."""
        para = _direcciones([to], obligatorio=True)
        copia = _direcciones(list(cc), obligatorio=False)
        copia_oculta = _direcciones(list(cco), obligatorio=False)
        asunto = _texto(subject, "asunto", obligatorio=False)
        if not isinstance(body, str):
            raise MailError("El cuerpo del correo tiene que ser texto.")
        try:
            mensaje = EmailMessage()
            mensaje["To"] = para
            if copia:
                mensaje["Cc"] = copia
            if copia_oculta:
                mensaje["Bcc"] = copia_oculta
            mensaje["Subject"] = asunto
            for nombre, valor in cabeceras_hilo.items():
                mensaje[nombre] = _texto(valor, "cabecera de respuesta", articulo="la")
            mensaje.set_content(body)
            raw = base64.urlsafe_b64encode(mensaje.as_bytes()).decode("ascii")
        except ValueError:
            # Nada que llegue acá debería fallar; si falla, no se deja salir un ValueError al modelo.
            raise MailError(_NO_CODIFICA) from None
        contenido: dict[str, Any] = {"raw": raw}
        if hilo:
            contenido["threadId"] = hilo
        return {"message": contenido}

    def _pedir(
        self,
        metodo: str,
        ruta: str,
        *,
        cuerpo: Any = None,
        params: Any = None,
        leer: bool = False,
    ) -> httpx.Response:
        """Hace el pedido y devuelve la respuesta si fue 2xx.

        Ante 401 olvida el token y reintenta una vez, en lecturas y escrituras: un 401 no aplicó nada.
        Ante 429 o 5xx reintenta sólo las lecturas, una vez. Una renovación inválida sale como NeedsReconnect.
        """
        intentos = 2 if leer else 1
        usados = 0
        renovado = False
        while True:
            token = self._mail.access_token(self._email)
            try:
                respuesta = self._http.request(
                    metodo,
                    ruta,
                    json=cuerpo,
                    params=params,
                    headers={"Authorization": f"Bearer {token}"},
                )
            except httpx.HTTPError:
                raise MailError(_SIN_GMAIL) from None
            estado = respuesta.status_code
            if estado == 401 and not renovado:
                self._mail.forget_token(self._email)
                renovado = True
                continue
            if estado == 429 or estado >= 500:
                usados += 1
                if usados < intentos:
                    self._espera(_ESPERA_REINTENTO)
                    continue
                raise MailError(_GMAIL_CAIDO, estado=estado)
            if estado >= 300:
                raise _error_de_api(estado)
            return respuesta


def _error_de_api(estado: int) -> MailError:
    if estado == 401:
        mensaje = "Gmail no reconoció la conexión de esta cuenta. Probá de nuevo en un rato."
    elif estado == 403:
        mensaje = "Gmail no dejó hacer eso con esta cuenta: puede faltar un permiso o se pasó un límite de uso."
    elif estado == 404:
        mensaje = "Gmail no encontró eso: el id no existe o ya no está."
    elif estado == 400:
        mensaje = "Gmail no aceptó el pedido: revisá los datos."
    else:
        mensaje = f"Gmail respondió con un error ({estado}). Probá más tarde."
    return MailError(mensaje, estado=estado)


def _json(respuesta: httpx.Response) -> dict[str, Any]:
    """El cuerpo como dict; vacío si Gmail no mandó nada (un 204). Otra cosa es una respuesta que no se entiende."""
    if not respuesta.content:
        return {}
    try:
        datos = respuesta.json()
    except ValueError:
        raise MailError(_RESPUESTA_RARA) from None
    if not isinstance(datos, dict):
        raise MailError(_RESPUESTA_RARA)
    return datos


def _mapa(valor: Any) -> dict[str, Any]:
    return dict(valor) if isinstance(valor, Mapping) else {}


def _valido(valor: Any, patron: re.Pattern[str] = _ID) -> bool:
    return isinstance(valor, str) and patron.fullmatch(valor) is not None


def _id(valor: Any, nombre: str, patron: re.Pattern[str] = _ID) -> str:
    """Un id de Gmail: letras, números, guion y guion bajo, con tope de largo. Lo que no lo sea no llega a la URL."""
    if not _valido(valor, patron):
        raise MailError(f"El {nombre} no sirve: tiene que ser el id que devolvió Gmail.")
    return valor


def _etiqueta_id(valor: Any) -> str:
    """Un id de etiqueta. Un "forward" en el nombre es un reenvío, que los filtros no hacen."""
    if isinstance(valor, str) and "forward" in valor.lower():
        raise MailError(_SIN_REENVIO)
    if not _valido(valor, _ID_ETIQUETA):
        raise MailError("Una etiqueta no sirve: tiene que ser el id que devolvió Gmail.")
    return valor


def _pagina(valor: Any) -> str:
    """El token de la página siguiente que devolvió Gmail. Otra cosa no llega a la URL."""
    if not _valido(valor, _PAGINA):
        raise MailError("La página no sirve: pedí la que devolvió la búsqueda.")
    return valor


def _etiqueta_de_filtro(valor: Any) -> str:
    """Una etiqueta que un filtro agrega o quita: no manda a la papelera ni a spam, ni usa categorías de Gmail."""
    etiqueta = _etiqueta_id(valor)
    sistema = not etiqueta.startswith("Label_")
    if etiqueta in _ETIQUETAS_PROHIBIDAS_EN_FILTRO or (sistema and etiqueta not in _ETIQUETAS_DE_SISTEMA_EN_FILTRO):
        raise MailError(_FILTRO_NO_MANDA)
    return etiqueta


def _texto(valor: Any, nombre: str, *, obligatorio: bool = True, articulo: str = "el") -> str:
    """Un texto de una sola línea: sin saltos (ni los que Python toma por tales) y codificable en UTF-8.

    `articulo` es "el" o "la", según el género de `nombre`, para que el mensaje concuerde.
    """
    if not isinstance(valor, str):
        raise MailError(f"{articulo.capitalize()} {nombre} tiene que ser texto.")
    if any(salto in valor for salto in _SALTOS):
        raise MailError(f"{articulo.capitalize()} {nombre} no puede tener saltos de línea.")
    try:
        valor.encode("utf-8")
    except UnicodeEncodeError:
        raise MailError(f"{articulo.capitalize()} {nombre} tiene caracteres que no se pueden codificar.") from None
    if obligatorio and not valor.strip():
        raise MailError(f"Falta {articulo} {nombre}.")
    return valor


def _direcciones(valores: Sequence[str], *, obligatorio: bool) -> str:
    """Las direcciones como una sola cabecera, escritas desde el análisis y no desde el texto crudo.

    Un ":" o ";" es sintaxis de grupo ("Bcc: otro@x"): se rechaza, para que nada se cuele como otra cabecera.
    """
    limpias: list[str] = []
    for valor in valores:
        _texto(valor, "destinatario")
        pares = getaddresses([valor])
        sin_citas = _CITAS.sub('""', valor)
        if ":" in sin_citas or ";" in sin_citas or not pares or any(not _DIRECCION.fullmatch(d) for _, d in pares):
            raise MailError("Esa dirección no parece un correo.")
        limpias.extend(formataddr(par) for par in pares)
    if obligatorio and not limpias:
        raise MailError("Falta el destinatario.")
    return ", ".join(limpias)


def _limite(valor: Any) -> int:
    try:
        numero = int(valor)
    except (TypeError, ValueError, OverflowError):
        raise MailError("El límite tiene que ser un número.") from None
    return max(1, min(numero, _LIMITE_MAX))


def _cabeceras(payload: Any) -> dict[str, str]:
    """Las cabeceras del mensaje por nombre en minúscula. Si se repite una, gana la primera."""
    cabeceras: dict[str, str] = {}
    if not isinstance(payload, Mapping):
        return cabeceras
    for cabecera in payload.get("headers") or []:
        if not isinstance(cabecera, Mapping):
            continue
        nombre, valor = cabecera.get("name"), cabecera.get("value")
        if isinstance(nombre, str) and isinstance(valor, str):
            cabeceras.setdefault(nombre.lower(), valor)
    return cabeceras


def _payload(mensaje: Mapping[str, Any]) -> dict[str, Any]:
    return _mapa(mensaje.get("payload"))


def _resumen(mensaje: Mapping[str, Any]) -> dict[str, Any]:
    cab = _cabeceras(_payload(mensaje))
    return {
        "id": mensaje.get("id"),
        "thread_id": mensaje.get("threadId"),
        "from": cab.get("from", ""),
        "subject": cab.get("subject", ""),
        "date": cab.get("date", ""),
        "snippet": html.unescape(str(mensaje.get("snippet") or "")),
        "unread": "UNREAD" in (mensaje.get("labelIds") or []),
    }


def _completo(mensaje: Mapping[str, Any]) -> dict[str, Any]:
    resumen = _resumen(mensaje)
    cab = _cabeceras(_payload(mensaje))
    resumen.update(
        {
            "to": cab.get("to", ""),
            "cc": cab.get("cc", ""),
            "body": message_body(_payload(mensaje)),
            "labels": list(mensaje.get("labelIds") or []),
            "attachments": attachments(_payload(mensaje)),
        }
    )
    return resumen


def _etiqueta(datos: Mapping[str, Any]) -> dict[str, Any]:
    return {"id": datos.get("id"), "name": datos.get("name"), "type": datos.get("type")}


def _filtro(datos: Mapping[str, Any]) -> dict[str, Any]:
    return {"id": datos.get("id"), "criteria": datos.get("criteria") or {}, "action": datos.get("action") or {}}


def _ref_borrador(datos: Mapping[str, Any]) -> dict[str, Any]:
    mensaje = _mapa(datos.get("message"))
    return {"id": datos.get("id"), "message_id": mensaje.get("id"), "thread_id": mensaje.get("threadId")}


def _criterios(criteria: Any) -> dict[str, Any]:
    """Sólo los criterios de Gmail que Daimon usa, con su tipo, y al menos uno que limite el filtro."""
    if not isinstance(criteria, Mapping) or not criteria:
        raise MailError("El filtro necesita algún criterio, por ejemplo de quién viene el correo.")
    limpios: dict[str, Any] = {}
    for clave, valor in criteria.items():
        tipo = _CRITERIOS.get(clave)
        if tipo is None:
            raise MailError("Ese criterio no existe para un filtro de Daimon.")
        if type(valor) is not tipo:
            raise MailError(f"El criterio {clave} tiene un tipo que no sirve.")
        if isinstance(valor, str):
            _texto(valor, f"criterio {clave}", obligatorio=False)
        limpios[clave] = valor
    if not any(isinstance(limpios.get(clave), str) and limpios[clave].strip() for clave in _POSITIVOS):
        raise MailError("El filtro necesita algo que lo limite: de quién viene, para quién, el asunto o una búsqueda.")
    return limpios
