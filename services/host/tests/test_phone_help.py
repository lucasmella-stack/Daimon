"""La Ayuda del teléfono."""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.chat_support import ChatTurnComplete
from daimon_host.escalation import ResolvedReply
from daimon_host.phone.help import build_phone_help_router


def _client(answer: str | None, seen: list) -> TestClient:
    def run_turn(req):  # noqa: ANN001, ANN202 - turno de mentira
        seen.append(req)
        if answer is not None:
            yield ChatTurnComplete(
                resolved=ResolvedReply(content=answer, finish_reason="stop", source="local", model_id="m"), daimon={}
            )

    app = FastAPI()
    app.include_router(build_phone_help_router(run_turn))
    return TestClient(app)


def test_pregunta_sin_modulos_ni_modelo_elegido_y_devuelve_la_explicacion() -> None:
    seen: list = []
    res = _client("  Ese botón abre el panel.  ", seen).post(
        "/v1/phone/help", json={"system": "Enseñás a usar Daimon.", "question": "¿Qué es Abrir el panel?"}
    )
    assert res.json() == {"answer": "Ese botón abre el panel."}
    req = seen[0]
    assert req.knowledge is False and req.stream is False and req.max_tokens == 1200
    assert req.remember is False, "una pregunta sobre la app no va a la memoria de la persona"
    assert req.model is None and req.cloud_model is None and req.routing_mode is None
    assert [m.role for m in req.messages] == ["system", "user"]


def test_sin_respuesta_del_modelo_dice_que_no_hay() -> None:
    assert _client(None, []).post("/v1/phone/help", json={"system": "x", "question": "y"}).json() == {"answer": None}


def test_no_deja_elegir_modelo_ni_mandar_de_mas() -> None:
    seen: list = []
    client = _client("ok", seen)
    # Lo que no es consigna ni pregunta se ignora: el modelo lo decide el host.
    client.post("/v1/phone/help", json={"system": "x", "question": "y", "model": "caro", "cloud_model": "caro"})
    assert seen[0].model is None and seen[0].cloud_model is None
    assert client.post("/v1/phone/help", json={"system": "x", "question": "y" * 1501}).status_code == 422
    assert client.post("/v1/phone/help", json={"system": "", "question": "y"}).status_code == 422
