"""El buzón de una cuenta IMAP/SMTP para los bots: cumple `MailBox` igual que `GmailMailBox`.

IMAP no tiene etiquetas ni hilos como Gmail; acá se traducen:

- Una etiqueta de usuario es una carpeta. Ponerle una etiqueta a un correo lo mueve a esa carpeta, y
  quitársela lo vuelve a la bandeja de entrada (un correo vive en una sola carpeta).
- `UNREAD` y `STARRED` son las marcas `\\Seen` y `\\Flagged`. `TRASH` mueve a la papelera, `INBOX`
  fuera de la bandeja archiva (a la carpeta de archivo, si la cuenta tiene). `IMPORTANT` no existe.
- El hilo es el primer Message-ID de la cadena de respuestas (References): se busca en la bandeja,
  en enviados y en el archivo.
- Los filtros no existen en IMAP: las herramientas de filtros lo dicen.

Los ids son base64url de la carpeta, la validez de la carpeta (UIDVALIDITY) y el UID: no hace falta
guardar nada entre turnos, y si la carpeta cambió de validez el id viejo no apunta a otro correo.

Nada borra para siempre: mover usa MOVE, o COPY + UID EXPUNGE sólo de ese correo (UIDPLUS); sin
ninguno de los dos no se mueve. El único borrado es el del borrador que se reemplaza o se manda.
Mandar es un solo intento por SMTP; si se corta después de entregar el texto, es `SendOutcomeUnknown`.
"""

from __future__ import annotations

import base64
import binascii
import contextlib
import email
import email.policy
import imaplib
import logging
import re
import smtplib
import time
from collections.abc import Callable, Iterator, Sequence
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage, Message
from email.utils import format_datetime, getaddresses, make_msgid
from typing import Any

from . import gmail as _g
from .gmail_send import _mismo_borrador
from .gmail_text import attachments, message_body, reply_headers, tiene_formato_propio
from .imap_cuentas import ENTRADA_RECHAZADA, BovedaImap, CuentaImap, CuentaInvalida, abrir_imap, abrir_smtp
from .mailbox import MailError, SendOutcomeUnknown

logger = logging.getLogger(__name__)

_SIN_SERVIDOR = "No se pudo hablar con el servidor de correo. Probá de nuevo en un rato."
_RESPUESTA_RARA = "El servidor de correo mandó una respuesta que no se entiende. Probá de nuevo."
_NO_ESTA = "Ese correo ya no está donde estaba: buscalo de nuevo."
_SIN_FILTROS = "Esta cuenta no es de Gmail: los filtros no existen por IMAP. Ordená los correos con las carpetas."
_SIN_MOVER = "El servidor de esta cuenta no sabe mover correos sin borrarlos: no se movió nada."
_SIN_IMPORTANTE = "Esta cuenta no tiene «importante»: probá con destacado."
_RECONECTAR = "El servidor de correo rechazó la contraseña: hay que conectar la cuenta de nuevo en Conexiones."
_RESULTADO_INCIERTO = "No se sabe si el correo salió: mirá la carpeta de enviados antes de hacer nada más."
_BORRADOR_CON_FORMATO = (
    "Este borrador tiene adjuntos o un formato (HTML) que el bot no puede editar sin perderlos: editalo en tu correo."
)
_BORRADOR_CON_COPIA_OCULTA = "Este borrador tiene copia oculta: no se puede proponer sin mostrar a quién va."
_BORRADOR_CAMBIO = "El borrador cambió desde que lo propusiste: pedí una propuesta nueva con lo que tiene ahora."
_LIMITE_MAX = 50
_TOPE_RESUMEN = 256 * 1024
#: Un correo más grande que esto no se trae entero: ni para leerlo ni dentro de un hilo.
_TOPE_CORREO = 30 * 1024 * 1024
_PREFIJO_CARPETA = "Label_"
_MAX_HILO = 20
_MAX_CARPETAS = 200
_LOTE = 200
#: Los nombres que se prueban si el servidor no marca sus carpetas especiales (RFC 6154).
_NOMBRES = {
    "\\Drafts": ("Drafts", "Borradores", "INBOX.Drafts", "Draft"),
    "\\Sent": ("Sent", "Enviados", "Sent Messages", "Sent Items", "INBOX.Sent"),
    "\\Trash": ("Trash", "Papelera", "Deleted Messages", "Deleted Items", "INBOX.Trash", "Bin"),
    "\\Archive": ("Archive", "Archivo", "INBOX.Archive"),
    "\\Junk": ("Junk", "Spam", "Correo no deseado", "Bulk Mail", "INBOX.Junk"),
}
_ETIQUETAS_SISTEMA = ("INBOX", "UNREAD", "STARRED", "TRASH", "SPAM")
_LIST = re.compile(rb'\((?P<flags>[^)]*)\) (?:"(?:[^"\\]|\\.)*"|NIL) (?P<name>.+)$')
_FETCH_UID = re.compile(rb"UID (\d+)")
_FETCH_FLAGS = re.compile(rb"FLAGS \(([^)]*)\)")
_FETCH_SIZE = re.compile(rb"RFC822\.SIZE (\d+)")
_APPENDUID = re.compile(rb"APPENDUID (\d+) (\d+)")
_TERMINO = re.compile(r'(-?)(?:(\w+):)?("(?:[^"\\]|\\.)*"|\S+)')
_DIAS = re.compile(r"(\d{1,4})([dmy])")


# --- nombres de carpeta: UTF-7 modificado (RFC 3501 §5.1.3) ---------------------------------------


def _a_utf7(nombre: str) -> str:
    salida, pendiente = [], []

    def vaciar() -> None:
        if pendiente:
            crudo = "".join(pendiente).encode("utf-16-be")
            salida.append("&" + base64.b64encode(crudo).decode().rstrip("=").replace("/", ",") + "-")
            pendiente.clear()

    for c in nombre:
        if 0x20 <= ord(c) <= 0x7E:
            vaciar()
            salida.append("&-" if c == "&" else c)
        else:
            pendiente.append(c)
    vaciar()
    return "".join(salida)


def _de_utf7(nombre: str) -> str:
    def decodificar(m: re.Match[str]) -> str:
        cuerpo = m.group(1)
        if not cuerpo:
            return "&"
        crudo = cuerpo.replace(",", "/")
        try:
            return base64.b64decode(crudo + "=" * (-len(crudo) % 4), validate=True).decode("utf-16-be")
        except (ValueError, binascii.Error, UnicodeDecodeError):
            # Un nombre mal codificado por el servidor queda como vino, en vez de tirar abajo la lista.
            return m.group(0)

    return re.sub(r"&([^-]*)-", decodificar, nombre)


def _comillas(texto: str) -> str:
    return '"' + texto.replace("\\", "\\\\").replace('"', '\\"') + '"'


# --- ids ---------------------------------------------------------------------------------------------


def _b64(texto: str) -> str:
    return base64.urlsafe_b64encode(texto.encode()).decode().rstrip("=")


def _de_b64(valor: str) -> str:
    return base64.urlsafe_b64decode(valor + "=" * (-len(valor) % 4)).decode()


def _id_mensaje(carpeta: str, validez: int, uid: int) -> str:
    valor = "m" + _b64(f"{carpeta}\n{validez}\n{uid}")
    if len(valor) > 128:
        raise MailError("El nombre de la carpeta es demasiado largo para trabajar con sus correos.")
    return valor


def _leer_id(valor: Any, nombre: str = "id del correo") -> tuple[str, int, int]:
    if not isinstance(valor, str) or not valor.startswith("m") or not _g._ID.fullmatch(valor):
        raise MailError(f"El {nombre} no es válido.")
    try:
        carpeta, validez, uid = _de_b64(valor[1:]).split("\n")
        return carpeta, int(validez), int(uid)
    except (ValueError, binascii.Error, UnicodeDecodeError):
        raise MailError(f"El {nombre} no es válido.") from None


def _id_hilo(raiz: str | None, mensaje: str) -> str:
    if raiz:
        valor = "t" + _b64(raiz)
        if len(valor) <= 128:
            return valor
    return mensaje


def _id_carpeta(carpeta: str) -> str:
    # «Label_» como las etiquetas de usuario de Gmail: las herramientas de los bots las reconocen por eso.
    return _PREFIJO_CARPETA + _b64(carpeta)


# --- de un correo crudo al formato de Gmail, para reutilizar `gmail_text` ----------------------------


def _parsear(raw: bytes) -> Message:
    return email.message_from_bytes(raw, policy=email.policy.default)


def _cabeceras_crudas(parte: Message) -> list[dict[str, str]]:
    salida = []
    for nombre, valor in parte.items():
        try:
            texto = str(valor)
        except (ValueError, TypeError, LookupError):
            texto = ""
        salida.append({"name": nombre, "value": " ".join(texto.split())})
    return salida


def _payload(parte: Message, ruta: str = "") -> dict[str, Any]:
    """La forma de un `payload` de la API de Gmail: así `message_body` y `attachments` sirven igual."""
    datos: dict[str, Any] = {
        "mimeType": parte.get_content_type(),
        "filename": parte.get_filename() or "",
        "headers": _cabeceras_crudas(parte),
    }
    if parte.is_multipart():
        datos["body"] = {"size": 0}
        datos["parts"] = [
            _payload(sub, f"{ruta}-{i}" if ruta else str(i))
            for i, sub in enumerate(parte.iter_parts() if hasattr(parte, "iter_parts") else parte.get_payload())
        ]
        return datos
    contenido = parte.get_payload(decode=True) or b""
    es_adjunto = bool(datos["filename"]) or parte.get_content_disposition() == "attachment"
    if es_adjunto:
        datos["body"] = {"attachmentId": "p" + (ruta or "0"), "size": len(contenido)}
    else:
        datos["body"] = {"data": base64.urlsafe_b64encode(contenido).decode(), "size": len(contenido)}
    return datos


def _parte(parte: Message, ruta: str) -> Message:
    actual = parte
    for paso in ruta.split("-") if ruta and ruta != "0" else []:
        if not actual.is_multipart():
            raise MailError("Ese adjunto no está en el correo.")
        subpartes = list(actual.iter_parts()) if hasattr(actual, "iter_parts") else actual.get_payload()
        indice = int(paso)
        if not 0 <= indice < len(subpartes):
            raise MailError("Ese adjunto no está en el correo.")
        actual = subpartes[indice]
    return actual


def _cab(payload: dict[str, Any]) -> dict[str, str]:
    return _g._cabeceras(payload)


def _raiz(cab: dict[str, str]) -> str | None:
    """El primer Message-ID de la cadena: el del correo que empezó el hilo."""
    for clave in ("references", "in-reply-to", "message-id"):
        ids = re.findall(r"<[^<>\s]+>", cab.get(clave, ""))
        if ids:
            return ids[0]
    return None


def _snippet(payload: dict[str, Any]) -> str:
    return " ".join(message_body(payload).split())[:200]


def _fecha(valor: str) -> str:
    """La fecha de búsqueda de Gmail (2024/01/31) al formato de IMAP (31-Jan-2024)."""
    try:
        dia = datetime.strptime(valor.replace("-", "/"), "%Y/%m/%d")
    except ValueError:
        raise MailError("Las fechas de la búsqueda van como 2024/01/31.") from None
    return dia.strftime("%d-%b-%Y")


def _hace(valor: str) -> str:
    m = _DIAS.fullmatch(valor)
    if not m:
        raise MailError("newer_than y older_than van como 7d, 2m o 1y.")
    n, unidad = int(m.group(1)), m.group(2)
    dias = n * {"d": 1, "m": 30, "y": 365}[unidad]
    try:
        return (datetime.now(UTC) - timedelta(days=dias)).strftime("%d-%b-%Y")
    except OverflowError:
        raise MailError("Esa fecha queda fuera de lo que se puede buscar: probá con menos años.") from None


class ImapMailBox:
    """El buzón de una cuenta IMAP/SMTP conectada. Implementa `MailBox`.

    Abre una conexión por operación: así no queda ninguna colgada entre turnos y se puede usar desde
    varios hilos. `boveda`, si llega, se usa para marcar la cuenta como "reconnect" cuando el servidor
    rechaza la contraseña.
    """

    def __init__(
        self,
        cuenta: CuentaImap,
        *,
        boveda: BovedaImap | None = None,
        ahora: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._cuenta = cuenta
        self._boveda = boveda
        self._ahora = ahora

    # --- conexión ---------------------------------------------------------------------------------

    @contextlib.contextmanager
    def _imap(self) -> Iterator[imaplib.IMAP4]:
        try:
            conexion = abrir_imap(self._cuenta)
        except CuentaInvalida as exc:
            if str(exc) == ENTRADA_RECHAZADA:
                self._marcar_reconectar()
                raise MailError(_RECONECTAR) from None
            raise MailError(_SIN_SERVIDOR) from None
        try:
            yield conexion
        except (imaplib.IMAP4.abort, OSError) as exc:
            logger.warning("correo IMAP: se cortó la conexión (%s)", type(exc).__name__)
            raise MailError(_SIN_SERVIDOR) from None
        except imaplib.IMAP4.error as exc:
            logger.warning("correo IMAP: el servidor no aceptó un pedido (%s)", type(exc).__name__)
            raise MailError(_RESPUESTA_RARA) from None
        finally:
            with contextlib.suppress(OSError, imaplib.IMAP4.error):
                conexion.logout()

    def _marcar_reconectar(self) -> None:
        if self._boveda is None:
            return
        try:
            self._boveda._vault.set_status(self._cuenta.email, "reconnect")
        except (KeyError, OSError, ValueError) as exc:
            logger.warning("correo IMAP: no se pudo marcar la cuenta para reconectar (%s)", type(exc).__name__)

    def _capacidades(self, c: imaplib.IMAP4) -> set[str]:
        return {str(x).upper() for x in c.capabilities}

    def _carpetas(self, c: imaplib.IMAP4) -> dict[str, tuple[str, ...]]:
        """Nombre (decodificado) → atributos, de LIST."""
        estado, datos = c.list()
        if estado != "OK":
            raise MailError(_RESPUESTA_RARA)
        carpetas: dict[str, tuple[str, ...]] = {}
        for linea in datos[:_MAX_CARPETAS]:
            if not isinstance(linea, bytes):
                continue
            m = _LIST.match(linea)
            if not m:
                continue
            crudo = m.group("name").decode(errors="replace").strip()
            if crudo.startswith('"') and crudo.endswith('"'):
                crudo = crudo[1:-1].replace('\\"', '"').replace("\\\\", "\\")
            atributos = tuple(m.group("flags").decode(errors="replace").split())
            if "\\Noselect" in atributos or "\\NonExistent" in atributos:
                continue
            carpetas[_de_utf7(crudo)] = atributos
        return carpetas

    def _especial(self, carpetas: dict[str, tuple[str, ...]], uso: str) -> str | None:
        for nombre, atributos in carpetas.items():
            if uso in atributos:
                return nombre
        minusculas = {n.lower(): n for n in carpetas}
        for candidato in _NOMBRES[uso]:
            if candidato.lower() in minusculas:
                return minusculas[candidato.lower()]
        return None

    def _abrir(self, c: imaplib.IMAP4, carpeta: str, *, escribir: bool = False) -> int:
        """Elige la carpeta y devuelve su UIDVALIDITY. EXAMINE si sólo se lee: así nada se marca leído."""
        estado, _ = c.select(_comillas(_a_utf7(carpeta)), readonly=not escribir)
        if estado != "OK":
            raise MailError(f"La carpeta {carpeta} no existe en esta cuenta.")
        validez = c.response("UIDVALIDITY")[1]
        try:
            return int(validez[0])
        except (TypeError, ValueError, IndexError):
            raise MailError(_RESPUESTA_RARA) from None

    def _en(self, c: imaplib.IMAP4, mensaje_id: str, *, escribir: bool = False) -> tuple[str, int]:
        carpeta, validez, uid = _leer_id(mensaje_id)
        if self._abrir(c, carpeta, escribir=escribir) != validez:
            raise MailError(_NO_ESTA)
        return carpeta, uid

    def _uid(self, c: imaplib.IMAP4, *args: str) -> list[Any]:
        estado, datos = c.uid(*args)
        if estado != "OK":
            raise MailError(_RESPUESTA_RARA)
        return datos

    def _buscar_uids(self, c: imaplib.IMAP4, criterios: list[str], utf8: list[tuple[str, str]]) -> list[int]:
        """UIDs que cumplen todo. Cada término con acentos va en su propia búsqueda (un literal por
        comando, como manda `imaplib`) y se cruzan los resultados."""
        conjuntos: list[set[int]] = []
        if criterios or not utf8:
            conjuntos.append(self._uids_de(self._uid(c, "SEARCH", *(criterios or ["ALL"]))))
        for clave, valor in utf8:
            c.literal = valor.encode("utf-8")
            conjuntos.append(self._uids_de(self._uid(c, "SEARCH", "CHARSET", "UTF-8", clave)))
        return sorted(set.intersection(*conjuntos), reverse=True) if conjuntos else []

    @staticmethod
    def _uids_de(datos: list[Any]) -> set[int]:
        return {int(x) for linea in datos if isinstance(linea, bytes) for x in linea.split() if x.isdigit()}

    def _traer(self, c: imaplib.IMAP4, uids: Sequence[int], items: str) -> dict[int, tuple[set[str], int, bytes]]:
        """UID → (marcas, tamaño, bytes) de un FETCH. Los bytes son lo que pidió `items`, o vacío."""
        if not uids:
            return {}
        datos = self._uid(c, "FETCH", ",".join(map(str, uids)), items)
        salida: dict[int, tuple[set[str], int, bytes]] = {}
        for item in datos:
            cabeza, cuerpo = (item[0], item[1]) if isinstance(item, tuple) else (item, b"")
            if not isinstance(cabeza, bytes):
                continue
            m = _FETCH_UID.search(cabeza)
            if not m:
                continue
            marcas = _FETCH_FLAGS.search(cabeza)
            tam = _FETCH_SIZE.search(cabeza)
            salida[int(m.group(1))] = (
                set(marcas.group(1).decode().split()) if marcas else set(),
                int(tam.group(1)) if tam else 0,
                cuerpo if isinstance(cuerpo, bytes) else b"",
            )
        return salida

    def _crudo(self, c: imaplib.IMAP4, uid: int) -> tuple[set[str], bytes]:
        tamano = self._traer(c, [uid], "(UID RFC822.SIZE)")
        if uid not in tamano:
            raise MailError(_NO_ESTA)
        if tamano[uid][1] > _TOPE_CORREO:
            raise MailError("Ese correo pesa más de 30 MB: abrilo en tu programa de correo.")
        datos = self._traer(c, [uid], "(UID FLAGS BODY.PEEK[])")
        if uid not in datos:
            raise MailError(_NO_ESTA)
        marcas, _, crudo = datos[uid]
        return marcas, crudo

    def _etiquetas(self, carpeta: str, marcas: set[str], especiales: dict[str, str | None]) -> list[str]:
        etiquetas = []
        if carpeta.upper() == "INBOX":
            etiquetas.append("INBOX")
        elif carpeta == especiales.get("\\Trash"):
            etiquetas.append("TRASH")
        elif carpeta == especiales.get("\\Junk"):
            etiquetas.append("SPAM")
        elif carpeta not in especiales.values():
            etiquetas.append(_id_carpeta(carpeta))
        if "\\Seen" not in marcas:
            etiquetas.append("UNREAD")
        if "\\Flagged" in marcas:
            etiquetas.append("STARRED")
        return etiquetas

    def _especiales(self, c: imaplib.IMAP4) -> tuple[dict[str, tuple[str, ...]], dict[str, str | None]]:
        carpetas = self._carpetas(c)
        return carpetas, {uso: self._especial(carpetas, uso) for uso in _NOMBRES}

    def _completo(
        self, carpeta: str, validez: int, uid: int, marcas: set[str], crudo: bytes, especiales: dict[str, str | None]
    ) -> dict[str, Any]:
        payload = _payload(_parsear(crudo))
        cab = _cab(payload)
        ident = _id_mensaje(carpeta, validez, uid)
        return {
            "id": ident,
            "thread_id": _id_hilo(_raiz(cab), ident),
            "from": cab.get("from", ""),
            "subject": cab.get("subject", ""),
            "date": cab.get("date", ""),
            "snippet": _snippet(payload),
            "unread": "\\Seen" not in marcas,
            "to": cab.get("to", ""),
            "cc": cab.get("cc", ""),
            "body": message_body(payload),
            "labels": self._etiquetas(carpeta, marcas, especiales),
            "attachments": attachments(payload),
        }

    # --- leer -------------------------------------------------------------------------------------

    def search(self, query: str, limit: int, page_token: str | None = None) -> dict[str, Any]:
        _g._texto(query, "texto de búsqueda", obligatorio=False)
        tope = _g._limite(limit)
        inicio = 0
        if page_token is not None:
            if not re.fullmatch(r"o\d{1,6}", page_token or ""):
                raise MailError("La página de la búsqueda no es válida.")
            inicio = int(page_token[1:])
        carpeta_pedida, criterios, utf8 = self._traducir(query)
        with self._imap() as c:
            carpetas, especiales = self._especiales(c)
            carpeta = self._resolver_carpeta(carpeta_pedida, carpetas, especiales)
            validez = self._abrir(c, carpeta)
            uids = self._buscar_uids(c, criterios, utf8)
            pagina = uids[inicio : inicio + tope]
            tamanos = self._traer(c, pagina, "(UID FLAGS RFC822.SIZE)")
            chicos = [u for u in pagina if tamanos.get(u, (set(), 0, b""))[1] <= _TOPE_RESUMEN]
            grandes = [u for u in pagina if u not in chicos]
            cuerpos = self._traer(c, chicos, "(UID FLAGS BODY.PEEK[])") | self._traer(
                c, grandes, "(UID FLAGS BODY.PEEK[HEADER])"
            )
        resultados = []
        for uid in pagina:
            if uid not in cuerpos:
                continue
            marcas, _, crudo = cuerpos[uid]
            completo = self._completo(carpeta, validez, uid, marcas, crudo, especiales)
            resultados.append(
                {k: completo[k] for k in ("id", "thread_id", "from", "subject", "date", "snippet", "unread")}
            )
        siguiente = inicio + tope
        return {"results": resultados, "next_page": f"o{siguiente}" if siguiente < len(uids) else None}

    def _traducir(self, query: str) -> tuple[str, list[str], list[tuple[str, str]]]:
        """La sintaxis de búsqueda de Gmail que se entiende, a criterios de IMAP.

        Devuelve la carpeta (por `in:` o `label:`), los criterios ASCII y los términos con acentos.
        """
        carpeta = "INBOX"
        criterios: list[str] = []
        utf8: list[tuple[str, str]] = []
        for negado, campo, valor in _TERMINO.findall(query or ""):
            valor = (
                valor[1:-1].replace('\\"', '"')
                if valor.startswith('"') and valor.endswith('"') and len(valor) > 1
                else valor
            )
            campo = campo.lower()
            if campo in ("in", "label") and not negado:
                carpeta = valor
                continue
            if campo == "is":
                criterio = {"unread": ["UNSEEN"], "read": ["SEEN"], "starred": ["FLAGGED"]}.get(valor.lower())
                if criterio is None:
                    raise MailError("Por IMAP se entiende is:unread, is:read e is:starred.")
            elif campo in ("after", "since"):
                criterio = ["SINCE", _fecha(valor)]
            elif campo == "before":
                criterio = ["BEFORE", _fecha(valor)]
            elif campo == "newer_than":
                criterio = ["SINCE", _hace(valor)]
            elif campo == "older_than":
                criterio = ["BEFORE", _hace(valor)]
            elif campo in ("from", "to", "cc", "subject"):
                criterio = [campo.upper(), valor]
            elif campo in ("", "has") or not campo:
                if campo == "has":
                    raise MailError("Por IMAP no se puede buscar por adjuntos: buscá por remitente o asunto.")
                criterio = ["TEXT", valor]
            else:
                criterio = ["TEXT", f"{campo}:{valor}"]
            if len(criterio) == 2 and not criterio[1].isascii():
                if negado:
                    raise MailError("Por IMAP no se puede excluir un texto con acentos.")
                utf8.append((criterio[0], criterio[1]))
                continue
            partes = [criterio[0]] + [_comillas(x) for x in criterio[1:]]
            criterios.extend(["NOT", *partes] if negado else partes)
        return carpeta, criterios, utf8

    def _resolver_carpeta(
        self, pedida: str, carpetas: dict[str, tuple[str, ...]], especiales: dict[str, str | None]
    ) -> str:
        alias = {
            "inbox": "INBOX",
            "sent": especiales["\\Sent"],
            "drafts": especiales["\\Drafts"],
            "draft": especiales["\\Drafts"],
            "trash": especiales["\\Trash"],
            "spam": especiales["\\Junk"],
            "archive": especiales["\\Archive"],
        }
        if pedida.lower() in alias:
            nombre = alias[pedida.lower()]
            if nombre is None:
                raise MailError(f"Esta cuenta no tiene la carpeta {pedida}.")
            return nombre
        if pedida.startswith(_PREFIJO_CARPETA) and pedida[len(_PREFIJO_CARPETA) :]:
            with contextlib.suppress(ValueError, binascii.Error, UnicodeDecodeError):
                decodificada = _de_b64(pedida[len(_PREFIJO_CARPETA) :])
                if decodificada in carpetas:
                    return decodificada
        exacta = {n.lower(): n for n in carpetas}.get(pedida.lower())
        if exacta is None:
            raise MailError(f"La carpeta {pedida} no existe en esta cuenta.")
        return exacta

    def read_message(self, message_id: str) -> dict[str, Any]:
        with self._imap() as c:
            _, especiales = self._especiales(c)
            carpeta, uid = self._en(c, message_id)
            validez = _leer_id(message_id)[1]
            marcas, crudo = self._crudo(c, uid)
        return self._completo(carpeta, validez, uid, marcas, crudo, especiales)

    def read_thread(self, thread_id: str) -> list[dict[str, Any]]:
        if isinstance(thread_id, str) and thread_id.startswith("m"):
            return [self.read_message(thread_id)]
        if not isinstance(thread_id, str) or not thread_id.startswith("t") or not _g._ID.fullmatch(thread_id):
            raise MailError("El id del hilo no es válido.")
        try:
            raiz = _de_b64(thread_id[1:])
        except (ValueError, binascii.Error, UnicodeDecodeError):
            raise MailError("El id del hilo no es válido.") from None
        if not raiz.isascii() or any(c in raiz for c in '"\\\r\n'):
            raise MailError("El id del hilo no es válido.")
        correos: list[dict[str, Any]] = []
        with self._imap() as c:
            carpetas, especiales = self._especiales(c)
            for carpeta in dict.fromkeys(x for x in ("INBOX", especiales["\\Sent"], especiales["\\Archive"]) if x):
                validez = self._abrir(c, carpeta)
                criterio = ["OR", "HEADER", "Message-ID", _comillas(raiz), "HEADER", "References", _comillas(raiz)]
                uids = sorted(self._buscar_uids(c, criterio, []))[:_MAX_HILO]
                # Los gigantes van sólo con sus cabeceras: un hilo no carga 20 correos de cientos de MB.
                tamanos = self._traer(c, uids, "(UID RFC822.SIZE)")
                chicos = [u for u in uids if tamanos.get(u, (set(), 0, b""))[1] <= _TOPE_CORREO]
                grandes = [u for u in uids if u not in chicos]
                traidos = self._traer(c, chicos, "(UID FLAGS BODY.PEEK[])") | self._traer(
                    c, grandes, "(UID FLAGS BODY.PEEK[HEADER])"
                )
                for uid, (marcas, _, crudo) in traidos.items():
                    correos.append(self._completo(carpeta, validez, uid, marcas, crudo, especiales))
        correos.sort(key=lambda correo: _orden_fecha(correo.get("date", "")))
        return correos[:_MAX_HILO]

    def read_attachment(self, message_id: str, attachment_id: str) -> bytes:
        if not isinstance(attachment_id, str) or not re.fullmatch(r"p\d{1,3}(-\d{1,3}){0,9}", attachment_id):
            raise MailError("El id del adjunto no es válido.")
        with self._imap() as c:
            _, uid = self._en(c, message_id)
            _, crudo = self._crudo(c, uid)
        parte = _parte(_parsear(crudo), attachment_id[1:])
        return parte.get_payload(decode=True) or b""

    # --- carpetas y marcas ------------------------------------------------------------------------

    def labels(self) -> list[dict[str, Any]]:
        with self._imap() as c:
            carpetas, especiales = self._especiales(c)
        sistema = [{"id": e, "name": e, "type": "system"} for e in _ETIQUETAS_SISTEMA]
        propias = [
            {"id": _id_carpeta(n), "name": n, "type": "user"}
            for n in carpetas
            if n.upper() != "INBOX" and n not in especiales.values()
        ]
        return sistema + propias

    def create_label(self, name: str) -> dict[str, Any]:
        nombre = _g._texto(name, "nombre de la etiqueta")
        if len(nombre) > 80 or any(c in nombre for c in '"\\*%'):
            raise MailError("Ese nombre de carpeta no sirve: sin comillas, barras invertidas, * ni %.")
        with self._imap() as c:
            estado, _ = c.create(_comillas(_a_utf7(nombre)))
            if estado != "OK":
                raise MailError("El servidor no dejó crear la carpeta: quizás ya existe.")
        return {"id": _id_carpeta(nombre), "name": nombre, "type": "user"}

    def organize(self, ids: Sequence[str], add: Sequence[str], remove: Sequence[str]) -> int:
        """Primero las marcas (leído, destacado) y después, si hace falta, mueve. Un correo, un destino."""
        agregar, quitar = list(add), list(remove)
        if not agregar and not quitar:
            raise MailError("Hay que decir qué etiquetas agregar o quitar.")
        if "IMPORTANT" in agregar or "IMPORTANT" in quitar:
            raise MailError(_SIN_IMPORTANTE)
        lista = [_leer_id(i) for i in ids]
        tocados = 0
        with self._imap() as c:
            carpetas, especiales = self._especiales(c)
            por_carpeta: dict[tuple[str, int], list[int]] = {}
            for carpeta, validez, uid in lista:
                por_carpeta.setdefault((carpeta, validez), []).append(uid)
            for (carpeta, validez), uids in por_carpeta.items():
                if self._abrir(c, carpeta, escribir=True) != validez:
                    raise MailError(_NO_ESTA)
                conjunto = ",".join(map(str, uids))
                for etiqueta, marca, poner in (("UNREAD", "\\Seen", False), ("STARRED", "\\Flagged", True)):
                    if etiqueta in agregar:
                        self._uid(c, "STORE", conjunto, "+FLAGS.SILENT" if poner else "-FLAGS.SILENT", f"({marca})")
                    if etiqueta in quitar:
                        self._uid(c, "STORE", conjunto, "-FLAGS.SILENT" if poner else "+FLAGS.SILENT", f"({marca})")
                destino = self._destino(carpeta, agregar, quitar, carpetas, especiales)
                if destino is not None and destino != carpeta:
                    for inicio in range(0, len(uids), _LOTE):
                        self._mover(c, uids[inicio : inicio + _LOTE], destino)
                tocados += len(uids)
        return tocados

    def _destino(
        self,
        carpeta: str,
        agregar: list[str],
        quitar: list[str],
        carpetas: dict[str, tuple[str, ...]],
        especiales: dict[str, str | None],
    ) -> str | None:
        destinos: list[str] = []
        for etiqueta in agregar:
            if etiqueta in ("UNREAD", "STARRED"):
                continue
            if etiqueta == "INBOX":
                destinos.append("INBOX")
            elif etiqueta == "TRASH":
                destinos.append(self._requerir(especiales["\\Trash"], "papelera"))
            elif etiqueta == "SPAM":
                raise MailError("Los bots no mandan correos a spam.")
            else:
                destinos.append(self._resolver_carpeta(etiqueta, carpetas, especiales))
        for etiqueta in quitar:
            if etiqueta in ("UNREAD", "STARRED"):
                continue
            # Quitar una etiqueta sólo mueve si el correo está en esa carpeta: «sacar de la papelera» no
            # saca de la bandeja a un correo que estaba en otra carpeta.
            if etiqueta == "INBOX" and carpeta.upper() == "INBOX":
                destinos.append(self._requerir(especiales["\\Archive"], "archivo"))
            elif (
                (etiqueta == "TRASH" and carpeta == especiales["\\Trash"])
                or (etiqueta == "SPAM" and carpeta == especiales["\\Junk"])
                or (
                    etiqueta.startswith(_PREFIJO_CARPETA)
                    and self._resolver_carpeta(etiqueta, carpetas, especiales) == carpeta
                )
            ):
                destinos.append("INBOX")
        destinos = list(dict.fromkeys(destinos))
        if len(destinos) > 1:
            raise MailError("Por IMAP un correo vive en una sola carpeta: elegí un solo destino.")
        return destinos[0] if destinos else None

    @staticmethod
    def _requerir(carpeta: str | None, que: str) -> str:
        if carpeta is None:
            raise MailError(f"Esta cuenta no tiene carpeta de {que}.")
        return carpeta

    def _mover(self, c: imaplib.IMAP4, uids: Sequence[int], destino: str) -> None:
        conjunto = ",".join(map(str, uids))
        caps = self._capacidades(c)
        if "MOVE" in caps:
            self._uid(c, "MOVE", conjunto, _comillas(_a_utf7(destino)))
            return
        if "UIDPLUS" not in caps:
            raise MailError(_SIN_MOVER)
        # Copiar y borrar SÓLO estos UIDs: un EXPUNGE suelto borraría otros correos marcados.
        self._uid(c, "COPY", conjunto, _comillas(_a_utf7(destino)))
        self._uid(c, "STORE", conjunto, "+FLAGS.SILENT", "(\\Deleted)")
        self._uid(c, "EXPUNGE", conjunto)

    def _borrar_uno(self, c: imaplib.IMAP4, uid: int) -> None:
        """Borra un único correo (un borrador reemplazado o mandado). Sin UIDPLUS no se borra nada."""
        if "UIDPLUS" not in self._capacidades(c):
            raise MailError(_SIN_MOVER)
        self._uid(c, "STORE", str(uid), "+FLAGS.SILENT", "(\\Deleted)")
        self._uid(c, "EXPUNGE", str(uid))

    # --- borradores ---------------------------------------------------------------------------------

    def drafts(self, limit: int) -> list[dict[str, Any]]:
        tope = _g._limite(limit)
        with self._imap() as c:
            _, especiales = self._especiales(c)
            carpeta = self._requerir(especiales["\\Drafts"], "borradores")
            validez = self._abrir(c, carpeta)
            uids = self._buscar_uids(c, ["ALL"], [])[:tope]
            datos = self._traer(c, uids, "(UID FLAGS BODY.PEEK[])")
        resultado = []
        for uid in uids:
            if uid not in datos:
                continue
            marcas, _, crudo = datos[uid]
            correo = self._completo(carpeta, validez, uid, marcas, crudo, especiales)
            resultado.append(
                {
                    "id": correo["id"],
                    "message_id": correo["id"],
                    "thread_id": correo["thread_id"],
                    "to": correo["to"],
                    "subject": correo["subject"],
                    "snippet": correo["snippet"],
                }
            )
        return resultado

    def _armar(
        self,
        to: str,
        subject: str,
        body: str,
        cc: Sequence[str],
        cabeceras_hilo: dict[str, str],
        cco: Sequence[str] = (),
    ) -> EmailMessage:
        para = _g._direcciones([to], obligatorio=True)
        copia = _g._direcciones(list(cc), obligatorio=False)
        oculta = _g._direcciones(list(cco), obligatorio=False)
        asunto = _g._texto(subject, "asunto", obligatorio=False)
        if not isinstance(body, str):
            raise MailError("El cuerpo del correo tiene que ser texto.")
        try:
            mensaje = EmailMessage()
            mensaje["From"] = self._cuenta.email
            mensaje["To"] = para
            if copia:
                mensaje["Cc"] = copia
            if oculta:
                mensaje["Bcc"] = oculta
            mensaje["Subject"] = asunto
            mensaje["Date"] = format_datetime(self._ahora())
            mensaje["Message-ID"] = make_msgid(domain=self._cuenta.email.rpartition("@")[2])
            for nombre, valor in cabeceras_hilo.items():
                mensaje[nombre] = _g._texto(valor, "cabecera de respuesta", articulo="la")
            mensaje.set_content(body)
        except ValueError:
            raise MailError(_g._NO_CODIFICA) from None
        return mensaje

    def _cabeceras_respuesta(self, reply_to_message_id: str | None) -> dict[str, str]:
        if not reply_to_message_id:
            return {}
        contexto = self.reply_context(reply_to_message_id)
        return reply_headers({"message_id": contexto["in_reply_to"], "references": contexto["references"]})

    def _guardar(self, c: imaplib.IMAP4, carpeta: str, mensaje: EmailMessage, marcas: str) -> str:
        """APPEND a la carpeta. Devuelve el id del correo guardado."""
        crudo = mensaje.as_bytes(policy=email.policy.SMTP)
        estado, datos = c.append(_comillas(_a_utf7(carpeta)), marcas, imaplib.Time2Internaldate(time.time()), crudo)
        if estado != "OK":
            raise MailError("El servidor no dejó guardar el correo.")
        m = _APPENDUID.search(b" ".join(x for x in datos if isinstance(x, bytes)))
        if m:
            return _id_mensaje(carpeta, int(m.group(1)), int(m.group(2)))
        validez = self._abrir(c, carpeta)
        uids = self._buscar_uids(c, ["HEADER", "Message-ID", _comillas(str(mensaje["Message-ID"]))], [])
        if not uids:
            raise MailError(_RESPUESTA_RARA)
        return _id_mensaje(carpeta, validez, uids[0])

    def create_draft(
        self,
        to: str,
        subject: str,
        body: str,
        cc: Sequence[str] = (),
        thread_id: str | None = None,
        reply_to_message_id: str | None = None,
    ) -> dict[str, Any]:
        cabeceras = self._cabeceras_respuesta(reply_to_message_id)
        mensaje = self._armar(to, subject, body, cc, cabeceras)
        with self._imap() as c:
            _, especiales = self._especiales(c)
            carpeta = self._requerir(especiales["\\Drafts"], "borradores")
            ident = self._guardar(c, carpeta, mensaje, "(\\Draft \\Seen)")
        raiz = _raiz({k.lower(): str(v) for k, v in mensaje.items()})
        return {"id": ident, "message_id": ident, "thread_id": _id_hilo(raiz, ident)}

    def _leer_borrador(self, draft_id: str) -> tuple[dict[str, Any], dict[str, str], dict[str, str], int]:
        """El borrador como se propone, sus cabeceras de respuesta, todas sus cabeceras y su UID."""
        with self._imap() as c:
            _, especiales = self._especiales(c)
            carpeta, uid = self._en(c, draft_id)
            if carpeta != especiales["\\Drafts"]:
                raise MailError("Ese correo no es un borrador.")
            _, crudo = self._crudo(c, uid)
        payload = _payload(_parsear(crudo))
        if tiene_formato_propio(payload):
            raise MailError(_BORRADOR_CON_FORMATO)
        cab = _cab(payload)
        borrador = {
            "id": draft_id,
            "to": cab.get("to", ""),
            "cc": [cab["cc"]] if cab.get("cc") else [],
            "subject": cab.get("subject", ""),
            "body": message_body(payload),
            "thread_id": _id_hilo(_raiz(cab), draft_id),
        }
        respuesta = {
            nombre: valor
            for nombre, valor in (("In-Reply-To", cab.get("in-reply-to")), ("References", cab.get("references")))
            if valor
        }
        return borrador, respuesta, cab, uid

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
        """IMAP no edita: se guarda el borrador nuevo y recién entonces se borra el viejo. El id cambia."""
        actual, respuesta, cab, uid = self._leer_borrador(draft_id)
        cabeceras = self._cabeceras_respuesta(reply_to_message_id) if reply_to_message_id else respuesta
        mensaje = self._armar(
            to if to else actual["to"],
            subject if subject else actual["subject"],
            body if body else actual["body"],
            cc if cc is not None else actual["cc"],
            cabeceras,
            cco=[cab["bcc"]] if cab.get("bcc") else [],
        )
        carpeta = _leer_id(draft_id)[0]
        with self._imap() as c:
            if "UIDPLUS" not in self._capacidades(c):
                raise MailError(_SIN_MOVER)
            nuevo = self._guardar(c, carpeta, mensaje, "(\\Draft \\Seen)")
            if self._abrir(c, carpeta, escribir=True) == _leer_id(draft_id)[1]:
                self._borrar_uno(c, uid)
        raiz = _raiz({k.lower(): str(v) for k, v in mensaje.items()})
        return {"id": nuevo, "message_id": nuevo, "thread_id": _id_hilo(raiz, nuevo)}

    # --- filtros: no existen por IMAP -------------------------------------------------------------------

    def filters(self) -> list[dict[str, Any]]:
        raise MailError(_SIN_FILTROS)

    def create_filter(self, criteria: dict[str, Any], add: Sequence[str], remove: Sequence[str]) -> dict[str, Any]:
        raise MailError(_SIN_FILTROS)

    def delete_filter(self, filter_id: str) -> None:
        raise MailError(_SIN_FILTROS)

    # --- mandar -----------------------------------------------------------------------------------------

    def check_recipients(self, to: str, cc: Sequence[str] = ()) -> tuple[str, list[str]]:
        _g._direcciones([to], obligatorio=True)
        _g._direcciones(list(cc), obligatorio=False)
        para = ", ".join(direccion for _nombre, direccion in getaddresses([to]))
        copia = [direccion for valor in cc for _nombre, direccion in getaddresses([valor])]
        return para, copia

    def read_draft(self, draft_id: str) -> dict[str, Any]:
        borrador, _, cab, _ = self._leer_borrador(draft_id)
        if cab.get("bcc"):
            raise MailError(_BORRADOR_CON_COPIA_OCULTA)
        return borrador

    def reply_context(self, message_id: str) -> dict[str, Any]:
        with self._imap() as c:
            _, uid = self._en(c, message_id)
            datos = self._traer(c, [uid], "(UID FLAGS BODY.PEEK[HEADER])")
        if uid not in datos:
            raise MailError(_NO_ESTA)
        cab = _cab(_payload(_parsear(datos[uid][2])))
        return {
            "thread_id": _id_hilo(_raiz(cab), message_id),
            "in_reply_to": cab.get("message-id"),
            "references": cab.get("references"),
            "subject": cab.get("subject", ""),
        }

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
        if thread_id is not None and (not isinstance(thread_id, str) or not _g._ID.fullmatch(thread_id)):
            raise MailError("El id del hilo no es válido.")
        cabeceras = reply_headers({"message_id": in_reply_to, "references": references})
        return self._enviar(self._armar(to, subject, body, cc, cabeceras))

    def send_draft(self, draft_id: str, expected: dict[str, Any]) -> str:
        actual, respuesta, cab, uid = self._leer_borrador(draft_id)
        if cab.get("bcc"):
            raise MailError(_BORRADOR_CON_COPIA_OCULTA)
        if not _mismo_borrador(actual, expected):
            raise MailError(_BORRADOR_CAMBIO)
        enviado = self._enviar(
            self._armar(
                expected.get("to") or "",
                expected.get("subject") or "",
                expected.get("body") or "",
                list(expected.get("cc") or []),
                respuesta,
            )
        )
        self._limpiar_borrador(draft_id, expected)
        return enviado

    def _limpiar_borrador(self, draft_id: str, expected: dict[str, Any]) -> None:
        """Borra el borrador que acaba de salir, si sigue igual a lo aprobado. Un fallo no cambia el envío."""
        try:
            if _mismo_borrador(self.read_draft(draft_id), expected):
                carpeta, validez, uid = _leer_id(draft_id)
                with self._imap() as c:
                    misma = self._abrir(c, carpeta, escribir=True) == validez
                    if misma:
                        self._borrar_uno(c, uid)
        except Exception as exc:  # noqa: BLE001 - el correo ya salió: el fallo se registra sin contenido
            logger.warning("correo IMAP: no se pudo limpiar el borrador después de mandarlo (%s)", type(exc).__name__)

    def _enviar(self, mensaje: EmailMessage) -> str:
        """Un solo intento. Si falla antes de entregar el texto, no salió; si se corta durante, no se sabe."""
        # Una cabecera vacía en la lista hace que `getaddresses` (modo estricto) descarte todas.
        cabeceras = [str(mensaje[c]) for c in ("To", "Cc", "Bcc") if mensaje.get(c)]
        destinatarios = [d for _n, d in getaddresses(cabeceras) if d]
        if not destinatarios:
            raise MailError("Falta el destinatario.")
        del mensaje["Bcc"]
        try:
            conexion = abrir_smtp(self._cuenta)
        except CuentaInvalida as exc:
            raise MailError(str(exc)) from None
        crudo = mensaje.as_bytes(policy=email.policy.SMTP)
        try:
            try:
                codigo, _ = conexion.mail(self._cuenta.email)
                if codigo != 250:
                    raise MailError("El servidor de salida no aceptó el remitente: no salió nada.")
                for destino in destinatarios:
                    codigo, _ = conexion.rcpt(destino)
                    if codigo not in (250, 251):
                        raise MailError(f"El servidor de salida no aceptó a {destino}: no salió nada.")
            except (OSError, smtplib.SMTPException):
                raise MailError(_SIN_SERVIDOR) from None
            try:
                codigo, _ = conexion.data(crudo)
            except smtplib.SMTPResponseException:
                raise MailError("El servidor de salida rechazó el correo: no salió.") from None
            except (OSError, smtplib.SMTPException):
                raise SendOutcomeUnknown(_RESULTADO_INCIERTO) from None
            if codigo != 250:
                raise MailError("El servidor de salida rechazó el correo: no salió.")
        finally:
            with contextlib.suppress(OSError, smtplib.SMTPException):
                conexion.quit()
        return self._copia_en_enviados(mensaje)

    def _copia_en_enviados(self, mensaje: EmailMessage) -> str:
        """Guarda lo mandado en Enviados: por IMAP el servidor de salida no lo hace solo. Si falla, el
        correo igual salió."""
        try:
            with self._imap() as c:
                _, especiales = self._especiales(c)
                carpeta = especiales["\\Sent"]
                if carpeta is None:
                    return ""
                return self._guardar(c, carpeta, mensaje, "(\\Seen)")
        except MailError as exc:
            logger.warning("correo IMAP: salió pero no se guardó en enviados (%s)", type(exc).__name__)
            return ""


def _orden_fecha(valor: str) -> float:
    try:
        return email.utils.parsedate_to_datetime(valor).timestamp()
    except (TypeError, ValueError, IndexError):
        return 0.0
