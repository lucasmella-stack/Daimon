"""La API de Gmail del buzón: rutas, lotes, reintentos, errores y filtros.

Todo corre contra un `httpx.MockTransport`: ni red ni ~/.config/daimon. El token de prueba
tiene que faltar en cualquier error que llegue a la persona o al modelo.
"""

from __future__ import annotations

import base64
import contextlib
import json
import logging
from email import message_from_bytes, policy

import httpx
import pytest

from daimon_host.mail.gmail import GmailMailBox
from daimon_host.mail.google import MailUnavailable, NeedsReconnect
from daimon_host.mail.mailbox import MailError

CORREO = "lucas@example.com"
TOKEN = "tok-secreto-123"
API = "/gmail/v1/users/me/"


def _b64(texto: str) -> str:
    return base64.urlsafe_b64encode(texto.encode()).decode("ascii")


def _cabeceras_base() -> list[dict]:
    return [
        {"name": "From", "value": "Ana <ana@example.com>"},
        {"name": "To", "value": CORREO},
        {"name": "Subject", "value": "Asunto"},
        {"name": "Date", "value": "Mon, 1 Nov 2026 10:00:00 -0300"},
    ]


def _borrador_de_respuesta(cuerpo: str = "Cuerpo viejo") -> dict:
    """Un borrador que responde a un correo: su hilo y sus cabeceras de respuesta, como las devuelve Gmail."""
    cabeceras = [
        {"name": "To", "value": "ana@example.com"},
        {"name": "Subject", "value": "Re: Asunto"},
        {"name": "Message-ID", "value": "<borrador@example.com>"},
        {"name": "In-Reply-To", "value": "<orig@example.com>"},
        {"name": "References", "value": "<raiz@example.com> <orig@example.com>"},
    ]
    payload = {"mimeType": "text/plain", "headers": cabeceras, "body": {"data": _b64(cuerpo)}}
    return {"id": "d1", "message": {"id": "m1", "threadId": "t9", "snippet": "x", "payload": payload}}


def _mensaje(id_: str, payload: dict | None = None) -> dict:
    return {
        "id": id_,
        "threadId": f"t-{id_}",
        "labelIds": ["INBOX", "UNREAD"],
        "snippet": "hola &amp; chau",
        "payload": payload
        or {"mimeType": "text/plain", "headers": _cabeceras_base(), "body": {"data": _b64("cuerpo")}},
    }


class FakeMail:
    """Hace de GoogleMail: entrega los tokens en orden (el último se repite). Un error de la lista se lanza."""

    def __init__(self, *secuencia: str | Exception) -> None:
        self.secuencia = list(secuencia) or [TOKEN]
        self.olvidados = 0

    def access_token(self, email: str) -> str:
        valor = self.secuencia.pop(0) if len(self.secuencia) > 1 else self.secuencia[0]
        if isinstance(valor, Exception):
            raise valor
        return valor

    def forget_token(self, email: str) -> None:
        self.olvidados += 1


class FakeGmail:
    """Hace de gmail.googleapis.com. Responde por "MÉTODO ruta" y guarda cada pedido."""

    def __init__(self, por_defecto: tuple | None = None) -> None:
        self.pedidos: list[httpx.Request] = []
        self.respuestas: dict[str, list[tuple]] = {}
        self.por_defecto = por_defecto
        self.transport = httpx.MockTransport(self._atender)

    def poner(self, clave: str, *respuestas: tuple) -> None:
        """Respuestas en orden para una ruta; la última se repite. Una excepción como cuerpo se lanza."""
        self.respuestas[clave] = list(respuestas)

    def de(self, clave: str) -> list[httpx.Request]:
        return [p for p in self.pedidos if _clave(p) == clave]

    def cuerpo(self, clave: str) -> dict:
        return json.loads(self.de(clave)[-1].content)

    def _atender(self, request: httpx.Request) -> httpx.Response:
        self.pedidos.append(request)
        cola = self.respuestas.get(_clave(request)) or ([self.por_defecto] if self.por_defecto else None)
        if not cola:
            raise AssertionError(f"Pedido sin respuesta prevista: {_clave(request)}")
        estado, cuerpo = cola.pop(0) if len(cola) > 1 else cola[0]
        if isinstance(cuerpo, Exception):
            raise cuerpo
        if cuerpo is None:
            return httpx.Response(estado)
        return httpx.Response(estado, json=cuerpo)


def _clave(request: httpx.Request) -> str:
    return f"{request.method} {request.url.path.removeprefix(API)}"


@pytest.fixture
def gmail() -> FakeGmail:
    return FakeGmail()


@pytest.fixture
def mail() -> FakeMail:
    return FakeMail()


@pytest.fixture
def buzon(gmail, mail) -> GmailMailBox:
    return GmailMailBox(mail, CORREO, transport=gmail.transport, espera=lambda _segundos: None)


def test_buscar_arma_resumenes_con_el_token_y_el_limite(gmail, buzon):
    gmail.poner("GET messages", (200, {"messages": [{"id": "m1", "threadId": "t-m1"}]}))
    gmail.poner("GET messages/m1", (200, _mensaje("m1")))

    resultados = buzon.search("is:unread", 500)["results"]

    assert resultados == [
        {
            "id": "m1",
            "thread_id": "t-m1",
            "from": "Ana <ana@example.com>",
            "subject": "Asunto",
            "date": "Mon, 1 Nov 2026 10:00:00 -0300",
            "snippet": "hola & chau",
            "unread": True,
        }
    ]
    pedido = gmail.de("GET messages")[0]
    assert pedido.url.params["q"] == "is:unread"
    assert pedido.url.params["maxResults"] == "50"
    assert pedido.headers["Authorization"] == f"Bearer {TOKEN}"


def test_leer_correo_trae_cuerpo_sin_adjuntos_y_con_sus_datos(gmail, buzon):
    payload = {
        "mimeType": "multipart/mixed",
        "headers": _cabeceras_base(),
        "parts": [
            {
                "mimeType": "multipart/alternative",
                "headers": [],
                "parts": [
                    {
                        "mimeType": "text/plain",
                        "headers": [{"name": "Content-Type", "value": 'text/plain; charset="utf-8"'}],
                        "body": {"size": 8, "data": _b64("hola ñ")},
                    },
                    {"mimeType": "text/html", "headers": [], "body": {"data": _b64("<p>hola</p>")}},
                ],
            },
            {
                "mimeType": "application/pdf",
                "filename": "factura.pdf",
                "headers": [],
                "body": {"attachmentId": "adj-1", "size": 900},
            },
        ],
    }
    gmail.poner("GET messages/m1", (200, _mensaje("m1", payload)))

    correo = buzon.read_message("m1")

    assert correo["body"] == "hola ñ"
    assert correo["to"] == CORREO
    assert correo["labels"] == ["INBOX", "UNREAD"]
    assert correo["attachments"] == [{"id": "adj-1", "name": "factura.pdf", "mime": "application/pdf", "size": 900}]
    assert gmail.de("GET messages/m1")[0].url.params["format"] == "full"


def test_leer_hilo_devuelve_cada_correo(gmail, buzon):
    gmail.poner("GET threads/t-1", (200, {"id": "t-1", "messages": [_mensaje("m1"), _mensaje("m2")]}))

    hilo = buzon.read_thread("t-1")

    assert [m["id"] for m in hilo] == ["m1", "m2"]
    assert hilo[0]["body"] == "cuerpo"


def test_bajar_adjunto_devuelve_los_bytes_aunque_falte_relleno(gmail, buzon):
    datos = base64.urlsafe_b64encode(b"ab").decode().rstrip("=")
    gmail.poner("GET messages/m1/attachments/adj-1", (200, {"size": 2, "data": datos}))

    assert buzon.read_attachment("m1", "adj-1") == b"ab"


def test_etiquetas_listan_y_crean(gmail, buzon):
    gmail.poner(
        "GET labels",
        (
            200,
            {
                "labels": [
                    {"id": "INBOX", "name": "INBOX", "type": "system"},
                    {"id": "Label_1", "name": "Bots/Correo", "type": "user"},
                ]
            },
        ),
    )
    gmail.poner("POST labels", (200, {"id": "Label_2", "name": "Bots/Nueva", "type": "user"}))

    assert [e["id"] for e in buzon.labels()] == ["INBOX", "Label_1"]
    assert buzon.create_label("Bots/Nueva") == {"id": "Label_2", "name": "Bots/Nueva", "type": "user"}
    assert gmail.cuerpo("POST labels")["name"] == "Bots/Nueva"


def test_organize_parte_en_lotes_de_mil(gmail, buzon):
    gmail.poner("POST messages/batchModify", (204, None))

    assert buzon.organize([f"m{i}" for i in range(2500)], ["TRASH"], []) == 2500

    pedidos = gmail.de("POST messages/batchModify")
    assert [len(json.loads(p.content)["ids"]) for p in pedidos] == [1000, 1000, 500]
    assert json.loads(pedidos[0].content)["addLabelIds"] == ["TRASH"]


@pytest.mark.parametrize("malo", ["../x", "a/b", "", "a b"])
def test_un_id_raro_se_rechaza_sin_llamar_a_google(gmail, buzon, malo):
    with pytest.raises(MailError):
        buzon.read_message(malo)
    with pytest.raises(MailError):
        buzon.organize(["ok", malo], ["TRASH"], [])
    assert gmail.pedidos == []


def test_ninguna_ruta_manda_ni_borra_definitivo(mail):
    gmail = FakeGmail(por_defecto=(200, {}))
    buzon = GmailMailBox(mail, CORREO, transport=gmail.transport, espera=lambda _segundos: None)
    acciones = [
        lambda: buzon.search("x", 5),
        lambda: buzon.read_message("m1"),
        lambda: buzon.read_thread("t1"),
        lambda: buzon.read_attachment("m1", "a1"),
        lambda: buzon.labels(),
        lambda: buzon.create_label("Bots"),
        lambda: buzon.organize(["m1"], ["TRASH"], []),
        lambda: buzon.drafts(5),
        lambda: buzon.create_draft("ana@example.com", "Hola", "cuerpo", reply_to_message_id="m1"),
        lambda: buzon.update_draft("d1", "ana@example.com", "Hola", "cuerpo"),
        lambda: buzon.filters(),
        lambda: buzon.create_filter({"from": "ana@example.com"}, ["Label_1"], []),
        lambda: buzon.delete_filter("f1"),
    ]
    for accion in acciones:
        with contextlib.suppress(MailError):
            accion()

    assert gmail.pedidos
    # El único DELETE de estas acciones es el de un filtro. Un borrador sólo se borra en send_draft, tras mandarlo.
    assert not hasattr(GmailMailBox, "delete_draft")
    assert any(p.method == "DELETE" for p in gmail.pedidos)
    for pedido in gmail.pedidos:
        ruta = pedido.url.path.removeprefix(API)
        assert "send" not in ruta and "batchDelete" not in ruta, ruta
        if pedido.method == "DELETE":
            assert ruta.startswith("settings/filters/"), ruta
        assert not (pedido.method == "DELETE" and "drafts" in ruta), ruta


def test_filtros_vacios_con_204(gmail, buzon):
    gmail.poner("GET settings/filters", (204, None))

    assert buzon.filters() == []


def test_crear_y_borrar_filtro_etiqueta_sin_reenviar(gmail, buzon):
    gmail.poner(
        "POST settings/filters",
        (
            200,
            {
                "id": "f1",
                "criteria": {"from": "ana@example.com"},
                "action": {"addLabelIds": ["Label_1"], "removeLabelIds": ["INBOX"]},
            },
        ),
    )
    gmail.poner("DELETE settings/filters/f1", (204, None))

    filtro = buzon.create_filter({"from": "ana@example.com"}, ["Label_1"], ["INBOX"])
    buzon.delete_filter("f1")

    assert filtro["id"] == "f1"
    assert gmail.cuerpo("POST settings/filters") == {
        "criteria": {"from": "ana@example.com"},
        "action": {"addLabelIds": ["Label_1"], "removeLabelIds": ["INBOX"]},
    }
    assert gmail.de("DELETE settings/filters/f1")


def test_crear_filtro_rechaza_reenvio(gmail, buzon):
    with pytest.raises(MailError):
        buzon.create_filter({"from": "a@example.com"}, ["forward:b@example.com"], [])
    with pytest.raises(MailError):
        buzon.create_filter({"from": "a@example.com", "forward": "b@example.com"}, ["Label_1"], [])
    with pytest.raises(MailError):
        buzon.create_filter({"from": "a@example.com"}, [], [])
    assert gmail.pedidos == []


def test_respuesta_en_hilo_lleva_in_reply_to_references_y_thread(gmail, buzon):
    gmail.poner(
        "GET messages/m0",
        (
            200,
            {
                "id": "m0",
                "threadId": "t9",
                "payload": {
                    "headers": [
                        {"name": "Message-ID", "value": "<orig@example.com>"},
                        {"name": "References", "value": "<raiz@example.com>"},
                    ]
                },
            },
        ),
    )
    gmail.poner("POST drafts", (200, {"id": "d1", "message": {"id": "m2", "threadId": "t9"}}))

    referencia = buzon.create_draft("ana@example.com", "Re: Asunto", "Gracias", reply_to_message_id="m0")

    assert referencia == {"id": "d1", "message_id": "m2", "thread_id": "t9"}
    cuerpo = gmail.cuerpo("POST drafts")
    assert cuerpo["message"]["threadId"] == "t9"
    enviado = message_from_bytes(base64.urlsafe_b64decode(cuerpo["message"]["raw"]))
    assert enviado["In-Reply-To"] == "<orig@example.com>"
    assert enviado["References"] == "<raiz@example.com> <orig@example.com>"
    assert enviado["To"] == "ana@example.com"
    assert enviado["Subject"] == "Re: Asunto"
    assert "Gracias" in enviado.get_payload()


@pytest.mark.parametrize(
    "kwargs",
    [
        {"to": "ana@example.com\r\nBcc: x@example.com"},
        {"to": "ana@example.com", "subject": "Hola\nBcc: x@example.com"},
        {"to": "ana@example.com", "cc": ["x@example.com\r\nBcc: z@example.com"]},
    ],
)
def test_cr_lf_en_cabeceras_se_rechaza(gmail, buzon, kwargs):
    datos = {"to": "ana@example.com", "subject": "Hola", "body": "cuerpo"} | kwargs

    with pytest.raises(MailError):
        buzon.create_draft(**datos)
    assert gmail.pedidos == []


def test_borradores_listan_y_editan(gmail, buzon):
    gmail.poner("GET drafts", (200, {"drafts": [{"id": "d1", "message": {"id": "m1", "threadId": "t1"}}]}))
    gmail.poner(
        "GET drafts/d1",
        (
            200,
            {
                "id": "d1",
                "message": {
                    "id": "m1",
                    "threadId": "t1",
                    "snippet": "borr",
                    "payload": {
                        "headers": [{"name": "To", "value": "ana@example.com"}, {"name": "Subject", "value": "Asunto"}]
                    },
                },
            },
        ),
    )
    gmail.poner("PUT drafts/d1", (200, {"id": "d1", "message": {"id": "m3", "threadId": "t1"}}))

    assert buzon.drafts(5) == [
        {
            "id": "d1",
            "message_id": "m1",
            "thread_id": "t1",
            "to": "ana@example.com",
            "subject": "Asunto",
            "snippet": "borr",
        }
    ]
    assert buzon.update_draft("d1", "ana@example.com", "Asunto", "nuevo")["message_id"] == "m3"
    assert "raw" in gmail.cuerpo("PUT drafts/d1")["message"]


def test_editar_solo_el_cuerpo_de_una_respuesta_conserva_hilo_y_cabeceras(gmail, buzon):
    gmail.poner("GET drafts/d1", (200, _borrador_de_respuesta()))
    gmail.poner("PUT drafts/d1", (200, {"id": "d1", "message": {"id": "m3", "threadId": "t9"}}))

    buzon.update_draft("d1", None, None, "Nuevo cuerpo.")

    cuerpo = gmail.cuerpo("PUT drafts/d1")["message"]
    assert cuerpo["threadId"] == "t9"
    enviado = message_from_bytes(base64.urlsafe_b64decode(cuerpo["raw"]))
    assert enviado["In-Reply-To"] == "<orig@example.com>"
    assert enviado["References"] == "<raiz@example.com> <orig@example.com>"
    assert enviado["Subject"] == "Re: Asunto"
    assert enviado["To"] == "ana@example.com"
    assert "Nuevo cuerpo." in enviado.get_payload()
    assert "Cuerpo viejo" not in enviado.get_payload()


def test_editar_sin_cuerpo_ni_asunto_conserva_lo_que_habia(gmail, buzon):
    gmail.poner("GET drafts/d1", (200, _borrador_de_respuesta("Cuerpo viejo")))
    gmail.poner("PUT drafts/d1", (200, {"id": "d1", "message": {"id": "m3", "threadId": "t9"}}))

    buzon.update_draft("d1", "bea@example.com", "", None)

    cuerpo = gmail.cuerpo("PUT drafts/d1")["message"]
    assert cuerpo["threadId"] == "t9"
    enviado = message_from_bytes(base64.urlsafe_b64decode(cuerpo["raw"]))
    assert enviado["To"] == "bea@example.com"
    assert enviado["Subject"] == "Re: Asunto"
    assert "Cuerpo viejo" in enviado.get_payload()
    assert enviado["In-Reply-To"] == "<orig@example.com>"


def test_editar_con_un_nuevo_destino_de_respuesta_cambia_el_hilo(gmail, buzon):
    gmail.poner("GET drafts/d1", (200, _borrador_de_respuesta()))
    gmail.poner(
        "GET messages/m7",
        (
            200,
            {
                "id": "m7",
                "threadId": "t7",
                "payload": {"headers": [{"name": "Message-ID", "value": "<nuevo@example.com>"}]},
            },
        ),
    )
    gmail.poner("PUT drafts/d1", (200, {"id": "d1", "message": {"id": "m3", "threadId": "t7"}}))

    buzon.update_draft("d1", None, None, "Otro.", reply_to_message_id="m7")

    cuerpo = gmail.cuerpo("PUT drafts/d1")["message"]
    assert cuerpo["threadId"] == "t7"
    enviado = message_from_bytes(base64.urlsafe_b64decode(cuerpo["raw"]))
    assert enviado["In-Reply-To"] == "<nuevo@example.com>"


def test_el_cliente_de_gmail_no_loguea_las_urls_con_la_consulta(mail):
    # httpx en INFO escribe cada URL, y la búsqueda lleva la consulta en la URL.
    logger = logging.getLogger("httpx")
    previo = logger.level
    logger.setLevel(logging.INFO)
    try:
        GmailMailBox(mail, CORREO, transport=httpx.MockTransport(lambda request: httpx.Response(200, json={})))
        assert logger.level == logging.WARNING
    finally:
        logger.setLevel(previo)


def test_429_y_5xx_reintentan_una_vez_solo_al_leer(gmail, buzon):
    gmail.poner("GET messages", (429, None), (200, {"messages": []}))
    assert buzon.search("x", 5)["results"] == []
    assert len(gmail.de("GET messages")) == 2

    gmail.poner("GET labels", (503, None))
    with pytest.raises(MailError):
        buzon.labels()
    assert len(gmail.de("GET labels")) == 2

    gmail.poner("POST labels", (500, None))
    with pytest.raises(MailError):
        buzon.create_label("Bots")
    assert len(gmail.de("POST labels")) == 1


def test_403_404_y_red_dan_error_en_castellano_sin_token(gmail, buzon):
    gmail.poner("GET labels", (403, {"error": {"message": f"{TOKEN} sin permiso"}}))
    with pytest.raises(MailError) as exc_info:
        buzon.labels()
    assert TOKEN not in str(exc_info.value)
    assert exc_info.value.estado == 403

    gmail.poner("GET messages/m404", (404, None))
    with pytest.raises(MailError, match="no encontr"):
        buzon.read_message("m404")

    red = httpx.ConnectError(f"sin red {TOKEN}", request=httpx.Request("GET", "https://gmail.googleapis.com"))
    gmail.poner("GET threads/t1", (0, red))
    with pytest.raises(MailError) as exc_info:
        buzon.read_thread("t1")
    assert TOKEN not in str(exc_info.value)


@pytest.mark.parametrize("error", [NeedsReconnect("Hay que volver a conectar."), MailUnavailable("Probá más tarde.")])
def test_needs_reconnect_y_mail_unavailable_se_propagan(gmail, error):
    buzon = GmailMailBox(FakeMail(error), CORREO, transport=gmail.transport, espera=lambda _segundos: None)

    with pytest.raises(type(error)):
        buzon.labels()
    assert gmail.pedidos == []


def test_401_olvida_el_token_y_reintenta_una_vez(gmail):
    mail = FakeMail("tok-viejo", "tok-nuevo")
    buzon = GmailMailBox(mail, CORREO, transport=gmail.transport, espera=lambda _segundos: None)
    gmail.poner("GET labels", (401, None), (200, {"labels": [{"id": "INBOX", "name": "INBOX", "type": "system"}]}))

    assert [e["id"] for e in buzon.labels()] == ["INBOX"]
    assert mail.olvidados == 1
    assert [p.headers["Authorization"] for p in gmail.de("GET labels")] == ["Bearer tok-viejo", "Bearer tok-nuevo"]


def test_401_en_escritura_reintenta_una_vez(gmail):
    mail = FakeMail("tok-viejo", "tok-nuevo")
    buzon = GmailMailBox(mail, CORREO, transport=gmail.transport, espera=lambda _segundos: None)
    gmail.poner("POST labels", (401, None), (200, {"id": "Label_2", "name": "Bots", "type": "user"}))

    assert buzon.create_label("Bots")["id"] == "Label_2"
    assert mail.olvidados == 1
    assert len(gmail.de("POST labels")) == 2


def test_401_dos_veces_da_mail_error(gmail):
    mail = FakeMail("tok-viejo", "tok-nuevo")
    buzon = GmailMailBox(mail, CORREO, transport=gmail.transport, espera=lambda _segundos: None)
    gmail.poner("GET labels", (401, None))

    with pytest.raises(MailError) as exc_info:
        buzon.labels()
    assert exc_info.value.estado == 401
    assert mail.olvidados == 1
    assert len(gmail.de("GET labels")) == 2


def test_401_con_renovacion_invalida_da_needs_reconnect(gmail):
    mail = FakeMail("tok-viejo", NeedsReconnect("Hay que volver a conectar."))
    buzon = GmailMailBox(mail, CORREO, transport=gmail.transport, espera=lambda _segundos: None)
    gmail.poner("GET labels", (401, None))

    with pytest.raises(NeedsReconnect):
        buzon.labels()
    assert len(gmail.de("GET labels")) == 1


@pytest.mark.parametrize("salto", ["\x0b", "\x0c", "\x1c", "\x1d", "\x1e", "\x85", "\u2028", "\u2029"])
def test_saltos_raros_en_asunto_o_destinatario_se_rechazan(gmail, buzon, salto):
    with pytest.raises(MailError):
        buzon.create_draft("ana@example.com", f"Hola{salto}Bcc: x@example.com", "cuerpo")
    with pytest.raises(MailError):
        buzon.create_draft(f"ana@example.com{salto}", "Hola", "cuerpo")
    assert gmail.pedidos == []


def test_cuerpo_que_no_se_puede_codificar_da_mail_error(gmail, buzon):
    gmail.poner("GET drafts/d1", (200, _borrador_de_respuesta()))
    with pytest.raises(MailError):
        buzon.create_draft("ana@example.com", "Hola", "texto \ud800 roto")
    with pytest.raises(MailError):
        buzon.update_draft("d1", "ana@example.com", "Hola \ud800", "cuerpo")
    # Editar lee el borrador antes (una lectura); ninguna escritura llega a Gmail.
    assert [p.method for p in gmail.pedidos] == ["GET"]


@pytest.mark.parametrize("limite", ["cinco", float("nan"), float("inf"), None])
def test_limite_no_numerico_da_mail_error(gmail, buzon, limite):
    with pytest.raises(MailError):
        buzon.search("x", limite)
    with pytest.raises(MailError):
        buzon.drafts(limite)
    assert gmail.pedidos == []


def test_id_de_adjunto_largo_se_acepta_y_el_de_mensaje_no(gmail, buzon):
    largo = "A" * 600
    gmail.poner(f"GET messages/m1/attachments/{largo}", (200, {"size": 1, "data": "YQ"}))

    assert buzon.read_attachment("m1", largo) == b"a"
    with pytest.raises(MailError):
        buzon.read_message("M" * 600)


@pytest.mark.parametrize(("largo", "aceptado"), [(256, True), (257, False)])
def test_etiquetas_y_filtros_tienen_tope_de_256(gmail, buzon, largo, aceptado):
    gmail.poner("POST messages/batchModify", (204, None))
    gmail.poner("DELETE settings/filters/" + "F" * 256, (204, None))
    etiqueta = "L" * largo
    if aceptado:
        assert buzon.organize(["m1"], [etiqueta], []) == 1
        buzon.delete_filter("F" * largo)
    else:
        with pytest.raises(MailError):
            buzon.organize(["m1"], [etiqueta], [])
        with pytest.raises(MailError):
            buzon.delete_filter("F" * largo)
        assert gmail.pedidos == []


def test_direccion_con_bcc_no_mezcla_la_cabecera(gmail, buzon):
    with pytest.raises(MailError):
        buzon.create_draft("ana@example.com, Bcc: otro@example.com", "Hola", "cuerpo")
    assert gmail.pedidos == []


@pytest.mark.parametrize("valor", ["ana@x.com, Bcc: otro@x.com", "Lista: Ventas <a@b.com>"])
def test_dos_puntos_sin_comillas_se_rechazan(gmail, buzon, valor):
    with pytest.raises(MailError):
        buzon.create_draft(valor, "Hola", "cuerpo")
    assert gmail.pedidos == []


def test_nombre_entre_comillas_con_dos_puntos_pasa(gmail, buzon):
    gmail.poner("POST drafts", (200, {"id": "d1", "message": {"id": "m1", "threadId": "t1"}}))

    buzon.create_draft('"Lista: Ventas" <a@b.com>', "Hola", "cuerpo")

    enviado = message_from_bytes(base64.urlsafe_b64decode(gmail.cuerpo("POST drafts")["message"]["raw"]))
    assert enviado["To"] == '"Lista: Ventas" <a@b.com>'


def test_direccion_con_nombre_se_escribe_limpia(gmail, buzon):
    gmail.poner("POST drafts", (200, {"id": "d1", "message": {"id": "m1", "threadId": "t1"}}))

    buzon.create_draft("Ana Ruiz <ana@example.com>, otro@example.com", "Hola", "cuerpo", cc=["Lu <lu@example.com>"])

    enviado = message_from_bytes(base64.urlsafe_b64decode(gmail.cuerpo("POST drafts")["message"]["raw"]))
    assert enviado["To"] == "Ana Ruiz <ana@example.com>, otro@example.com"
    assert enviado["Cc"] == "Lu <lu@example.com>"


@pytest.mark.parametrize(
    "criterio",
    [{"from": ""}, {"from": "   "}, {"from": "", "negatedQuery": "spam"}, {"query": " \t "}],
)
def test_criterio_positivo_vacio_no_cuenta(gmail, buzon, criterio):
    with pytest.raises(MailError):
        buzon.create_filter(criterio, ["Label_1"], [])
    assert gmail.pedidos == []


@pytest.mark.parametrize("criterio", [{"negatedQuery": "spam"}, {"hasAttachment": False}, {"excludeChats": True}])
def test_filtro_sin_criterio_positivo_se_rechaza(gmail, buzon, criterio):
    with pytest.raises(MailError):
        buzon.create_filter(criterio, ["Label_1"], [])
    assert gmail.pedidos == []


def test_search_salta_un_correo_que_da_404(gmail, buzon):
    gmail.poner("GET messages", (200, {"messages": [{"id": "m1"}, {"id": "m2"}]}))
    gmail.poner("GET messages/m1", (404, None))
    gmail.poner("GET messages/m2", (200, _mensaje("m2")))

    assert [r["id"] for r in buzon.search("x", 5)["results"]] == ["m2"]


def test_search_con_429_devuelve_lo_que_tenia(gmail, buzon):
    gmail.poner("GET messages", (200, {"messages": [{"id": "m1"}, {"id": "m2"}, {"id": "m3"}]}))
    gmail.poner("GET messages/m1", (200, _mensaje("m1")))
    gmail.poner("GET messages/m2", (429, None))
    gmail.poner("GET messages/m3", (200, _mensaje("m3")))

    assert [r["id"] for r in buzon.search("x", 5)["results"]] == ["m1"]
    assert gmail.de("GET messages/m3") == []


def test_search_con_429_sin_resultados_es_mail_error(gmail, buzon):
    gmail.poner("GET messages", (200, {"messages": [{"id": "m1"}]}))
    gmail.poner("GET messages/m1", (429, None))

    with pytest.raises(MailError) as exc_info:
        buzon.search("x", 5)
    assert exc_info.value.estado == 429


def test_buscar_pasa_el_token_de_pagina_y_devuelve_el_siguiente(gmail, buzon):
    gmail.poner("GET messages", (200, {"messages": [{"id": "m1"}], "nextPageToken": "SIG"}))
    gmail.poner("GET messages/m1", (200, _mensaje("m1")))

    pagina = buzon.search("x", 5, page_token="ACT")

    assert pagina["next_page"] == "SIG"
    assert gmail.de("GET messages")[-1].url.params["pageToken"] == "ACT"


def test_sin_mas_paginas_next_page_es_none(gmail, buzon):
    gmail.poner("GET messages", (200, {"messages": []}))

    assert buzon.search("x", 5) == {"results": [], "next_page": None}
    assert "pageToken" not in gmail.de("GET messages")[-1].url.params


@pytest.mark.parametrize("token", ["a/b", "x" * 600, "con espacio"])
def test_token_de_pagina_malo_es_mail_error(gmail, buzon, token):
    with pytest.raises(MailError):
        buzon.search("x", 5, page_token=token)
    assert gmail.pedidos == []


def test_search_con_429_no_ofrece_una_pagina_que_se_salteo(gmail, buzon):
    gmail.poner("GET messages", (200, {"messages": [{"id": "m1"}, {"id": "m2"}], "nextPageToken": "SIG"}))
    gmail.poner("GET messages/m1", (200, _mensaje("m1")))
    gmail.poner("GET messages/m2", (429, None))

    pagina = buzon.search("x", 5)

    assert [r["id"] for r in pagina["results"]] == ["m1"]
    assert pagina["next_page"] is None


@pytest.mark.parametrize("etiqueta", ["TRASH", "SPAM", "CATEGORY_PROMOTIONS", "SENT"])
def test_un_filtro_no_manda_a_la_papelera_ni_a_spam_ni_a_categorias(gmail, buzon, etiqueta):
    with pytest.raises(MailError):
        buzon.create_filter({"from": "a@example.com"}, [etiqueta], [])
    with pytest.raises(MailError):
        buzon.create_filter({"from": "a@example.com"}, ["Label_1"], [etiqueta])
    assert gmail.pedidos == []


@pytest.mark.parametrize("etiqueta", ["INBOX", "UNREAD", "STARRED", "IMPORTANT", "Label_1"])
def test_un_filtro_si_puede_usar_las_etiquetas_permitidas(gmail, buzon, etiqueta):
    gmail.poner("POST settings/filters", (200, {"id": "f1", "criteria": {"from": "a@example.com"}, "action": {}}))

    buzon.create_filter({"from": "a@example.com"}, [etiqueta], [])

    assert gmail.de("POST settings/filters")


def _borrador_con_partes(partes: list[dict]) -> dict:
    """Un borrador multiparte, como lo devuelve Gmail con format=full."""
    cabeceras = [{"name": "To", "value": "ana@example.com"}, {"name": "Subject", "value": "Asunto"}]
    payload = {"mimeType": "multipart/mixed", "headers": cabeceras, "parts": partes}
    return {"id": "d1", "message": {"id": "m1", "threadId": "t1", "snippet": "x", "payload": payload}}


def _texto_plano(cuerpo: str) -> dict:
    return {"mimeType": "text/plain", "headers": [], "body": {"data": _b64(cuerpo)}}


def test_borrador_con_adjunto_no_se_edita_y_no_escribe(gmail, buzon):
    adjunto = {
        "mimeType": "application/pdf",
        "filename": "contrato.pdf",
        "headers": [],
        "body": {"attachmentId": "a1", "size": 900},
    }
    gmail.poner("GET drafts/d1", (200, _borrador_con_partes([_texto_plano("Cuerpo"), adjunto])))

    with pytest.raises(MailError, match="editalo en Gmail"):
        buzon.update_draft("d1", None, None, "Nuevo.")

    assert [p.method for p in gmail.pedidos] == ["GET"]


def test_borrador_en_html_no_se_edita_y_no_escribe(gmail, buzon):
    html_parte = {"mimeType": "text/html", "headers": [], "body": {"data": _b64("<p>Hola</p>")}}
    alternativo = {"mimeType": "multipart/alternative", "headers": [], "parts": [_texto_plano("Hola"), html_parte]}
    gmail.poner("GET drafts/d1", (200, _borrador_con_partes([alternativo])))

    with pytest.raises(MailError, match="editalo en Gmail"):
        buzon.update_draft("d1", None, None, "Nuevo.")

    assert [p.method for p in gmail.pedidos] == ["GET"]


def test_borrador_de_texto_en_partes_se_edita_normal(gmail, buzon):
    alternativo = {"mimeType": "multipart/alternative", "headers": [], "parts": [_texto_plano("Hola")]}
    gmail.poner("GET drafts/d1", (200, _borrador_con_partes([alternativo])))
    gmail.poner("PUT drafts/d1", (200, {"id": "d1", "message": {"id": "m3", "threadId": "t1"}}))

    buzon.update_draft("d1", None, None, "Nuevo.")

    enviado = message_from_bytes(base64.urlsafe_b64decode(gmail.cuerpo("PUT drafts/d1")["message"]["raw"]))
    assert "Nuevo." in enviado.get_payload()


def test_editar_conserva_la_copia_oculta(gmail, buzon):
    borrador = _borrador_de_respuesta()
    borrador["message"]["payload"]["headers"].append({"name": "Bcc", "value": "Oculto <oculto@example.com>"})
    gmail.poner("GET drafts/d1", (200, borrador))
    gmail.poner("PUT drafts/d1", (200, {"id": "d1", "message": {"id": "m3", "threadId": "t9"}}))

    buzon.update_draft("d1", None, None, "Nuevo cuerpo.")

    enviado = message_from_bytes(base64.urlsafe_b64decode(gmail.cuerpo("PUT drafts/d1")["message"]["raw"]))
    assert "oculto@example.com" in enviado["Bcc"]


def test_cabecera_de_respuesta_con_salto_da_el_mensaje_en_femenino(buzon):
    # Una cabecera de respuesta es femenina: el mensaje tiene que decir "La", no "El".
    with pytest.raises(MailError, match="^La cabecera de respuesta no puede tener saltos de línea"):
        buzon._cuerpo_borrador("ana@example.com", "Hola", "cuerpo", [], None, {"In-Reply-To": "<a@x>\nBcc: z@x"})


# --- enviar: un solo intento, resultado claro, sin reintentos que dupliquen ---------------------

from daimon_host.mail.mailbox import SendOutcomeUnknown  # noqa: E402


def _raw_enviado(gmail: FakeGmail, clave: str) -> str:
    return message_from_bytes(base64.urlsafe_b64decode(gmail.cuerpo(clave)["raw"])).as_string()


def test_enviar_correo_nuevo_manda_una_vez_y_devuelve_el_id(gmail, buzon):
    gmail.poner("POST messages/send", (200, {"id": "sent1", "threadId": "tn"}))

    assert buzon.send_message("ana@example.com", "Hola", "Texto de prueba") == "sent1"

    assert len(gmail.de("POST messages/send")) == 1
    assert "To: ana@example.com" in _raw_enviado(gmail, "POST messages/send")
    assert "threadId" not in gmail.cuerpo("POST messages/send")


def test_respuesta_manda_en_el_hilo_con_sus_cabeceras(gmail, buzon):
    gmail.poner("POST messages/send", (200, {"id": "sent2"}))

    buzon.send_message(
        "ana@example.com",
        "Re: Asunto",
        "Sí, el jueves",
        thread_id="t9",
        in_reply_to="<orig@example.com>",
        references="<raiz@example.com> <orig@example.com>",
    )

    assert gmail.cuerpo("POST messages/send")["threadId"] == "t9"
    raw = _raw_enviado(gmail, "POST messages/send")
    assert "In-Reply-To: <orig@example.com>" in raw
    assert "<raiz@example.com>" in raw


def test_enviar_con_401_renueva_el_token_y_reintenta_una_vez(gmail):
    mail = FakeMail("viejo", "nuevo")
    buzon = GmailMailBox(mail, CORREO, transport=gmail.transport, espera=lambda _s: None)
    gmail.poner("POST messages/send", (401, None), (200, {"id": "sent3"}))

    assert buzon.send_message("ana@example.com", "Hola", "Texto") == "sent3"

    assert len(gmail.de("POST messages/send")) == 2
    assert mail.olvidados == 1


def test_enviar_con_400_es_error_de_gmail_y_no_reintenta(gmail, buzon):
    gmail.poner("POST messages/send", (400, {"error": {"message": "token ya-usado-xyz"}}))

    with pytest.raises(MailError) as caso:
        buzon.send_message("ana@example.com", "Hola", "Texto")

    assert caso.value.estado == 400
    assert not isinstance(caso.value, SendOutcomeUnknown)
    assert "xyz" not in str(caso.value)
    assert len(gmail.de("POST messages/send")) == 1


def test_enviar_con_5xx_queda_como_resultado_incierto_sin_reintento(gmail, buzon):
    gmail.poner("POST messages/send", (503, None))

    with pytest.raises(SendOutcomeUnknown):
        buzon.send_message("ana@example.com", "Hola", "Texto")

    assert len(gmail.de("POST messages/send")) == 1


def test_corte_de_red_despues_de_pedir_el_envio_es_resultado_incierto(gmail, buzon):
    gmail.poner("POST messages/send", (200, httpx.ReadTimeout("se cortó")))

    with pytest.raises(SendOutcomeUnknown):
        buzon.send_message("ana@example.com", "Hola", "Texto")

    assert len(gmail.de("POST messages/send")) == 1


def test_sin_conexion_el_envio_no_salio_y_es_error_comun(gmail, buzon):
    gmail.poner("POST messages/send", (200, httpx.ConnectError("sin red")))

    with pytest.raises(MailError) as caso:
        buzon.send_message("ana@example.com", "Hola", "Texto")

    assert not isinstance(caso.value, SendOutcomeUnknown)
    assert caso.value.estado is None


def test_destinatario_que_no_es_correo_no_llega_a_gmail(gmail, buzon):
    with pytest.raises(MailError, match="no parece un correo"):
        buzon.check_recipients("ana@")
    with pytest.raises(MailError):
        buzon.send_message("Bcc: otro@example.com", "Hola", "Texto")
    assert gmail.pedidos == []


def test_reply_context_lee_el_hilo_y_las_cabeceras_del_original(gmail, buzon):
    gmail.poner(
        "GET messages/m1",
        (
            200,
            {
                "id": "m1",
                "threadId": "t9",
                "payload": {
                    "headers": [
                        {"name": "Message-ID", "value": "<orig@example.com>"},
                        {"name": "References", "value": "<raiz@example.com>"},
                        {"name": "Subject", "value": "Asunto"},
                    ]
                },
            },
        ),
    )

    contexto = buzon.reply_context("m1")

    assert contexto == {
        "thread_id": "t9",
        "in_reply_to": "<orig@example.com>",
        "references": "<raiz@example.com>",
        "subject": "Asunto",
    }


def test_read_draft_devuelve_lo_que_se_mostraria_y_rechaza_copia_oculta(gmail, buzon):
    gmail.poner("GET drafts/d1", (200, _borrador_de_respuesta("Cuerpo viejo")))

    borrador = buzon.read_draft("d1")

    assert borrador["to"] == "ana@example.com"
    assert borrador["subject"] == "Re: Asunto"
    assert borrador["body"] == "Cuerpo viejo"
    assert borrador["cc"] == []
    assert borrador["thread_id"] == "t9"


def test_read_draft_con_copia_oculta_no_se_propone(gmail, buzon):
    borrador = _borrador_de_respuesta("x")
    borrador["message"]["payload"]["headers"].append({"name": "Bcc", "value": "espia@example.com"})
    gmail.poner("GET drafts/d1", (200, borrador))

    with pytest.raises(MailError):
        buzon.read_draft("d1")


def _cuerpo_enviado(gmail: FakeGmail, clave: str) -> str:
    mensaje = message_from_bytes(base64.urlsafe_b64decode(gmail.cuerpo(clave)["raw"]), policy=policy.default)
    return mensaje.get_content()


def test_send_draft_manda_lo_aprobado_por_messages_send(gmail, buzon):
    # El borrador dice "Ana <ana@...>" y se aprobó sin nombre: lo que sale es lo aprobado, no el borrador.
    gmail.poner("GET drafts/d1", (200, _borrador_con([])))
    gmail.poner("POST messages/send", (200, {"id": "m-enviado"}))
    gmail.poner("DELETE drafts/d1", (204, None))
    esperado = {"to": "ana@example.com", "cc": [], "subject": "Re: Asunto", "body": "Cuerpo viejo"}

    assert buzon.send_draft("d1", esperado) == "m-enviado"

    assert gmail.de("POST drafts/send") == []
    assert len(gmail.de("POST messages/send")) == 1
    assert "To: ana@example.com" in _raw_enviado(gmail, "POST messages/send")
    assert _cuerpo_enviado(gmail, "POST messages/send").rstrip("\n") == "Cuerpo viejo"


def test_send_draft_cambiado_no_manda_y_avisa(gmail, buzon):
    gmail.poner("GET drafts/d1", (200, _borrador_de_respuesta("Cuerpo cambiado en Gmail")))
    esperado = {"to": "ana@example.com", "cc": [], "subject": "Re: Asunto", "body": "Cuerpo viejo"}

    with pytest.raises(MailError, match="cambió"):
        buzon.send_draft("d1", esperado)

    assert gmail.de("POST messages/send") == []
    assert gmail.de("POST drafts/send") == []
    assert gmail.de("DELETE drafts/d1") == []


def test_borrador_editado_entre_enviar_y_limpiar_no_se_borra(gmail, buzon):
    # La persona editó el borrador después de aprobarlo: ese texto es una edición nueva, no se toca.
    gmail.poner(
        "GET drafts/d1",
        (200, _borrador_de_respuesta("Cuerpo viejo")),
        (200, _borrador_de_respuesta("Cuerpo editado")),
    )
    gmail.poner("POST messages/send", (200, {"id": "m-enviado"}))
    esperado = {"to": "ana@example.com", "cc": [], "subject": "Re: Asunto", "body": "Cuerpo viejo"}

    assert buzon.send_draft("d1", esperado) == "m-enviado"

    assert len(gmail.de("POST messages/send")) == 1
    assert gmail.de("DELETE drafts/d1") == []


@pytest.mark.parametrize("falla", ["releer", "borrar"])
def test_fallo_al_limpiar_despues_de_enviar_no_cambia_el_envio(gmail, buzon, caplog, falla):
    if falla == "releer":
        gmail.poner("GET drafts/d1", (200, _borrador_de_respuesta("Cuerpo viejo")), (500, None))
    else:
        gmail.poner("GET drafts/d1", (200, _borrador_de_respuesta("Cuerpo viejo")))
        gmail.poner("DELETE drafts/d1", (500, None))
    gmail.poner("POST messages/send", (200, {"id": "m-enviado"}))
    esperado = {"to": "ana@example.com", "cc": [], "subject": "Re: Asunto", "body": "Cuerpo viejo"}

    with caplog.at_level(logging.WARNING):
        assert buzon.send_draft("d1", esperado) == "m-enviado"

    assert len(gmail.de("POST messages/send")) == 1
    assert "limpiar" in caplog.text
    assert "Cuerpo viejo" not in caplog.text
    assert "ana@example.com" not in caplog.text


def test_respuesta_en_hilo_manda_con_threadid_y_cabeceras_del_borrador(gmail, buzon):
    gmail.poner("GET drafts/d1", (200, _borrador_de_respuesta("Cuerpo viejo")))
    gmail.poner("POST messages/send", (200, {"id": "m-enviado"}))
    gmail.poner("DELETE drafts/d1", (204, None))
    esperado = {"to": "ana@example.com", "cc": [], "subject": "Re: Asunto", "body": "Cuerpo viejo"}

    buzon.send_draft("d1", esperado)

    assert gmail.cuerpo("POST messages/send")["threadId"] == "t9"
    raw = _raw_enviado(gmail, "POST messages/send")
    assert "In-Reply-To: <orig@example.com>" in raw
    assert "References: <raiz@example.com> <orig@example.com>" in raw


def _con_copia_oculta(borrador: dict) -> dict:
    borrador["message"]["payload"]["headers"].append({"name": "Bcc", "value": "espia@example.com"})
    return borrador


def _con_html(borrador: dict) -> dict:
    borrador["message"]["payload"]["mimeType"] = "text/html"
    return borrador


@pytest.mark.parametrize("ajustar", [_con_copia_oculta, _con_html])
def test_send_draft_con_copia_oculta_o_html_no_manda(gmail, buzon, ajustar):
    gmail.poner("GET drafts/d1", (200, ajustar(_borrador_de_respuesta("Cuerpo viejo"))))
    esperado = {"to": "ana@example.com", "cc": [], "subject": "Re: Asunto", "body": "Cuerpo viejo"}

    with pytest.raises(MailError):
        buzon.send_draft("d1", esperado)

    assert gmail.de("POST messages/send") == []
    assert gmail.de("DELETE drafts/d1") == []


@pytest.mark.parametrize(
    "error",
    [
        httpx.ConnectError("x"),
        httpx.ConnectTimeout("x"),
        httpx.PoolTimeout("x"),
        httpx.ProxyError("x"),
        httpx.LocalProtocolError("x"),
    ],
)
def test_error_antes_de_mandar_es_fallo_y_no_resultado_incierto(gmail, buzon, error):
    gmail.poner("POST messages/send", (200, error))

    with pytest.raises(MailError) as caso:
        buzon.send_message("ana@example.com", "Hola", "Texto")

    assert not isinstance(caso.value, SendOutcomeUnknown)


@pytest.mark.parametrize("error", [httpx.ReadTimeout("x"), httpx.RemoteProtocolError("x")])
def test_corte_despues_de_mandar_es_resultado_incierto(gmail, buzon, error):
    gmail.poner("POST messages/send", (200, error))

    with pytest.raises(SendOutcomeUnknown):
        buzon.send_message("ana@example.com", "Hola", "Texto")
    assert len(gmail.de("POST messages/send")) == 1


def test_check_recipients_devuelve_las_direcciones_que_salen(buzon):
    assert buzon.check_recipients('"ana@x.com" <evil@y.com>', ['"x@y.com" <copia@y.com>']) == (
        "evil@y.com",
        ["copia@y.com"],
    )


# --- ronda 2: comparar el borrador por direcciones y saltos de línea, no por el texto crudo ---------


def _borrador_con(cabeceras_extra: list[dict], cuerpo: str = "Cuerpo viejo") -> dict:
    borrador = _borrador_de_respuesta(cuerpo)
    cabeceras = borrador["message"]["payload"]["headers"]
    cabeceras[0] = {"name": "To", "value": "Ana <ana@example.com>"}
    cabeceras.extend(cabeceras_extra)
    return borrador


def test_send_draft_acepta_nombre_en_el_destinatario(gmail, buzon):
    gmail.poner("GET drafts/d1", (200, _borrador_con([])))
    gmail.poner("POST messages/send", (200, {"id": "m9"}))
    gmail.poner("DELETE drafts/d1", (204, None))

    esperado = {"to": "ana@example.com", "cc": [], "subject": "Re: Asunto", "body": "Cuerpo viejo"}
    assert buzon.send_draft("d1", esperado) == "m9"


def test_send_draft_acepta_dos_copias(gmail, buzon):
    gmail.poner("GET drafts/d1", (200, _borrador_con([{"name": "Cc", "value": "a@example.com, b@example.com"}])))
    gmail.poner("POST messages/send", (200, {"id": "m9"}))
    gmail.poner("DELETE drafts/d1", (204, None))

    esperado = {
        "to": "ana@example.com",
        "cc": ["a@example.com", "b@example.com"],
        "subject": "Re: Asunto",
        "body": "Cuerpo viejo",
    }
    assert buzon.send_draft("d1", esperado) == "m9"


def test_send_draft_acepta_cuerpo_con_fin_de_linea_crlf(gmail, buzon):
    gmail.poner("GET drafts/d1", (200, _borrador_con([], cuerpo="Hola\r\nChau")))
    gmail.poner("POST messages/send", (200, {"id": "m9"}))
    gmail.poner("DELETE drafts/d1", (204, None))

    esperado = {"to": "ana@example.com", "cc": [], "subject": "Re: Asunto", "body": "Hola\nChau"}
    assert buzon.send_draft("d1", esperado) == "m9"
