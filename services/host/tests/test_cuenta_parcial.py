"""Una cuenta leída a medias no se da por respuesta (20/11/2026).

En la ventana real, recién mergeado el camino sin modelo: «¿Cuánto es 23 por 7.650 menos el 9 %?»
contestó «Da 175.950.» La calculadora resolvió el pedazo que entendió (`23*7650`) y lo demás
(«menos el 9 %») quedó afuera; antes ese pedazo era una pista para el modelo, y desde el 19/11 era
la respuesta entera, con confianza 1. En los bots, el mismo pedazo salía como «Corrección de la
calculadora» debajo de una respuesta que estaba bien.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from daimon_host import chat_pipeline as cp
from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.routes.chat_turn import _solved_by_a_tool
from daimon_host.server import create_app
from daimon_host.tools.calc_guard import solved_in, with_exact_result
from daimon_host.tools.calculator import find_calculation

A_MEDIAS = "¿Cuánto es 23 por 7.650 con el 9 % de comisión descontado?"
LA_DE_LA_VENTANA = "¿Cuánto es 23 por 7.650 menos el 9 %?"


class Contesta:
    name = "contesta"
    model_id = "local-chico"

    def __init__(self) -> None:
        self.seen: list[list[ChatMessage]] = []

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.seen.append(messages)
        return BackendResult(content="Son 160.114,5.", model_id=self.model_id, confidence=0.9)


def _ask(local: Contesta, pregunta: str) -> dict:
    client = TestClient(create_app(local_backend=local, cloud_backend=None))
    response = client.post(
        "/v1/chat/completions",
        json={"model": "local", "routing_mode": "local", "messages": [{"role": "user", "content": pregunta}]},
    )
    assert response.status_code == 200
    return response.json()


@pytest.mark.parametrize(
    "mensaje",
    [
        A_MEDIAS,
        "¿Cuánto es 2+2 y cuánto es 3+3?",
        "Calculá el doble de 45 + 5",
        "¿Cuánto es la mitad de 300 * 4?",
        "¿Cuánto es 1.200 por 3 con un 21 por ciento de IVA?",
    ],
)
def test_si_queda_cuenta_afuera_de_lo_que_resolvio_lo_dice(mensaje):
    assert find_calculation(mensaje)["parcial"] is True


@pytest.mark.parametrize(
    "mensaje",
    [
        "¿Cuánto es 4387 por 219?",
        "¿Cuánto es el 15 % de 48.900?",
        "Calculá la raíz cuadrada de 144 más 3 al cuadrado, por favor.",
        "cuanto da (1.500,25 + 300) / 4",
    ],
)
def test_una_cuenta_escrita_entera_no_es_parcial(mensaje):
    found = find_calculation(mensaje)
    assert found["resultado"]
    assert "parcial" not in found


def test_una_cuenta_parcial_no_tiene_respuesta_escrita():
    parcial = {"expresion": "23*7650", "resultado": "175.950", "exacto": True, "parcial": True}
    assert _solved_by_a_tool([{"tool": "calcular", "ok": True, "result": parcial}]) is None


def test_en_el_chat_la_cuenta_a_medias_la_termina_de_leer_el_modelo(monkeypatch, isolated_user_config):
    """Con la cuenta escrita a medias, el modelo escribe la expresión entera y la calculadora la resuelve."""
    monkeypatch.setattr(
        cp,
        "calculation_from_statement",
        lambda _texto: {"expresion": "23*7650*(100-9)/100", "resultado": "160.114,5", "exacto": True},
    )
    local = Contesta()

    body = _ask(local, A_MEDIAS)

    content = body["choices"][0]["message"]["content"]
    assert content.startswith("Da 160.114,5.")
    assert "175.950" not in content
    assert local.seen == []


def test_si_el_modelo_no_arma_la_cuenta_contesta_el_y_sabe_que_el_dato_es_una_parte(monkeypatch, isolated_user_config):
    monkeypatch.setattr(cp, "calculation_from_statement", lambda _texto: None)
    local = Contesta()

    body = _ask(local, A_MEDIAS)

    assert body["choices"][0]["message"]["content"] == "Son 160.114,5."
    assert len(local.seen) == 1
    dato = next(m.content for m in local.seen[0] if m.role == "system" and "calcular" in str(m.content))
    assert "175950" in dato.replace(".", "") and "only part" in dato


def test_en_un_bot_la_cuenta_a_medias_no_corrige_una_respuesta_que_esta_bien():
    assert solved_in(A_MEDIAS) is None
    assert with_exact_result("Da 160.114,5.", solved_in(A_MEDIAS)) == "Da 160.114,5."
    # La cuenta escrita entera se sigue corrigiendo.
    assert with_exact_result("Da 7335,5.", solved_in("¿Cuánto es el 15 % de 48.900?")).endswith("= 7.335")


@pytest.mark.parametrize(
    ("mensaje", "resultado"),
    [
        (LA_DE_LA_VENTANA, "160.114,5"),
        ("¿Cuánto es 1.500 más el 21 %?", "1.815"),
        ("cuánto es 86400 menos 35%", "56.160"),
        ("¿Cuánto da 12.990 por 4 más un 12 por ciento?", "58.195,2"),
    ],
)
def test_mas_o_menos_un_porcentaje_se_aplica_sobre_lo_anterior(mensaje, resultado):
    """«X menos el 9 %» es X con 9 % menos: una regla fija, porque el modelo la arma mal.

    Medido el 20/11/2026: para «23 por 7.650 menos el 9 %» escribió `23*7650 - 9*23*100/100` y para
    «1.500 más el 21 %», `1500 + (1.500*21/100)`.
    """
    found = find_calculation(mensaje)
    assert found["resultado"] == resultado
    assert "parcial" not in found


def test_un_porcentaje_despues_de_una_suma_no_se_adivina():
    """«100 más 50 menos el 10 %» puede leerse de dos maneras: queda parcial y la arma el modelo."""
    assert find_calculation("¿Cuánto es 100 más 50 menos el 10 %?").get("parcial") is True
    # «menos el 10 % de 50» es otra cuenta (el porcentaje es de 50, no de lo anterior).
    assert find_calculation("¿Cuánto es 100 menos el 10 % de 50?").get("resultado") != "90"


def test_al_modelo_el_enunciado_le_llega_con_los_numeros_sin_puntos_de_miles():
    """Con «1.500» a la vista el modelo lo copió tal cual a la expresión, donde vale 1,5."""
    from daimon_host.tools import word_problem as wp

    visto: list[str] = []

    def ask(pregunta: str) -> str:
        visto.append(pregunta)
        return '{"expresion": "3*2350*(1-0.18)"}'

    r = wp.calculation_from_statement(
        "Compré 3 remeras a 2.350 con 18 % de descuento y 1.249.999,50 de envío. ¿Cuánto pago?", ask=ask
    )

    assert r["resultado"] == "5.781"
    assert "2350" in visto[0] and "2.350" not in visto[0]
    assert "1249999.50" in visto[0]


def test_la_fraccion_se_muestra_solo_si_los_decimales_no_terminan():
    """«Da 160.114,5. Como fracción, 320229/2.» no le sirve a nadie: el decimal ya es exacto."""
    from daimon_host.tools.calculator import answer_text, describe, evaluate

    assert answer_text({"expresion": "x", **describe(evaluate("23*7650*91/100"))}).startswith("Da 160.114,5.\n")
    assert "Como fracción, 1/3." in answer_text(describe(evaluate("1/3")))
