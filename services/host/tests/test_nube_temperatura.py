"""18/12: con SubQ en Nube, todos los turnos los contestaba el local sin avisar.

SubQ (un modelo que razona, como la serie o de OpenAI) rechaza cualquier `temperature` que no
sea 1 con un 400, y Daimon siempre mandaba 0,2. El pedido se rehace sin temperatura y la conexión
se acuerda para no fallar de nuevo.
"""

from __future__ import annotations

import json

import httpx
import pytest

from daimon_host.backends import ChatMessage
from daimon_host.backends.cloud import CloudBackendError, OpenAICompatBackend
from daimon_host.provider_connections import ProviderConnectionStore, ProviderGateway

REJECTED = {
    "error": {
        "message": "Unsupported value: 'temperature' must be 1.",
        "type": "invalid_request_error",
        "code": "unsupported_value",
        "param": "temperature",
    }
}


def _subq(seen: list[dict], reject=REJECTED):
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        seen.append(body)
        if "temperature" in body and body["temperature"] != 1:
            return httpx.Response(400, json=reject)
        if body.get("stream"):
            chunks = [{"model": "subq-savant-1.4", "choices": [{"delta": {"content": text}}]} for text in ("Ho", "la")]
            sse = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})
        return httpx.Response(200, json={"model": "subq-savant-1.4", "choices": [{"message": {"content": "Hola"}}]})

    return httpx.MockTransport(handler)


@pytest.fixture()
def wire(monkeypatch):
    """Los pedidos de la nube salen por un transporte falso (el backend usa httpx.post/stream)."""

    def install(transport: httpx.MockTransport) -> None:
        client = httpx.Client(transport=transport)
        monkeypatch.setattr(httpx, "post", lambda url, **kw: client.post(url, **kw))
        monkeypatch.setattr(httpx, "stream", lambda method, url, **kw: client.stream(method, url, **kw))

    return install


def _backend() -> OpenAICompatBackend:
    return OpenAICompatBackend("https://api.subq.test/v1", "subq-savant-1.4", api_key="k" * 20)


def test_si_rechaza_la_temperatura_la_rehace_sin_ella_y_se_acuerda(wire) -> None:
    seen: list[dict] = []
    wire(_subq(seen))
    backend = _backend()
    assert backend.generate([ChatMessage(role="user", content="hola")]).content == "Hola"
    assert [("temperature" in body) for body in seen] == [True, False]
    backend.generate([ChatMessage(role="user", content="hola")])
    assert "temperature" not in seen[-1], "la segunda ya sale sin temperatura"
    assert len(seen) == 3


def test_por_partes_tambien_la_rehace_sin_temperatura(wire) -> None:
    seen: list[dict] = []
    wire(_subq(seen))
    stream = _backend().generate_stream([ChatMessage(role="user", content="hola")])
    deltas = []
    while True:
        try:
            deltas.append(next(stream))
        except StopIteration as done:
            result = done.value
            break
    assert deltas == ["Ho", "la"] and result.content == "Hola"
    assert [("temperature" in body) for body in seen] == [True, False]


def test_otro_400_no_se_reintenta(wire) -> None:
    seen: list[dict] = []
    other = {"error": {"message": "model not found", "param": "model"}}
    wire(_subq(seen, reject=other))
    with pytest.raises(CloudBackendError):
        _backend().generate([ChatMessage(role="user", content="hola")])
    assert len(seen) == 1


def test_probar_la_conexion_tambien_la_rehace_sin_temperatura(tmp_path) -> None:
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    created = store.create(
        provider="custom",
        label="SubQ",
        base_url="https://api.subq.test/v1",
        default_model="subq-savant-1.4",
        api_key="k" * 20,
    )
    seen: list[dict] = []
    result = ProviderGateway(store, transport=_subq(seen)).probe(created["id"])
    assert result["ok"] is True, result
    assert [("temperature" in body) for body in seen] == [True, False]
