"""El texto de los correos: cuerpo, charset, HTML a texto y cabeceras de respuesta.

Sin red ni disco. El HTML de prueba es hostil a propósito: nada de eso se ejecuta.
"""

from __future__ import annotations

import base64
import time

import pytest

from daimon_host.mail import gmail_text
from daimon_host.mail.gmail_text import html_to_text, message_body, reply_headers


def _b64(texto: str, charset: str = "utf-8") -> str:
    return base64.urlsafe_b64encode(texto.encode(charset)).decode("ascii")


def _parte(mime: str, texto: str, charset: str = "utf-8") -> dict:
    return {
        "mimeType": mime,
        "headers": [{"name": "Content-Type", "value": f'{mime}; charset="{charset}"'}],
        "body": {"size": len(texto), "data": _b64(texto, charset)},
    }


def _multipart(*partes: dict) -> dict:
    return {"mimeType": "multipart/alternative", "headers": [], "parts": list(partes)}


def _anidado(niveles: int, fondo: str) -> dict:
    payload = _parte("text/plain", fondo)
    for _ in range(niveles):
        payload = {"mimeType": "multipart/mixed", "headers": [], "parts": [payload]}
    return payload


def test_el_cuerpo_prefiere_texto_y_cae_a_html():
    assert message_body(_multipart(_parte("text/plain", "hola"), _parte("text/html", "<b>x</b>"))) == "hola"
    assert message_body(_multipart(_parte("text/html", "<p>x</p>"))) == "x"


def test_el_html_no_muestra_scripts():
    assert message_body(_parte("text/html", "<p>x</p><script>y()</script>")) == "x"


def test_html_a_texto_conserva_saltos_de_bloque():
    html = (
        "<html><head><title>Titulo</title><style>p{}</style></head><body>"
        "<p>Hola</p><script>y()</script><div>Linea 1</div><div>Linea 2</div>"
        "<br><br>Fin &amp; chau</body></html>"
    )

    assert html_to_text(html) == "Hola\nLinea 1\nLinea 2\n\nFin & chau"


def test_html_hostil_no_rompe():
    assert isinstance(html_to_text("<div><<<>&&&<![CDATA[x"), str)
    assert isinstance(html_to_text("<table><td>a<td>b</table>"), str)


def test_un_correo_roto_no_rompe():
    roto = {
        "mimeType": "text/plain",
        "headers": [{"name": "Content-Type", "value": "text/plain; charset=klingon-x"}],
        "body": {"data": "!!!no-base64!!!"},
    }

    assert isinstance(message_body(roto), str)
    assert message_body({"mimeType": "text/plain"}) == ""
    assert message_body({"mimeType": "text/plain", "body": {"data": 42}}) == ""
    assert isinstance(message_body({"parts": "no es lista"}), str)
    assert isinstance(message_body({"parts": [None, 3, {"parts": None}]}), str)


def test_multiparts_anidados_tienen_tope():
    assert message_body(_anidado(3, "fondo")) == "fondo"
    assert message_body(_anidado(30, "fondo")) == ""


def test_decodifica_el_charset_declarado():
    assert message_body(_parte("text/plain", "ñandú", charset="iso-8859-1")) == "ñandú"


def test_cabeceras_de_respuesta_siguen_la_cadena():
    assert reply_headers(
        {"message_id": "<b@example.com>", "references": "<a@example.com>", "in_reply_to": "<a@example.com>"}
    ) == {"In-Reply-To": "<b@example.com>", "References": "<a@example.com> <b@example.com>"}
    assert reply_headers({"message_id": "<b@example.com>"}) == {
        "In-Reply-To": "<b@example.com>",
        "References": "<b@example.com>",
    }
    assert reply_headers({"references": "<a@example.com>"}) == {}


def test_regex_de_message_ids_no_es_cuadratica():
    inicio = time.monotonic()
    reply_headers({"message_id": "<b@example.com>", "references": "<" * 80_000})
    assert time.monotonic() - inicio < 1.0


def test_html_con_muchos_menores_no_es_cuadratico():
    inicio = time.monotonic()
    html_to_text("<" * 80_000)
    assert time.monotonic() - inicio < 1.0


def test_elementos_ocultos_no_entran_al_texto():
    html = (
        '<p>visible</p><div hidden>secreto</div><span style="display: none">oculto</span>'
        '<span style="font-size:0">cero</span><p style="color:red">ok</p>'
        '<span style="visibility:hidden">x</span>'
        '<div style="display:none"><div>anidado</div>mas</div>despues'
    )
    assert html_to_text(html) == "visible\nok\ndespues"


@pytest.mark.parametrize(
    "html",
    [
        '<p>antes</p><span style="display:none">oculto<p>despues</p>',
        "<p>antes</p><div hidden>oculto<p>despues</p>",
    ],
)
def test_region_oculta_sin_cerrar_conserva_el_resto(html):
    texto = html_to_text(html)

    assert "antes" in texto
    assert "despues" in texto


def test_script_sin_cerrar_no_se_muestra():
    texto = html_to_text("<p>antes</p><script>var x = 1;")

    assert "antes" in texto
    assert "var x" not in texto


def test_si_el_parser_falla_no_quedan_etiquetas(monkeypatch):
    def roto(self, data):
        raise RuntimeError("roto")

    monkeypatch.setattr(gmail_text._ExtractorDeBloques, "feed", roto)

    texto = html_to_text("<p>hola <b>mundo</b></p>")
    assert "<" not in texto and ">" not in texto
    assert "hola" in texto and "mundo" in texto


def test_html_solo_se_convierte_si_no_hay_texto(monkeypatch):
    def no(html_content):
        raise AssertionError("no debía convertir el HTML")

    monkeypatch.setattr(gmail_text, "html_to_text", no)

    assert message_body(_multipart(_parte("text/plain", "hola"), _parte("text/html", "<b>x</b>"))) == "hola"


def test_html_se_capa_antes_de_parsear():
    html = "a " * 1_500_000 + "ZZZFIN"

    assert "ZZZFIN" not in message_body(_parte("text/html", html))
