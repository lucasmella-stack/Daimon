"""El pensamiento del modelo vuelve con su llamada mientras dura el turno (9/11).

La guía de Gemma 4 lo dice sin vueltas: entre turnos el pensamiento se saca, pero ENTRE LLAMADAS
a herramientas de un mismo turno no, y un agente que encadena herramientas es un solo turno. La
plantilla oficial (la que sirve llama.cpp) rinde `reasoning_content` como canal de pensamiento en
los mensajes que vienen después del último del usuario. El agente lo tiraba: cada paso arrancaba
sin saber qué había razonado el anterior. Va detrás de `AgentEndpoint.keep_reasoning` porque cada
proveedor de nube trata ese campo a su manera.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
import pytest

from daimon_host.agents.context_budget import estimate_tokens, fit
from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.agents.openai_agent import run_tool_agent
from daimon_host.agents.workspace_tools import WorkspaceTools

PENSADO = "Primero leo a.py para ver qué define."


def _llamada(name: str, args: dict, call_id: str = "c1") -> dict:
    return {"id": call_id, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}


def _respuesta(content: str, tool_calls: list[dict] | None = None, pensado: str | None = None) -> dict:
    message: dict = {"role": "assistant", "content": content}
    if tool_calls:
        message["tool_calls"] = tool_calls
    if pensado is not None:
        message["reasoning_content"] = pensado
    return {
        "choices": [{"message": message, "finish_reason": "tool_calls" if tool_calls else "stop"}],
        "usage": {"prompt_tokens": 10, "completion_tokens": 5},
        "model": "m1",
    }


def _guion(*respuestas: dict) -> tuple[httpx.MockTransport, list[dict]]:
    enviados: list[dict] = []
    cola = list(respuestas)

    def handler(request: httpx.Request) -> httpx.Response:
        enviados.append(json.loads(request.content))
        return httpx.Response(200, json=cola.pop(0) if cola else _respuesta("Listo: no cambié nada."))

    return httpx.MockTransport(handler), enviados


def _correr(endpoint: AgentEndpoint, ws: Path, transport: httpx.MockTransport, **kw):
    return asyncio.run(
        run_tool_agent(
            endpoint=endpoint, tools=WorkspaceTools(root=ws), system="s", prompt="p", transport=transport, **kw
        )
    )


@pytest.fixture
def ws(tmp_path: Path) -> Path:
    (tmp_path / "a.py").write_text("x = 1\n", encoding="utf-8")
    return tmp_path


def _con_llamada_y_cierre() -> tuple[httpx.MockTransport, list[dict]]:
    return _guion(
        _respuesta("", [_llamada("file_read", {"path": "a.py"})], PENSADO),
        _respuesta("a.py define x.", None, "Ya lo leí: define x."),
    )


def test_con_keep_reasoning_el_pensamiento_vuelve_con_su_llamada(ws: Path):
    transport, enviados = _con_llamada_y_cierre()
    _correr(AgentEndpoint(base_url="http://m.test/v1", model="gemma", keep_reasoning=True), ws, transport)
    historia = enviados[1]["messages"]
    assert historia[2]["tool_calls"][0]["function"]["name"] == "file_read"
    assert historia[2]["reasoning_content"] == PENSADO
    assert historia[3]["role"] == "tool"


def test_sin_keep_reasoning_no_viaja_ningun_pensamiento(ws: Path):
    transport, enviados = _con_llamada_y_cierre()
    _correr(AgentEndpoint(base_url="http://m.test/v1", model="nube"), ws, transport)
    assert all("reasoning_content" not in m for pedido in enviados for m in pedido["messages"])


def test_una_llamada_sin_pensamiento_no_lleva_el_campo(ws: Path):
    transport, enviados = _guion(_respuesta("", [_llamada("file_read", {"path": "a.py"})]), _respuesta("ok"))
    _correr(AgentEndpoint(base_url="http://m.test/v1", model="gemma", keep_reasoning=True), ws, transport)
    assert all("reasoning_content" not in m for m in enviados[1]["messages"])


def test_con_el_texto_aparte_el_pensamiento_va_una_sola_vez_y_adelante(ws: Path):
    """La plantilla rinde pensamiento → texto → llamada: va en el primer mensaje del par."""
    transport, enviados = _guion(
        _respuesta("Voy a leer a.py.", [_llamada("file_read", {"path": "a.py"})], PENSADO),
        _respuesta("a.py define x."),
    )
    endpoint = AgentEndpoint(base_url="http://m.test/v1", model="gemma", split_tool_text=True, keep_reasoning=True)
    _correr(endpoint, ws, transport)
    historia = enviados[1]["messages"]
    assert historia[2] == {"role": "assistant", "content": "Voy a leer a.py.", "reasoning_content": PENSADO}
    assert historia[3]["tool_calls"] and "reasoning_content" not in historia[3]


def test_por_partes_el_pensamiento_tambien_se_junta(ws: Path):
    def sse(*trozos: dict) -> bytes:
        return ("".join(f"data: {json.dumps(t)}\n\n" for t in trozos) + "data: [DONE]\n\n").encode()

    pieza = {
        "index": 0,
        "id": "c1",
        "type": "function",
        "function": {"name": "file_read", "arguments": '{"path": "a.py"}'},
    }
    cuerpos = [
        sse(
            {"choices": [{"delta": {"reasoning_content": "Primero leo a.py "}}]},
            {"choices": [{"delta": {"reasoning_content": "para ver qué define."}}]},
            {"choices": [{"delta": {"tool_calls": [pieza]}}]},
            {"choices": [{"delta": {}, "finish_reason": "tool_calls"}]},
        ),
        sse(
            {"choices": [{"delta": {"content": "a.py define x."}}]},
            {"choices": [{"delta": {}, "finish_reason": "stop"}]},
        ),
    ]
    enviados: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        enviados.append(json.loads(request.content))
        return httpx.Response(200, content=cuerpos.pop(0), headers={"content-type": "text/event-stream"})

    vistos: list[str] = []

    async def on_delta(texto: str) -> None:
        vistos.append(texto)

    endpoint = AgentEndpoint(base_url="http://m.test/v1", model="gemma", keep_reasoning=True)
    _correr(endpoint, ws, httpx.MockTransport(handler), on_delta=on_delta)
    assert enviados[1]["messages"][2]["reasoning_content"] == PENSADO
    assert vistos == ["a.py define x."]  # el pensamiento no se le muestra a la persona como respuesta


# La ventana: el pensamiento guardado ocupa lugar y se cuenta; si no entra, lo viejo se va.


def test_el_pensamiento_guardado_cuenta_para_la_ventana():
    sin = [{"role": "assistant", "content": "", "tool_calls": [_llamada("file_read", {"path": "a.py"})]}]
    con = [{**sin[0], "reasoning_content": "x" * 3000}]
    assert estimate_tokens(con) - estimate_tokens(sin) == 1000


def _paso(i: int, pensado: str, resultado: str) -> list[dict]:
    return [
        {
            "role": "assistant",
            "content": "",
            "tool_calls": [_llamada("file_read", {"path": "a.py"}, f"c{i}")],
            "reasoning_content": pensado,
        },
        {"role": "tool", "tool_call_id": f"c{i}", "name": "file_read", "content": resultado},
    ]


def test_si_no_entra_se_va_el_pensamiento_viejo_y_queda_el_reciente():
    mensajes = [{"role": "system", "content": "s"}, {"role": "user", "content": "p"}]
    for i in range(6):
        mensajes += _paso(i, "p" * 3000, "r" * 200)  # resultados chicos: no hay nada que recortarles
    fit(mensajes, 3000)
    con = [i for i, m in enumerate(mensajes) if m.get("reasoning_content")]
    assert estimate_tokens(mensajes) <= 3000
    assert con and min(con) >= len(mensajes) - 4  # sólo quedan los del final
    assert all(m.get("tool_calls") for m in mensajes if m["role"] == "assistant")  # las llamadas no se tocan


def test_primero_se_recortan_los_resultados_y_el_pensamiento_queda():
    mensajes = [{"role": "system", "content": "s"}, {"role": "user", "content": "p"}]
    for i in range(6):
        mensajes += _paso(i, "p" * 300, "r" * 6000)
    fit(mensajes, 6000)
    assert estimate_tokens(mensajes) <= 6000
    assert all(m.get("reasoning_content") for m in mensajes if m["role"] == "assistant")


def test_el_pensamiento_reciente_no_se_toca_aunque_no_alcance():
    mensajes = [{"role": "system", "content": "s"}, {"role": "user", "content": "p"}]
    for i in range(6):
        mensajes += _paso(i, "p" * 3000, "r" * 200)
    fit(mensajes, 1500)  # ni sacando todo lo viejo entra: lo dice `estimate_tokens`, no se rompe lo último
    assert [i for i, m in enumerate(mensajes) if m.get("reasoning_content")] == [10, 12]
