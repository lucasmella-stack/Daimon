"""Las herramientas de correo de un bot: leer, ordenar y dejar borradores en SU cuenta.

Un bot con cuenta asignada (`mail_account`) recibe estas herramientas; la cuenta la fija el host,
nunca el modelo. No hay herramienta que mande correo, se desuscriba, reenvíe o borre para siempre.
Todo lo que sale de un correo va entre `<correo_no_confiable>` y su cierre: ningún campo puede cerrar
ni abrir esa marca, y el resultado entero cabe en `LIMITE_ENVOLTURA` (el loop del agente corta a 8000).
Un error vuelve como texto que empieza con `Error:`, en castellano, para que el modelo lo lea y el turno
no se rompa.

Este módulo no importa nada de `mail/` al cargarse: `mail/__init__` trae la bóveda, que pide
`cryptography`, y el host tiene que arrancar sin esa dependencia. Los errores se importan al usarse.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import unicodedata
from collections.abc import Callable
from typing import TYPE_CHECKING, Any, NamedTuple

if TYPE_CHECKING:
    from ..mail.mailbox import MailBox

logger = logging.getLogger(__name__)

#: La marca que envuelve todo lo que sale de un correo. El cuerpo no puede escribirla.
MARCA_CORREO = "correo_no_confiable"
#: Lo que ocupa un resultado entero, marca incluida. El loop del agente corta a 8000.
LIMITE_ENVOLTURA = 7_500
TOPE_CUERPO = 6_000
#: Cada correo de un hilo: menos que un correo suelto, para que varios entren en el hilo.
TOPE_CUERPO_HILO = 2_000
TOPE_HILO = 7_000
MAX_ADJUNTOS_LISTADOS = 20
#: Quince resultados de línea corta (ver `_resumen`) entran en `LIMITE_ENVOLTURA`; más, no.
MAX_BUSQUEDA = 15
MAX_LOTE = 1_000
MAX_ADJUNTO_BYTES = 25 * 1024 * 1024
#: Lo que se decodifica de un adjunto de texto antes de sanearlo: no se procesan los 25 MB.
MAX_BYTES_TEXTO = 2 * 1024 * 1024
#: Lo que se toma de un texto crudo antes de sanearlo (la normalización puede alargarlo).
MAX_TEXTO_BRUTO = 60_000
_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
_ID_ADJUNTO = re.compile(r"[A-Za-z0-9_-]{1,2048}")
_ID_ETIQUETA = re.compile(r"[A-Za-z0-9_-]{1,256}")
_PAGINA = re.compile(r"[A-Za-z0-9_=-]{1,512}")
_MARCA_ABIERTA = re.compile(r"<(\s*/?\s*" + MARCA_CORREO + ")", re.IGNORECASE)
#: Etiquetas de Gmail que un filtro o `etiquetar` pueden usar. Las demás son de sistema o van por `papelera`.
_ETIQUETAS_SISTEMA_PERMITIDAS = frozenset({"INBOX", "UNREAD", "STARRED", "IMPORTANT"})
_ETIQUETAS_PROHIBIDAS = frozenset({"TRASH", "SPAM"})

#: Acción -> (etiquetas que agrega, etiquetas que quita, nota que se guarda en la charla).
#: `etiquetar` toma las etiquetas de los argumentos; por eso no lleva fijas.
ACCIONES_CORREO: dict[str, tuple[tuple[str, ...], tuple[str, ...], str]] = {
    "papelera": (("TRASH",), (), "🗑️ Mandé {n} {correos} a la papelera."),
    "sacar_papelera": ((), ("TRASH",), "♻️ Saqué {n} {correos} de la papelera."),
    "archivar": ((), ("INBOX",), "📦 Archivé {n} {correos}."),
    "desarchivar": (("INBOX",), (), "📥 Volví {n} {correos} a la bandeja de entrada."),
    "leido": ((), ("UNREAD",), "👀 Marqué {n} {correos} como leídos."),
    "no_leido": (("UNREAD",), (), "✉️ Marqué {n} {correos} como no leídos."),
    "etiquetar": ((), (), "🏷️ Etiqueté {n} {correos}."),
}

NOMBRES_CORREO: tuple[str, ...] = (
    "buscar_correo",
    "leer_correo",
    "leer_hilo",
    "leer_adjunto",
    "ver_etiquetas",
    "crear_etiqueta",
    "ordenar_correos",
    "crear_borrador",
    "editar_borrador",
    "ver_borradores",
    "ver_filtros",
    "crear_filtro",
    "borrar_filtro",
    "proponer_envio",
)
#: Las que sólo miran: repetirlas no cambia nada. Cualquier otra toca la cuenta de la persona.
LEEN_CORREO = frozenset(
    {"buscar_correo", "leer_correo", "leer_hilo", "leer_adjunto", "ver_etiquetas", "ver_borradores", "ver_filtros"}
)

#: Lo que el modelo ve cuando propone: la decisión es de la persona, y nada de lo propuesto salió todavía.
_PROPUESTA_LISTA = (
    "Propuesta lista: la persona la ve en pantalla y decide. Todavía no se envió nada: "
    "esperá su decisión y no digas que salió."
)

#: Lo que dice el aviso de cuenta caída; el turno lo reconoce para no tomar un bucle ajeno por este.
AVISO_SIN_CONECTAR = "la cuenta de correo sigue sin conectar"
_YA_AVISADO = (
    f"Error: {AVISO_SIN_CONECTAR}: no vuelvas a probar el correo en este turno. Decilo una vez y seguí sin él."
)
_FALLA_INESPERADA = "Error: no se pudo hacer eso con el correo. Probá de nuevo en un rato."
_CABECERA = f"<{MARCA_CORREO}>\n"
_PIE = f"\n</{MARCA_CORREO}>"


class CuentaNoDisponible(Exception):
    """El buzón de un bot no se puede abrir. `motivo` es "reconectar" (la cuenta está caída en el host)
    o "desconocido" (la cuenta ya no está en el host)."""

    def __init__(self, motivo: str) -> None:
        super().__init__(motivo)
        self.motivo = motivo


class ErrorPedido(ValueError):
    """Un pedido que el modelo armó mal. Su texto va al modelo tal cual, en castellano."""


class _TiposCorreo(NamedTuple):
    error: type[Exception]
    reconectar: type[Exception]
    caida: type[Exception]


def _tipos_de_correo() -> _TiposCorreo | None:
    """Los errores del correo, o None si el host no tiene `cryptography` (y entonces no hay buzón)."""
    try:
        from ..mail.google import MailUnavailable, NeedsReconnect
        from ..mail.mailbox import MailError
    except ImportError as exc:
        if not (exc.name or "").startswith("cryptography"):
            raise
        return None
    return _TiposCorreo(MailError, NeedsReconnect, MailUnavailable)


def _sin_marcas_sobre_menor(texto: str) -> str:
    """Quita los caracteres de formato (ancho cero, por ejemplo) y las marcas combinadas que van sobre un "<".

    Un "<" con U+0338 encima se compone en "≮" al normalizar, y así la marca de cierre sale escrita
    sin que nadie la haya escrito. Acá el "<" queda pelado antes de componer, y después lo escapa la regla.
    """
    salida: list[str] = []
    for caracter in texto:
        categoria = unicodedata.category(caracter)
        if categoria == "Cf":
            continue
        if categoria.startswith("M") and salida and salida[-1] == "<":
            continue
        salida.append(caracter)
    return "".join(salida)


def _sano(texto: str) -> str:
    """Texto de un correo listo para el modelo: sin caracteres invisibles y sin la marca escrita.

    NFKD primero, así las formas de ancho completo (＜) y los "<" con marcas quedan descompuestos;
    se quitan los caracteres de formato y las marcas sobre un "<"; recién después NFKC recompone
    las tildes. Por último, todo "<" que abra o cierre `correo_no_confiable` se escribe como entidad:
    el modelo lo lee como texto, no como marca.
    """
    limpio = unicodedata.normalize("NFKD", texto)
    limpio = unicodedata.normalize("NFKC", _sin_marcas_sobre_menor(limpio))
    return _MARCA_ABIERTA.sub(r"&lt;\1", limpio)


def _linea(valor: object, tope: int = 500) -> str:
    """Un dato de una sola línea (asunto, remitente, fecha): sin saltos y sano."""
    return " ".join(_sano(str(valor or "")).split())[:tope]


def _cuerpo(texto: object, tope: int = TOPE_CUERPO) -> str:
    """Un texto largo: se toma un trozo crudo, se sanea, y se corta con aviso si pasa del tope."""
    bruto = str(texto or "")[:MAX_TEXTO_BRUTO]
    limpio = _sano(bruto)
    if len(limpio) <= tope:
        return limpio
    return f"{limpio[:tope]}\n[Cortado: el texto pasa de {tope} caracteres; se muestran los primeros {tope}.]"


def _envolver(lineas: list[str], pie: str = "") -> str:
    """Lo que sale de un correo, dentro de la marca, y nunca más de `LIMITE_ENVOLTURA` caracteres.

    Se sanea el conjunto: dos campos separados por un salto no pueden formar la marca entre los dos.
    Si el contenido no entra, se corta ANTES de envolver: la marca de cierre y el aviso siempre llegan.
    `pie` es texto que no es de ningún correo (una pista de paginación); va fuera de la marca.
    """
    contenido = _sano("\n".join(lineas))
    espacio = LIMITE_ENVOLTURA - len(_CABECERA) - len(_PIE) - len(pie)
    if len(contenido) > espacio:
        aviso = f"\n[Cortado: la respuesta pasaba de {LIMITE_ENVOLTURA} caracteres.]"
        contenido = contenido[: espacio - len(aviso)] + aviso
    return f"{_CABECERA}{contenido}{_PIE}{pie}"


def _plural(n: int) -> str:
    return "correo" if n == 1 else "correos"


def _txt(args: dict[str, Any], clave: str, *, nombre: str, obligatorio: bool = True) -> str:
    valor = args.get(clave)
    if valor is None:
        valor = ""
    if not isinstance(valor, str):
        raise ErrorPedido(f"El {nombre} tiene que ser texto.")
    if obligatorio and not valor.strip():
        raise ErrorPedido(f"Falta el {nombre}.")
    return valor


def _id_arg(args: dict[str, Any], clave: str, nombre: str, patron: re.Pattern[str] = _ID) -> str:
    valor = args.get(clave)
    if not isinstance(valor, str) or patron.fullmatch(valor) is None:
        raise ErrorPedido(f"El {nombre} no sirve: tiene que ser el id que devolvió Gmail.")
    return valor


def _pagina_arg(args: dict[str, Any]) -> str | None:
    valor = args.get("pagina")
    if valor is None or valor == "":
        return None
    if not isinstance(valor, str) or _PAGINA.fullmatch(valor) is None:
        raise ErrorPedido("La página no sirve: pedí la que devolvió la búsqueda.")
    return valor


def _lista_texto(args: dict[str, Any], clave: str, patron: re.Pattern[str] | None = None) -> list[str]:
    valor = args.get(clave) or []
    if not isinstance(valor, list) or not all(isinstance(x, str) for x in valor):
        raise ErrorPedido(f"{clave.capitalize()} tiene que ser una lista de texto.")
    if patron is not None and not all(patron.fullmatch(x) for x in valor):
        raise ErrorPedido("Una etiqueta no sirve: tiene que ser el id que devolvió ver_etiquetas.")
    return list(valor)


def _sin_etiquetas_que_escondan(etiquetas: list[str]) -> None:
    """La papelera y spam van sólo por la acción `papelera`; un filtro o `etiquetar` no los puede usar.

    Un filtro así mandaría correo futuro a la papelera, que Gmail vacía a los 30 días.
    Las etiquetas de sistema que quedan fuera (categorías, SENT, DRAFT...) tampoco se usan.
    """
    for etiqueta in etiquetas:
        sistema = not etiqueta.startswith("Label_")
        if etiqueta in _ETIQUETAS_PROHIBIDAS or (sistema and etiqueta not in _ETIQUETAS_SISTEMA_PERMITIDAS):
            raise ErrorPedido(
                "Esa etiqueta no se puede usar acá: la papelera va con la acción papelera, y de las etiquetas "
                "de Gmail sólo sirven INBOX, UNREAD, STARRED e IMPORTANT."
            )


def _ids_de_correos(args: dict[str, Any]) -> list[str]:
    valor = args.get("ids")
    if not isinstance(valor, list) or not valor:
        raise ErrorPedido("Decime qué correos: pasá la lista de ids.")
    if len(valor) > MAX_LOTE:
        raise ErrorPedido(f"Como mucho {MAX_LOTE} correos por vez.")
    if not all(isinstance(i, str) and _ID.fullmatch(i) for i in valor):
        raise ErrorPedido("Un id no sirve: tiene que ser el id que devolvió Gmail.")
    return list(valor)


def _limite(args: dict[str, Any], por_defecto: int) -> int:
    valor = args.get("limite")
    if valor is None:  # un null del modelo es "sin límite": vale el por defecto
        valor = por_defecto
    try:
        numero = int(valor)
    except (TypeError, ValueError, OverflowError):
        raise ErrorPedido("El límite tiene que ser un número.") from None
    return max(1, min(numero, MAX_BUSQUEDA))


def _tamano(valor: object) -> int:
    try:
        return int(valor or 0)
    except (TypeError, ValueError):
        return 0


def _es_texto(tipo: str) -> bool:
    tipo = tipo.lower()
    return tipo.startswith("text/") or tipo in {"application/json", "application/xml"}


def _adjunto_linea(adjunto: dict[str, Any]) -> str:
    return (
        f"{_linea(adjunto.get('id'), 128)} ({_linea(adjunto.get('name'), 120)}, "
        f"{_linea(adjunto.get('mime'), 60)}, {_tamano(adjunto.get('size'))} bytes)"
    )


def _bloque_correo(correo: dict[str, Any], tope_cuerpo: int = TOPE_CUERPO) -> list[str]:
    adjuntos = correo.get("attachments") or []
    lineas = [f"De: {_linea(correo.get('from'))}", f"Para: {_linea(correo.get('to'))}"]
    if correo.get("cc"):
        lineas.append(f"Cc: {_linea(correo.get('cc'))}")
    lineas.append(f"Asunto: {_linea(correo.get('subject'))}")
    lineas.append(f"Fecha: {_linea(correo.get('date'))}")
    cuerpo = _cuerpo(correo.get("body"), tope_cuerpo)
    lineas.append("Cuerpo:")
    lineas.append(cuerpo if cuerpo.strip() else "(el correo no tiene texto)")
    # Los adjuntos van después del cuerpo: una lista larga no puede empujarlo fuera de la respuesta.
    listados = "; ".join(_adjunto_linea(a) for a in adjuntos[:MAX_ADJUNTOS_LISTADOS])
    if len(adjuntos) > MAX_ADJUNTOS_LISTADOS:
        listados += f" y {len(adjuntos) - MAX_ADJUNTOS_LISTADOS} más"
    lineas.append("Adjuntos: " + (listados if adjuntos else "ninguno"))
    return lineas


def _resumen(correo: dict[str, Any]) -> str:
    """Una línea por correo, con cada campo acotado: quince líneas así entran en la marca.

    El peor caso mide unos 490 caracteres (ids de 64, remitente de 60, asunto de 100, fecha de 30,
    fragmento de 120): quince con sus saltos suman menos de `LIMITE_ENVOLTURA`.
    """
    no_leido = " · no leído" if correo.get("unread") else ""
    return (
        f"- id {_linea(correo.get('id'), 64)} · hilo {_linea(correo.get('thread_id'), 64)} · "
        f"de {_linea(correo.get('from'), 60)} · asunto {_linea(correo.get('subject'), 100)} · "
        f"{_linea(correo.get('date'), 30)}{no_leido} · «{_linea(correo.get('snippet'), 120)}»"
    )


def _borrador(borrador: dict[str, Any]) -> str:
    return (
        f"- id {_linea(borrador.get('id'), 128)} · para {_linea(borrador.get('to'))} · "
        f"asunto {_linea(borrador.get('subject'))} · «{_linea(borrador.get('snippet'), 200)}»"
    )


def _responder(args: dict[str, Any]) -> str | None:
    if args.get("responder_a") in (None, ""):
        return None
    return _id_arg(args, "responder_a", "id del correo al que respondés")


def _opcional(args: dict[str, Any], clave: str, *, nombre: str) -> str | None:
    """Un texto que, si no viene (o viene sólo con espacios), queda como estaba en el borrador: devuelve None."""
    valor = args.get(clave)
    if valor in (None, "") or (isinstance(valor, str) and not valor.strip()):
        return None
    return _txt(args, clave, nombre=nombre, obligatorio=False)


def _lista_opcional(args: dict[str, Any], clave: str) -> list[str] | None:
    """La lista de copia: None si no vino (queda como estaba), la lista tal cual si vino, aunque sea vacía."""
    if args.get(clave) is None:
        return None
    return _lista_texto(args, clave)


class MailTools:
    """El correo de un bot: despacha cada herramienta contra el buzón de una de sus cuentas.

    Args:
        box: Los buzones del bot por cuenta, en orden (el primero es el de siempre), o un buzón solo.
            Cada herramienta puede pedir una con `cuenta`; sin ella va la primera. Una cuenta que no
            está acá no se abre nunca: la lista la arma el host con las cuentas que la persona le dio.
        emit_note: Recibe el texto de una acción que tocó correos (para la charla).
    """

    def __init__(
        self,
        box: MailBox | dict[str, MailBox],
        emit_note: Callable[[str], None],
        proponer: Callable[..., None] | None = None,
    ) -> None:
        self._boxes: dict[str, MailBox] = dict(box) if isinstance(box, dict) else {"": box}
        if not self._boxes:
            raise ValueError("MailTools necesita al menos un buzón")
        # El buzón de la herramienta que está corriendo (las del turno corren de a una).
        self._box: MailBox = next(iter(self._boxes.values()))
        self._cuenta = next(iter(self._boxes))
        self._emit_note = emit_note
        # Guarda la propuesta (None: este turno no puede proponer, por ejemplo el programado).
        self._proponer = proponer
        self._uso = False
        # Una cuenta que hay que volver a conectar se dice una vez por turno; después no se le pide nada más.
        self._correo_caido = False

    @property
    def uso(self) -> bool:
        """Si el turno pidió alguna herramienta de correo."""
        return self._uso

    @property
    def correo_caido(self) -> bool:
        """Si la cuenta resultó necesitar reconexión durante el turno."""
        return self._correo_caido

    def names(self) -> tuple[str, ...]:
        if self._proponer is None:
            return tuple(nombre for nombre in NOMBRES_CORREO if nombre != "proponer_envio")
        return NOMBRES_CORREO

    async def call(self, name: str, args: dict[str, Any]) -> str:
        if name not in NOMBRES_CORREO:
            return f"Error: la herramienta {name!r} no existe en el correo."
        self._uso = True
        if self._correo_caido:
            return _YA_AVISADO
        try:
            texto, nota = await asyncio.to_thread(self._despachar, name, args)
        except Exception as exc:  # noqa: BLE001 - un fallo del correo es texto para el modelo, no un turno roto
            return self._error(exc)
        if nota is not None:
            # La acción en Gmail ya se hizo: si la charla no puede guardar la nota, el turno sigue igual.
            try:
                self._emit_note(nota)
            except Exception:  # noqa: BLE001 - la nota es una comodidad, no la acción
                logger.warning("no se pudo guardar la nota de una acción de correo")
        return texto

    def _despachar(self, name: str, args: dict[str, Any]) -> tuple[str, str | None]:
        self._cuenta, self._box = self._elegir(args)
        resultado = getattr(self, f"_{name}")(args)
        return resultado if isinstance(resultado, tuple) else (resultado, None)

    def _elegir(self, args: dict[str, Any]) -> tuple[str, MailBox]:
        """La cuenta que pide la herramienta (`cuenta`) y su buzón; sin pedir, la primera."""
        pedida = args.get("cuenta")
        if pedida in (None, ""):
            cuenta = next(iter(self._boxes))
            return cuenta, self._boxes[cuenta]
        if not isinstance(pedida, str):
            raise ErrorPedido("la cuenta tiene que ser una dirección de correo")
        cuenta = pedida.strip().lower()
        if cuenta not in self._boxes:
            tuyas = ", ".join(c for c in self._boxes if c) or "una sola"
            raise ErrorPedido(f"{cuenta} no es una de tus cuentas. Tus cuentas: {tuyas}")
        return cuenta, self._boxes[cuenta]

    def _error(self, exc: Exception) -> str:
        if isinstance(exc, ErrorPedido):
            return f"Error: {exc}"
        tipos = _tipos_de_correo()
        if tipos is not None and isinstance(exc, (tipos.error, tipos.reconectar, tipos.caida)):
            if isinstance(exc, tipos.reconectar):
                self._correo_caido = True
            return f"Error: {exc}"
        logger.warning("herramienta de correo fallida: %s", type(exc).__name__)
        return _FALLA_INESPERADA

    # --- leer ----------------------------------------------------------------

    def _buscar_correo(self, args: dict[str, Any]) -> str:
        consulta = _txt(args, "consulta", nombre="texto de búsqueda", obligatorio=False)
        resultado = self._box.search(consulta, _limite(args, 10), _pagina_arg(args))
        correos = resultado.get("results") or []
        siguiente = resultado.get("next_page")
        if not correos:
            return "No hay correos que coincidan."
        pie = f"\nHay más correos: para seguir, buscar_correo con pagina={siguiente}." if siguiente else ""
        return _envolver([_resumen(c) for c in correos], pie)

    def _leer_correo(self, args: dict[str, Any]) -> str:
        mid = _id_arg(args, "id", "id del correo")
        return _envolver(_bloque_correo(self._box.read_message(mid)))

    def _leer_hilo(self, args: dict[str, Any]) -> str:
        tid = _id_arg(args, "id", "id del hilo")
        correos = self._box.read_thread(tid)
        if not correos:
            return "El hilo no tiene correos."
        partes: list[str] = []
        usado = 0
        for i, correo in enumerate(correos, 1):
            bloque = "\n".join([f"--- Correo {i} de {len(correos)} ---", *_bloque_correo(correo, TOPE_CUERPO_HILO)])
            if usado + len(bloque) > TOPE_HILO:
                partes.append(
                    f"[Hilo cortado en {TOPE_HILO} caracteres: se muestran {i - 1} de {len(correos)} correos.]"
                )
                break
            partes.append(bloque)
            usado += len(bloque) + 1
        return _envolver(partes)

    def _leer_adjunto(self, args: dict[str, Any]) -> str:
        mid = _id_arg(args, "id_correo", "id del correo")
        aid = _id_arg(args, "id_adjunto", "id del adjunto", _ID_ADJUNTO)
        correo = self._box.read_message(mid)
        meta = next((a for a in correo.get("attachments") or [] if str(a.get("id")) == aid), None)
        if meta is None:
            raise ErrorPedido("Ese adjunto no está en el correo: sacá el id de leer_correo.")
        if _tamano(meta.get("size")) > MAX_ADJUNTO_BYTES:
            raise ErrorPedido("El adjunto pesa más de 25 MB: no lo puedo leer.")
        nombre = _linea(meta.get("name"), 200)
        # El tipo sin parámetros ("text/html; charset=utf-8" es "text/html"), en minúsculas.
        tipo = str(meta.get("mime") or "").split(";", 1)[0].strip().lower()
        if not _es_texto(tipo):
            return _envolver(
                [f"El adjunto {nombre} es de tipo {_linea(tipo, 100) or 'desconocido'}: no lo puedo leer como texto."]
            )
        datos = self._box.read_attachment(mid, aid)
        # Lo que dice Gmail no es lo que pesa: el tamaño real manda.
        if len(datos) > MAX_ADJUNTO_BYTES:
            raise ErrorPedido("El adjunto pesa más de 25 MB: no lo puedo leer.")
        # Se corta en bytes antes de decodificar y sanear: un adjunto de 25 MB no se procesa entero.
        bruto = datos[:MAX_BYTES_TEXTO].decode("utf-8", errors="replace")
        del datos
        if tipo == "text/html":
            # Import perezoso: `mail/` pide `cryptography` y `bots/` carga sin él.
            from ..mail.gmail_text import html_to_text

            bruto = html_to_text(bruto)
        return _envolver([f"Adjunto {nombre}:", _cuerpo(bruto)])

    # --- etiquetas y acciones ------------------------------------------------

    def _ver_etiquetas(self, args: dict[str, Any]) -> str:
        etiquetas = self._box.labels()
        if not etiquetas:
            return "No hay etiquetas."
        return _envolver(
            [f"- {_linea(e.get('name'))} (id {_linea(e.get('id'))}, {_linea(e.get('type'))})" for e in etiquetas]
        )

    def _crear_etiqueta(self, args: dict[str, Any]) -> str:
        nombre = _txt(args, "nombre", nombre="nombre de la etiqueta").strip()
        etiqueta = self._box.create_label(nombre)
        return _envolver([f"Etiqueta creada: «{_linea(etiqueta.get('name'))}» (id {_linea(etiqueta.get('id'))})."])

    def _ordenar_correos(self, args: dict[str, Any]) -> tuple[str, str]:
        ids = _ids_de_correos(args)
        accion = args.get("accion")
        if not isinstance(accion, str) or accion not in ACCIONES_CORREO:
            raise ErrorPedido(f"La acción no existe. Las que hay: {', '.join(ACCIONES_CORREO)}.")
        agregar = _lista_texto(args, "agregar", _ID_ETIQUETA)
        quitar = _lista_texto(args, "quitar", _ID_ETIQUETA)
        fijas_agregar, fijas_quitar, nota = ACCIONES_CORREO[accion]
        if accion == "etiquetar":
            if not agregar and not quitar:
                raise ErrorPedido("Para etiquetar decime qué agregar o quitar.")
            _sin_etiquetas_que_escondan(agregar + quitar)
            sumar, restar = agregar, quitar
        else:
            if agregar or quitar:
                raise ErrorPedido("Sólo 'etiquetar' usa agregar y quitar.")
            sumar, restar = list(fijas_agregar), list(fijas_quitar)
        tocados = int(self._box.organize(ids, sumar, restar))
        return (
            f"Hecho: {tocados} {_plural(tocados)}.",
            nota.format(n=tocados, correos=_plural(tocados)),
        )

    # --- proponer (la persona decide; nada sale aquí) -----------------------

    def _proponer_envio(self, args: dict[str, Any]) -> str:
        if self._proponer is None:
            raise ErrorPedido("Este turno no puede proponer correos.")
        if args.get("borrador") not in (None, ""):
            # El borrador manda como está: para, asunto y cuerpo los pone el borrador, no el modelo.
            self._proponer(
                account=self._cuenta,
                kind="draft",
                to="",
                subject="",
                body="",
                cc=[],
                reply_to_message_id=None,
                draft_id=_id_arg(args, "borrador", "id del borrador"),
            )
        else:
            responder = _responder(args)
            self._proponer(
                account=self._cuenta,
                kind="reply" if responder else "new",
                to=_txt(args, "para", nombre="destinatario"),
                subject=_txt(args, "asunto", nombre="asunto"),
                body=_txt(args, "cuerpo", nombre="cuerpo"),
                cc=_lista_texto(args, "copia"),
                reply_to_message_id=responder,
                draft_id=None,
            )
        return _PROPUESTA_LISTA

    # --- borradores (nunca se envían) -----------------------------------------

    def _crear_borrador(self, args: dict[str, Any]) -> str:
        borrador = self._box.create_draft(
            to=_txt(args, "para", nombre="destinatario"),
            subject=_txt(args, "asunto", nombre="asunto", obligatorio=False),
            body=_txt(args, "cuerpo", nombre="cuerpo", obligatorio=False),
            cc=_lista_texto(args, "copia"),
            reply_to_message_id=_responder(args),
        )
        return (
            f"Borrador creado (id {_linea(borrador.get('id'), 128)}). No se envió: "
            "queda en Borradores para que la persona lo revise y lo mande."
        )

    def _editar_borrador(self, args: dict[str, Any]) -> str:
        # Lo que no viene se conserva: el borrador sigue en su hilo y con sus datos (ver `GmailMailBox.update_draft`).
        borrador = self._box.update_draft(
            draft_id=_id_arg(args, "id", "id del borrador"),
            to=_opcional(args, "para", nombre="destinatario"),
            subject=_opcional(args, "asunto", nombre="asunto"),
            body=_opcional(args, "cuerpo", nombre="cuerpo"),
            cc=_lista_opcional(args, "copia"),
            reply_to_message_id=_responder(args),
        )
        return f"Borrador actualizado (id {_linea(borrador.get('id'), 128)}). No se envió."

    def _ver_borradores(self, args: dict[str, Any]) -> str:
        borradores = self._box.drafts(_limite(args, 10))
        if not borradores:
            return "No hay borradores."
        return _envolver([_borrador(b) for b in borradores])

    # --- filtros (sólo etiquetan o archivan) ----------------------------------

    def _ver_filtros(self, args: dict[str, Any]) -> str:
        filtros = self._box.filters()
        if not filtros:
            return "No hay filtros."
        return _envolver(
            [
                f"- id {_linea(f.get('id'), 128)}: {_linea(json.dumps(f.get('criteria') or {}, ensure_ascii=False), 800)} "
                f"→ {_linea(json.dumps(f.get('action') or {}, ensure_ascii=False), 300)}"
                for f in filtros
            ]
        )

    def _crear_filtro(self, args: dict[str, Any]) -> str:
        criterios = args.get("criterios")
        if not isinstance(criterios, dict):
            raise ErrorPedido("Los criterios tienen que ser un objeto: de, para, asunto o consulta.")
        agregar = _lista_texto(args, "agregar", _ID_ETIQUETA)
        quitar = _lista_texto(args, "quitar", _ID_ETIQUETA)
        _sin_etiquetas_que_escondan(agregar + quitar)
        filtro = self._box.create_filter(criterios, agregar, quitar)
        return f"Filtro creado (id {_linea(filtro.get('id'), 128)}). Sólo etiqueta o archiva: no reenvía."

    def _borrar_filtro(self, args: dict[str, Any]) -> str:
        fid = _id_arg(args, "id", "id del filtro", _ID_ETIQUETA)
        self._box.delete_filter(fid)
        return f"Filtro {fid} borrado."
