"""El resultado de una cuenta lo escribe la calculadora, no el modelo (19/11/2026).

En la app, «3 remeras a 2.350 con 18 % de descuento» dio 6.781 dos veces seguidas con la
calculadora habiendo resuelto 5.781: el modelo chico copia mal el número que se le entrega.
Medido aislando ese paso (72 respuestas por brazo): 57 bien con la consigna de entonces, 60 con la
mejor que se probó. Ninguna consigna lo arregla; el número se escribe sin pasar por el modelo.
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.routes.chat_turn import _solved_by_a_tool
from daimon_host.server import create_app
from daimon_host.tools.calculator import answer_text


class CopiaMal:
    """Un modelo local que, si le toca escribir el número, lo escribe mal (como el de verdad)."""

    name = "copia-mal"
    model_id = "local-chico"

    def __init__(self) -> None:
        self.calls = 0

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.calls += 1
        return BackendResult(content="El resultado es 6.781.", model_id=self.model_id, confidence=0.9)


def _ask(local: CopiaMal, pregunta: str, **extra) -> dict:
    client = TestClient(create_app(local_backend=local, cloud_backend=None))
    response = client.post(
        "/v1/chat/completions",
        json={"model": "local", "routing_mode": "local", "messages": [{"role": "user", "content": pregunta}], **extra},
    )
    assert response.status_code == 200
    return response.json()


def test_la_respuesta_lleva_el_numero_de_la_calculadora_y_la_cuenta_que_se_hizo():
    assert answer_text({"expresion": "3 * 2350 * (1 - 0.18)", "resultado": "5.781", "exacto": True}) == (
        "Da 5.781.\n\n`3 * 2350 * (1 - 0.18) = 5.781`"
    )


def test_dice_cuando_es_aproximado_la_fraccion_y_el_redondeo():
    assert answer_text({"resultado": "1,4142135624", "exacto": False}) == "Da aproximadamente 1,4142135624."
    # Decimales que no terminan y número chico: va el largo, avisando.
    texto = answer_text(
        {"expresion": "1/3", "resultado": "0,3333333333", "exacto": True, "fraccion": "1/3", "redondeado": True}
    )
    assert texto.startswith("Da 0,3333333333. Como fracción, 1/3. Está redondeado: los decimales siguen.")


def test_decimales_que_no_terminan_primero_a_dos_decimales():
    """Medido de punta a punta: «98765 dividido 35, con dos decimales» salía con diez decimales."""
    texto = answer_text(
        {
            "expresion": "98765 / 35",
            "resultado": "2.821,8571428571",
            "exacto": True,
            "fraccion": "19753/7",
            "redondeado": True,
        }
    )
    assert texto.startswith("Da 2.821,86 (con más decimales, 2.821,8571428571). Como fracción, 19753/7.")
    assert "Está redondeado" not in texto
    # Un decimal corto y exacto queda como está.
    assert answer_text({"resultado": "160.114,5", "exacto": True}) == "Da 160.114,5."


def test_una_cuenta_que_fallo_no_tiene_respuesta_escrita_y_contesta_el_modelo():
    assert answer_text({"expresion": "1/0", "error": "división por cero"}) is None
    assert _solved_by_a_tool([{"tool": "calcular", "ok": True, "result": {"expresion": "1/0", "error": "x"}}]) is None
    assert _solved_by_a_tool([{"tool": "calcular", "ok": False, "error": "x"}]) is None
    assert _solved_by_a_tool([{"tool": "idott", "ok": True, "result": {"resultado": "5"}}]) is None
    assert _solved_by_a_tool(None) is None


def test_en_el_chat_local_el_modelo_no_llega_a_copiar_mal_el_resultado(isolated_user_config):
    local = CopiaMal()

    body = _ask(local, "¿Cuánto es 4387 por 219?")

    assert body["choices"][0]["message"]["content"].startswith("Da 960.753.")
    assert "6.781" not in body["choices"][0]["message"]["content"]
    assert local.calls == 0
    assert body["daimon"]["tool_calls"][0]["result"]["resultado"] == "960.753"


def test_sin_cuenta_contesta_el_modelo_como_siempre(isolated_user_config):
    local = CopiaMal()

    body = _ask(local, "Contame qué es un kernel.")

    assert body["choices"][0]["message"]["content"] == "El resultado es 6.781."
    assert local.calls == 1


def test_en_streaming_llega_el_numero_exacto(isolated_user_config):
    local = CopiaMal()
    client = TestClient(create_app(local_backend=local, cloud_backend=None))

    with client.stream(
        "POST",
        "/v1/chat/completions",
        json={
            "model": "local",
            "routing_mode": "local",
            "stream": True,
            "messages": [{"role": "user", "content": "¿Cuánto es 4387 por 219?"}],
        },
    ) as response:
        cuerpo = "".join(response.iter_text())

    assert "960.753" in cuerpo and "6.781" not in cuerpo
    assert local.calls == 0
