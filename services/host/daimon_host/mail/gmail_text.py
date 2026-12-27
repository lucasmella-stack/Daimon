# Adaptado de google_workspace_mcp (MIT, Taylor Wilsdon) — original: gmail/gmail_helpers.py
"""Lo que hay dentro de un correo de Gmail: el cuerpo, los adjuntos y las cabeceras para responder.

Decodifica el cuerpo según su charset, pasa el HTML a texto conservando los saltos de bloque y arma
In-Reply-To y References. Sin dependencias: `html.parser` de la biblioteca estándar. El HTML que llega
es hostil: se parsea como texto, nunca se ejecuta y no se pide nada desde él.
"""

from __future__ import annotations

import base64
import codecs
import contextlib
import re
from collections.abc import Iterator, Mapping
from email.message import Message
from html.parser import HTMLParser
from typing import Any

_MAX_PROFUNDIDAD = 10
_MAX_CUERPO = 200_000
_TIPOS_TEXTO = ("text/plain", "text/html")
# Lo que no se muestra: su texto no es del correo (código, estilos, plantillas y el título de la pestaña).
_OMITIDOS = frozenset({"script", "style", "template", "title"})
# Elementos sin cierre: no abren una región oculta aunque lleven `hidden`.
_VACIOS = frozenset(
    {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
)
# Estilo en línea que esconde el texto: display:none, visibility:hidden y font-size:0.
_ESTILO_OCULTO = re.compile(r"display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![\d.])")
# El HTML se corta a este largo antes de parsearlo: un correo gigante no tiene que volver lento el parser.
_MAX_HTML = 2_000_000
_ETIQUETA = re.compile(r"<[^<>]*>")


def decode_base64url(data: str) -> bytes:
    """Decodifica base64url de Gmail, que puede llegar sin relleno."""
    return base64.urlsafe_b64decode(data + "=" * (-len(data) % 4))


def decode_part_body(part: Mapping[str, Any]) -> str:
    """Decodifica el cuerpo inline de una parte según su charset declarado."""
    raw = decode_base64url(part["body"]["data"])
    charset = _charset(part)
    intentos = [(charset, "strict"), ("utf-8", "strict"), (charset, "ignore")]
    # WHATWG lee estas etiquetas como windows-1252, y a menudo mienten sobre UTF-8.
    with contextlib.suppress(LookupError):
        if codecs.lookup(charset).name in {"ascii", "cp1252", "iso8859-1"}:
            intentos = [("utf-8", "strict"), ("cp1252", "strict"), ("cp1252", "ignore")]
    for codec, errores in intentos:
        try:
            return raw.decode(codec, errores)
        except (LookupError, UnicodeError):
            continue
    return raw.decode("utf-8", errors="ignore")


def message_body(payload: Mapping[str, Any]) -> str:
    """El cuerpo como texto. Si hay texto plano, se usa y el HTML ni se parsea; si no, el HTML convertido.

    Los adjuntos no entran. El HTML se corta a `_MAX_HTML` caracteres antes de parsearlo.
    """
    textos: list[str] = []
    htmls: list[str] = []
    for parte in _hojas(payload):
        mime = parte.get("mimeType")
        if mime not in _TIPOS_TEXTO or _es_adjunto(parte):
            continue
        try:
            contenido = decode_part_body(parte)
        except (KeyError, TypeError, ValueError):
            continue
        if mime == "text/plain":
            textos.append(contenido)
        else:
            htmls.append(contenido[:_MAX_HTML])
    elegido = next((t for t in textos if t.strip()), None)
    if elegido is None:
        elegido = ""
        for htmlparte in htmls:
            texto = html_to_text(htmlparte)
            if texto.strip():
                elegido = texto
                break
    return elegido[:_MAX_CUERPO]


def attachments(payload: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Los adjuntos que Gmail guarda aparte: id para bajarlos, nombre, tipo y tamaño."""
    adjuntos: list[dict[str, Any]] = []
    for parte in _hojas(payload):
        cuerpo = parte.get("body")
        if not parte.get("filename") or not isinstance(cuerpo, Mapping) or not cuerpo.get("attachmentId"):
            continue
        adjuntos.append(
            {
                "id": cuerpo["attachmentId"],
                "name": parte["filename"],
                "mime": parte.get("mimeType"),
                "size": cuerpo.get("size", 0),
            }
        )
    return adjuntos


def tiene_formato_propio(payload: Mapping[str, Any]) -> bool:
    """Si el mensaje tiene un adjunto o una parte HTML: reescribirlo como texto plano lo perdería.

    Recorre el árbol entero, sin tope de profundidad: un adjunto escondido no puede pasar desapercibido.
    """
    pendientes: list[Any] = [payload]
    while pendientes:
        parte = pendientes.pop()
        if not isinstance(parte, Mapping):
            continue
        if _es_adjunto(parte) or parte.get("mimeType") == "text/html":
            return True
        subpartes = parte.get("parts")
        if isinstance(subpartes, list):
            pendientes.extend(subpartes)
    return False


def html_to_text(html_content: str) -> str:
    """Pasa HTML a texto manteniendo los saltos de bloque. Si el parser falla, devuelve el marcado tal cual."""
    try:
        extractor = _ExtractorDeBloques()
        extractor.feed(html_content)
        # feed() retiene la cola que todavía podría ser una construcción incompleta (un "&" al final).
        # close() la vacía: sin esto un cuerpo que termina en "Tom &amp" pierde el texto entero.
        extractor.close()
        return extractor.get_text()
    except Exception:
        # Sin parser, mejor texto sin etiquetas que el marcado crudo: el modelo no debe leer HTML.
        return _ETIQUETA.sub(" ", html_content)


def reply_headers(message: Mapping[str, Any]) -> dict[str, str]:
    """Las cabeceras In-Reply-To y References para responder a `message` (con message_id, references, in_reply_to)."""
    mid = message.get("message_id")
    if not isinstance(mid, str) or not mid:
        return {}
    in_reply_to, references = _derive_reply_headers([mid], None, None, message)
    cabeceras: dict[str, str] = {}
    if in_reply_to:
        cabeceras["In-Reply-To"] = in_reply_to
    if references:
        cabeceras["References"] = references
    return cabeceras


def _charset(part: Mapping[str, Any]) -> str:
    cabeceras = Message()
    for cabecera in part.get("headers") or []:
        cabeceras[cabecera["name"]] = cabecera["value"]
    return cabeceras.get_content_charset() or "utf-8"


def _hojas(payload: Mapping[str, Any], profundidad: int = 0) -> Iterator[Mapping[str, Any]]:
    """Las partes sin subpartes, en orden. Más hondo que `_MAX_PROFUNDIDAD` se corta: un anidado sin fin no cuelga."""
    if profundidad > _MAX_PROFUNDIDAD:
        return
    subpartes = payload.get("parts")
    if not isinstance(subpartes, list) or not subpartes:
        yield payload
        return
    for sub in subpartes:
        if isinstance(sub, Mapping):
            yield from _hojas(sub, profundidad + 1)


def _es_adjunto(parte: Mapping[str, Any]) -> bool:
    cuerpo = parte.get("body")
    return bool(parte.get("filename")) or (isinstance(cuerpo, Mapping) and bool(cuerpo.get("attachmentId")))


def _parse_message_id_chain(header_value: str | None) -> list[str]:
    """Extrae los Message-ID de una cabecera de respuesta."""
    if not header_value:
        return []
    # Sin cuantificador abierto: con 80 000 "<" seguidos el patrón falla enseguida en vez de recorrer todo.
    message_ids = re.findall(r"<[^<>\s]{1,998}>", header_value)
    return message_ids or header_value.split()


def _derive_reply_headers(
    thread_message_ids: list[str],
    in_reply_to: str | None,
    references: str | None,
    target: Mapping[str, Any] | None = None,
) -> tuple[str | None, str | None]:
    """Completa las cabeceras de respuesta; por defecto, responde al último correo elegible del hilo."""
    derived_in_reply_to = in_reply_to
    derived_references = references

    if not thread_message_ids and not target:
        return derived_in_reply_to, derived_references

    target_message_id = target.get("message_id") if target else None
    if not derived_in_reply_to:
        # References describe la ancestría; sólo In-Reply-To elige un padre más viejo.
        # Sin él, se reconstruyen las dos desde el último correo elegible.
        derived_in_reply_to = target_message_id or thread_message_ids[-1]
        derived_references = None

    if not derived_references:
        if target_message_id and derived_in_reply_to == target_message_id:
            reference_chain = _parse_message_id_chain(target.get("references"))
            if not reference_chain:
                parent_ids = _parse_message_id_chain(target.get("in_reply_to"))
                if len(parent_ids) == 1:
                    reference_chain = parent_ids
            if target_message_id not in reference_chain:
                reference_chain.append(target_message_id)
            derived_references = " ".join(reference_chain)
        elif derived_in_reply_to and derived_in_reply_to in thread_message_ids:
            reply_index = thread_message_ids.index(derived_in_reply_to)
            derived_references = " ".join(thread_message_ids[: reply_index + 1])
        elif derived_in_reply_to:
            derived_references = derived_in_reply_to
        else:
            derived_references = " ".join(thread_message_ids)

    return derived_in_reply_to, derived_references


def _oculto(attrs: list[tuple[str, str | None]]) -> bool:
    """Si el elemento se esconde: atributo `hidden` o un estilo en línea que lo oculta."""
    if any(nombre == "hidden" for nombre, _ in attrs):
        return True
    estilo = " ".join(valor or "" for nombre, valor in attrs if nombre == "style").lower()
    return _ESTILO_OCULTO.search(estilo) is not None


class _ExtractorDeBloques(HTMLParser):
    """Texto de un HTML con los límites de bloque como saltos de línea.

    Adaptado de `_HTMLBlockTextExtractor` (MIT). Cambia: el texto de `_OMITIDOS` no entra, y tampoco
    lo que se esconde con `hidden`, display:none, visibility:hidden o font-size:0 en el estilo en línea.
    Eso es una mitigación parcial: no se resuelven clases CSS ni hojas de estilo. Una región oculta que
    nunca cierra conserva su texto (se muestra al cerrar el documento): perder lo visible del resto sería
    peor, y tampoco es una garantía, porque esa región sigue siendo texto del correo. La barrera real es que
    el cuerpo llega al modelo marcado como dato, y que no existe ninguna herramienta que mande correo.
    Las firmas de Gmail (data-smartmail) siguen separando sus líneas; las celdas de tabla, con un espacio.
    """

    _BLOCK_TAGS = frozenset(
        {
            "address",
            "article",
            "aside",
            "blockquote",
            "dd",
            "div",
            "dl",
            "dt",
            "fieldset",
            "figcaption",
            "figure",
            "footer",
            "form",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "header",
            "hr",
            "li",
            "main",
            "nav",
            "ol",
            "p",
            "pre",
            "section",
            "table",
            "tbody",
            "tfoot",
            "thead",
            "tr",
            "ul",
        }
    )

    def __init__(self) -> None:
        super().__init__()
        self._text: list[str] = []
        # Región que no se muestra: la etiqueta que la abrió y cuántas veces anidó esa misma etiqueta.
        self._region: str | None = None
        self._profundidad = 0
        # Lo que quedó dentro de la región, por si nunca cierra; y un elemento de _OMITIDOS anidado en ella.
        self._texto_oculto: list[str] = []
        self._omitido: str | None = None

    def _append_line_break(self, *, force: bool = False) -> None:
        """Agrega un salto estructural; con `force` conserva una línea vacía."""
        if not self._text:
            return
        if force or self._text[-1] != "\n":
            self._text.append("\n")

    def handle_starttag(self, tag, attrs):
        if self._region is not None:
            if tag == self._region:
                self._profundidad += 1
            elif self._omitido is None and tag in _OMITIDOS:
                self._omitido = tag
            elif self._omitido is None and (tag in self._BLOCK_TAGS or tag == "br"):
                self._texto_oculto.append("\n")
            return
        if tag in _OMITIDOS or (tag not in _VACIOS and _oculto(attrs)):
            self._region = tag
            self._profundidad = 1
            return
        if tag == "br":
            # A diferencia de un bloque, varios <br> seguidos son líneas vacías a propósito.
            self._append_line_break(force=True)
        elif tag in self._BLOCK_TAGS:
            # Un bloque anidado empieza línea nueva aunque el padre ya tenga texto.
            self._append_line_break()
            if ("data-smartmail", "gmail_signature") in attrs:
                self._append_line_break(force=True)
        elif tag in ("td", "th") and self._text and not self._text[-1].endswith((" ", "\n")):
            self._text.append(" ")

    def handle_endtag(self, tag):
        if self._region is not None:
            if self._omitido is not None and tag == self._omitido:
                self._omitido = None
            elif tag == self._region:
                self._profundidad -= 1
                if self._profundidad == 0:
                    self._region = None
                    self._omitido = None
                    self._texto_oculto = []
            elif self._omitido is None and tag in self._BLOCK_TAGS:
                self._texto_oculto.append("\n")
            return
        if tag in self._BLOCK_TAGS:
            self._append_line_break()

    def close(self):
        super().close()
        # Una región oculta que nunca cerró no puede tragarse el resto del correo: su texto se muestra
        # (es dato, no instrucción). Lo que quedó sin cerrar en script, style, template o title no se
        # muestra: sería código.
        if self._region is not None and self._region not in _OMITIDOS:
            self._append_line_break()
            self._text.extend(self._texto_oculto)
        self._region = None
        self._omitido = None
        self._texto_oculto = []

    def handle_data(self, data):
        if self._region is not None:
            if self._omitido is None:
                self._texto_oculto.append(re.sub(r"\s+", " ", data))
            return
        # El HTML colapsa los espacios del fuente: los saltos de un HTML indentado no pueden verse.
        normalized = re.sub(r"\s+", " ", data)
        if normalized == " " and (not self._text or self._text[-1] == "\n"):
            return
        self._text.append(normalized)

    def get_text(self) -> str:
        raw = "".join(self._text)
        # Colapsa el espacio horizontal de cada línea y conserva los saltos reales.
        lines = [" ".join(line.split()) for line in raw.splitlines()]
        text = "\n".join(lines)
        text = re.sub(r"\n{3,}", "\n\n", text)
        return text.strip()

    def parse_marked_section(self, i, report=1):
        # Algunas versiones de CPython levantan error con secciones <![...]> desconocidas.
        try:
            return super().parse_marked_section(i, report)
        except AssertionError:
            return self.parse_bogus_comment(i)
