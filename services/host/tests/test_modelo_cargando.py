"""Si el modelo local se está cargando, el agente espera en vez de fallar la corrida.

Prueba en la app del 17/11: la corrida run_05c8f6cf arrancó justo cuando Mellum subía a la placa
y falló entera con «503 Loading model». llama-server contesta eso mientras carga: hay que esperar.
"""

from __future__ import annotations

import asyncio

import httpx
import pytest

from daimon_host.agents import openai_agent
from daimon_host.agents.endpoints import AgentEndpoint

_REAL_SLEEP = asyncio.sleep
ENDPOINT = AgentEndpoint(base_url="http://local.test/v1", model="mellum2.1")
LOADING = {"error": {"message": "Loading model", "type": "unavailable_error", "code": 503}}
OK = {"choices": [{"message": {"role": "assistant", "content": "listo"}}]}


def _client(responses: list[httpx.Response], seen: list[int]) -> httpx.AsyncClient:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(1)
        return responses.pop(0) if len(responses) > 1 else responses[0]

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


async def _ask(client: httpx.AsyncClient) -> dict:
    async with client:
        return await openai_agent._post(client, ENDPOINT, [{"role": "user", "content": "hola"}], [], 64)


@pytest.fixture(autouse=True)
def sin_esperas(monkeypatch):
    monkeypatch.setattr(openai_agent, "LOADING_POLL_S", 0.0)


def test_espera_a_que_cargue_y_sigue(monkeypatch):
    monkeypatch.setattr(openai_agent, "LOADING_WAIT_S", 10.0)
    monkeypatch.setattr(openai_agent, "LOADING_POLL_S", 1.0)
    monkeypatch.setattr(openai_agent.asyncio, "sleep", lambda _s: _REAL_SLEEP(0))
    seen: list[int] = []
    client = _client(
        [httpx.Response(503, json=LOADING), httpx.Response(503, json=LOADING), httpx.Response(200, json=OK)], seen
    )
    data = asyncio.run(_ask(client))
    assert data["choices"][0]["message"]["content"] == "listo"
    assert len(seen) == 3


def test_si_no_termina_de_cargar_falla_con_el_motivo(monkeypatch):
    monkeypatch.setattr(openai_agent, "LOADING_WAIT_S", 3.0)
    monkeypatch.setattr(openai_agent, "LOADING_POLL_S", 1.0)
    monkeypatch.setattr(openai_agent.asyncio, "sleep", lambda _s: _REAL_SLEEP(0))
    seen: list[int] = []
    with pytest.raises(RuntimeError, match="Loading model"):
        asyncio.run(_ask(_client([httpx.Response(503, json=LOADING)], seen)))
    assert len(seen) == 4


def test_otro_503_no_se_espera():
    seen: list[int] = []
    with pytest.raises(RuntimeError, match="503"):
        asyncio.run(_ask(_client([httpx.Response(503, json={"error": "sin cupo"})], seen)))
    assert len(seen) == 1
