"""Cuando el mensaje sólo afirma un día de la semana y le erra, contesta el reloj y no el modelo.

Medido el 29/11/2026 (domingo) con el modelo local de verdad: a «Hoy es lunes, ¿no?» contestó
«Sí, hoy es lunes 30 de noviembre de 2026» tres de tres veces, con la fecha correcta adelante y con
un «OJO, no es así» también. Le da la razón a quien pregunta. Como con las cuentas, la respuesta la
escribe el host (`daimon-tools/src/clock/dates.rs`, `correction`).
"""

from __future__ import annotations

import json

from fastapi.testclient import TestClient

from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.routes.chat_turn import _said_first_by_a_tool, _solved_by_a_tool
from daimon_host.server import create_app
from daimon_host.tools.registry import build_default_registry

HECHOS = {"hoy": "domingo 29 de noviembre de 2026", "hora": "01:07", "zona": "Europe/Madrid"}
CORRECCION = "No: hoy es domingo 29 de noviembre de 2026."


class DaLaRazon:
    """Un modelo local complaciente, como el de verdad."""

    name = "da-la-razon"
    model_id = "local-chico"

    def __init__(self) -> None:
        self.calls = 0

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.calls += 1
        return BackendResult(
            content="Sí, hoy es lunes 30 de noviembre de 2026.", model_id=self.model_id, confidence=0.9
        )


def _ask(local: DaLaRazon, pregunta: str, resultado: dict) -> dict:
    def host_rs(_url: str, _payload: dict) -> dict:
        return {"tool": "reloj", "result": resultado, "say": "Dato del reloj de la casa: hoy es domingo."}

    app = create_app(local_backend=local, cloud_backend=None, tool_registry=build_default_registry(clock_post=host_rs))
    response = TestClient(app).post(
        "/v1/chat/completions",
        json={"model": "local", "routing_mode": "local", "messages": [{"role": "user", "content": pregunta}]},
    )
    assert response.status_code == 200
    return response.json()


def test_con_la_respuesta_ya_escrita_contesta_el_reloj_y_el_modelo_no_se_llama():
    local = DaLaRazon()
    respuesta = _ask(local, "Hoy es lunes, ¿no?", {**HECHOS, "respuesta": CORRECCION})
    assert respuesta["choices"][0]["message"]["content"] == CORRECCION
    assert local.calls == 0


def test_sin_respuesta_escrita_contesta_el_modelo_con_el_dato_del_reloj():
    local = DaLaRazon()
    respuesta = _ask(local, "¿Qué día es hoy?", dict(HECHOS))
    assert respuesta["choices"][0]["message"]["content"].startswith("Sí, hoy es lunes")
    assert local.calls == 1


def test_solo_vale_la_respuesta_del_reloj_y_si_trae_texto():
    reloj = {"tool": "reloj", "ok": True, "result": {**HECHOS, "respuesta": CORRECCION}}
    assert _solved_by_a_tool([reloj]) == CORRECCION
    assert _solved_by_a_tool([{**reloj, "result": {**HECHOS, "respuesta": "   "}}]) is None
    assert _solved_by_a_tool([{**reloj, "result": {**HECHOS, "respuesta": 7}}]) is None
    assert _solved_by_a_tool([{**reloj, "ok": False}]) is None
    # Otra herramienta con un campo que se llama igual no contesta por el modelo.
    assert _solved_by_a_tool([{"tool": "idott", "ok": True, "result": {"respuesta": "cualquier cosa"}}]) is None


# --- El aviso: un día mal afirmado en un mensaje que además pide otra cosa (29/11/2026) ---------
#
# Lucas: «solucionalo sí o sí». Si el mensaje trae algo más que la afirmación, el host no sabe
# contestar el resto; pero la corrección tampoco puede quedar en manos del modelo, que le da la
# razón a quien escribe. El host la escribe adelante y el modelo contesta lo demás.

AVISO = "Ojo: hoy no es lunes, es domingo 29 de noviembre de 2026."
LARGO = "Como hoy es lunes, arranco la dieta. ¿Qué desayuno me recomendás?"


class SigueLaCorriente(DaLaRazon):
    """Contesta el resto sin corregir nada, y sabe escribir de a poco."""

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.calls += 1
        return BackendResult(content="Probá avena con fruta.", model_id=self.model_id, confidence=0.9)

    def generate_stream(self, messages: list[ChatMessage], model: str | None = None, **_kwargs):
        self.calls += 1
        yield from ("Probá ", "avena ", "con fruta.")
        return BackendResult(content="Probá avena con fruta.", model_id=self.model_id, confidence=0.9)


class Nube:
    name = "nube"
    model_id = "nube-grande"

    def __init__(self) -> None:
        self.calls = 0

    def generate_for_model(self, messages: list[ChatMessage], model: str | None = None, **_kwargs) -> BackendResult:
        self.calls += 1
        return BackendResult(content="Te recomiendo yogur con nueces.", model_id=model or self.model_id)

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        return self.generate_for_model(messages)


class CopiaElAviso(SigueLaCorriente):
    """Como el modelo de verdad cuando se le pide: empieza su respuesta con el aviso."""

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.calls += 1
        return BackendResult(content=f"{AVISO}\n\nProbá avena con fruta.", model_id=self.model_id, confidence=0.9)

    def generate_stream(self, messages: list[ChatMessage], model: str | None = None, **_kwargs):
        self.calls += 1
        yield from (
            "Ojo: hoy no ",
            "es lunes, es domingo 29 de noviembre",
            " de 2026.",
            "\n\n",
            "Probá ",
            "avena con fruta.",
        )
        return BackendResult(content=f"{AVISO}\n\nProbá avena con fruta.", model_id=self.model_id, confidence=0.9)


def _cliente(local, nube, resultado: dict | None, tmp_path=None) -> TestClient:
    def host_rs(_url: str, _payload: dict) -> dict:
        if resultado is None:
            return {"tool": None}
        return {"tool": "reloj", "result": resultado, "say": "Dato del reloj de la casa: hoy es domingo."}

    extra = {"config_path": tmp_path / "host.json"} if tmp_path else {}
    app = create_app(
        local_backend=local, cloud_backend=nube, tool_registry=build_default_registry(clock_post=host_rs), **extra
    )
    return TestClient(app)


def _contenido(cliente: TestClient, pregunta: str, modo: str) -> str:
    response = cliente.post(
        "/v1/chat/completions",
        json={"model": "local", "routing_mode": modo, "messages": [{"role": "user", "content": pregunta}]},
    )
    assert response.status_code == 200
    return response.json()["choices"][0]["message"]["content"]


def test_el_aviso_va_adelante_de_lo_que_conteste_el_modelo_local():
    local = SigueLaCorriente()
    contenido = _contenido(_cliente(local, None, {**HECHOS, "aviso": AVISO}), LARGO, "local")
    assert contenido == f"{AVISO}\n\nProbá avena con fruta."
    assert local.calls == 1


def test_sin_aviso_la_respuesta_del_modelo_va_sola():
    local = SigueLaCorriente()
    assert _contenido(_cliente(local, None, dict(HECHOS)), LARGO, "local") == "Probá avena con fruta."


def test_escribiendo_de_a_poco_el_aviso_sale_antes_de_la_primera_palabra_del_modelo():
    local = SigueLaCorriente()
    cliente = _cliente(local, None, {**HECHOS, "aviso": AVISO})
    response = cliente.post(
        "/v1/chat/completions",
        json={
            "model": "local", "routing_mode": "local", "stream": True,
            "messages": [{"role": "user", "content": LARGO}],
        },
    )  # fmt: skip
    assert response.status_code == 200
    cuadros = [
        json.loads(linea[6:])
        for linea in response.text.splitlines()
        if linea.startswith("data: ") and linea != "data: [DONE]"
    ]
    pedazos = [
        opcion["delta"]["content"]
        for cuadro in cuadros
        for opcion in cuadro.get("choices", [])
        if opcion.get("delta", {}).get("content")
    ]
    assert pedazos[0] == f"{AVISO}\n\n"
    assert "".join(pedazos) == f"{AVISO}\n\nProbá avena con fruta."
    # Lo que se fue escribiendo es lo que queda: nadie tiene que reemplazarlo al cierre.
    assert '"replacement"' not in response.text


def _pedazos(cliente: TestClient, pregunta: str) -> tuple[list[str], str]:
    response = cliente.post(
        "/v1/chat/completions",
        json={"model": "local", "routing_mode": "local", "stream": True, "messages": [{"role": "user", "content": pregunta}]},
    )  # fmt: skip
    assert response.status_code == 200
    pedazos = []
    for linea in response.text.splitlines():
        if not linea.startswith("data: ") or linea == "data: [DONE]":
            continue
        for opcion in json.loads(linea[6:]).get("choices", []):
            if opcion.get("delta", {}).get("content"):
                pedazos.append(opcion["delta"]["content"])
    return pedazos, response.text


def test_si_el_modelo_repite_el_aviso_queda_una_sola_vez():
    # Medido con el modelo local: con el aviso entre comillas adelante, lo copia al empezar.
    local = CopiaElAviso()
    contenido = _contenido(_cliente(local, None, {**HECHOS, "aviso": AVISO}), LARGO, "local")
    assert contenido == f"{AVISO}\n\nProbá avena con fruta."


def test_escribiendo_de_a_poco_el_aviso_repetido_tampoco_sale_dos_veces():
    pedazos, cuerpo = _pedazos(_cliente(CopiaElAviso(), None, {**HECHOS, "aviso": AVISO}), LARGO)
    assert pedazos[0] == f"{AVISO}\n\n"
    assert "".join(pedazos) == f"{AVISO}\n\nProbá avena con fruta."
    assert '"replacement"' not in cuerpo


def test_en_siempre_nube_el_aviso_tambien_va_adelante(tmp_path):
    local, nube = SigueLaCorriente(), Nube()
    cliente = _cliente(local, nube, {**HECHOS, "aviso": AVISO}, tmp_path)
    cliente.put("/v1/policy", json={"mode": "cloud_always"})
    assert _contenido(cliente, LARGO, "cloud") == f"{AVISO}\n\nTe recomiendo yogur con nueces."
    assert (nube.calls, local.calls) == (1, 0)


# --- «Siempre nube»: lo que una herramienta ya resolvió entero no pasa por ningún modelo --------


def test_en_siempre_nube_la_correccion_entera_la_da_el_reloj_y_la_nube_no_se_llama(tmp_path):
    local, nube = SigueLaCorriente(), Nube()
    cliente = _cliente(local, nube, {**HECHOS, "respuesta": CORRECCION}, tmp_path)
    cliente.put("/v1/policy", json={"mode": "cloud_always"})
    assert _contenido(cliente, "Hoy es lunes, ¿no?", "cloud") == CORRECCION
    assert (nube.calls, local.calls) == (0, 0)


def test_en_siempre_nube_la_cuenta_la_escribe_la_calculadora_y_la_nube_no_se_llama(tmp_path):
    local, nube = SigueLaCorriente(), Nube()
    cliente = _cliente(local, nube, None, tmp_path)
    cliente.put("/v1/policy", json={"mode": "cloud_always"})
    contenido = _contenido(cliente, "¿Cuánto es 1234 * 5678?", "cloud")
    assert "7.006.652" in contenido
    assert (nube.calls, local.calls) == (0, 0)


def test_en_siempre_nube_lo_que_no_resolvio_ninguna_herramienta_sigue_yendo_a_la_nube(tmp_path):
    local, nube = SigueLaCorriente(), Nube()
    cliente = _cliente(local, nube, None, tmp_path)
    cliente.put("/v1/policy", json={"mode": "cloud_always"})
    assert _contenido(cliente, "Contame un chiste corto", "cloud") == "Te recomiendo yogur con nueces."
    assert (nube.calls, local.calls) == (1, 0)


def test_el_aviso_sale_del_reloj_y_solo_si_trae_texto():
    assert _said_first_by_a_tool([{"tool": "reloj", "ok": True, "result": {"aviso": f" {AVISO} "}}]) == AVISO
    assert _said_first_by_a_tool([{"tool": "reloj", "ok": True, "result": {"aviso": "  "}}]) is None
    assert _said_first_by_a_tool([{"tool": "reloj", "ok": False, "result": {"aviso": AVISO}}]) is None
    assert _said_first_by_a_tool([{"tool": "calcular", "ok": True, "result": {"aviso": AVISO}}]) is None
    assert _said_first_by_a_tool(None) is None
