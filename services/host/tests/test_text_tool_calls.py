"""Llamadas a herramientas que el servidor dejó como texto: se recuperan si están completas y bien formadas.

10/11/2026: Nanbeige4.2-3B escribe `<tool_call><function=…><parameter=…>` y el llama-server de su
fork a veces no lo convierte (un espacio después de `<tool_call>` alcanza). El agente lo contaba como
«escribió la llamada como texto» y cortaba la corrida: 5 de los primeros 6 intentos del banco.
"""

from __future__ import annotations

import asyncio
import json

import httpx

from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.agents.openai_agent import run_tool_agent
from daimon_host.agents.text_tool_calls import recover_tool_calls

NOMBRES = ("file_read", "file_edit", "list_dir", "run_command")


def _args(call: dict) -> dict:
    return json.loads(call["function"]["arguments"])


def test_a_complete_xml_call_is_recovered():
    texto = "<tool_call>  <function=list_dir>\n<parameter=path>\n/app\n</parameter>\n</function>\n</tool_call>"

    (call,) = recover_tool_calls(texto, NOMBRES)

    assert call["type"] == "function" and call["function"]["name"] == "list_dir"
    assert _args(call) == {"path": "/app"}
    assert call["id"]


def test_multiline_values_keep_their_inner_lines_and_indentation():
    viejo = "    def resumen(self):\n        return 1\n"
    texto = (
        "<tool_call>   \n<function=file_edit>\n<parameter=path>\napp/almacen.py\n</parameter>\n"
        f"<parameter=old>\n{viejo}</parameter>\n<parameter=new>\n    def resumen(self):\n        return 2\n</parameter>\n"
        "</function>\n</tool_call>"
    )

    (call,) = recover_tool_calls(texto, NOMBRES)

    assert _args(call) == {
        "path": "app/almacen.py",
        "old": viejo.rstrip("\n"),
        "new": "    def resumen(self):\n        return 2",
    }


def test_several_calls_in_one_message_come_out_in_order_with_different_ids():
    texto = (
        "<tool_call><function=file_read><parameter=path>a.py</parameter></function></tool_call>\n"
        "<tool_call><function=file_read><parameter=path>b.py</parameter></function></tool_call>"
    )

    calls = recover_tool_calls(texto, NOMBRES)

    assert [_args(c)["path"] for c in calls] == ["a.py", "b.py"]
    assert calls[0]["id"] != calls[1]["id"]


def test_a_call_cut_before_its_end_is_not_recovered():
    """Una edición a medias no se ejecuta: le faltaría parte del archivo."""
    texto = "<tool_call>\n<function=file_edit>\n<parameter=path>\na.py\n</parameter>\n<parameter=new>\n    def resumen(self) -> tu"

    assert recover_tool_calls(texto, NOMBRES) == []


def test_a_tool_that_does_not_exist_is_not_recovered():
    texto = "<tool_call><function=borrar_todo><parameter=path>/</parameter></function></tool_call>"

    assert recover_tool_calls(texto, NOMBRES) == []


def test_if_one_call_of_the_message_is_bad_none_is_recovered():
    texto = (
        "<tool_call><function=file_read><parameter=path>a.py</parameter></function></tool_call>\n"
        "<tool_call><function=file_edit><parameter=path>a.py</parameter><parameter=new>cort"
    )

    assert recover_tool_calls(texto, NOMBRES) == []


def test_plain_text_and_json_examples_are_left_alone():
    assert recover_tool_calls("Listo: edité a.py y corrí las pruebas.", NOMBRES) == []
    assert recover_tool_calls('Podés llamar así: {"name": "file_read"}', NOMBRES) == []


def test_a_call_without_parameters_is_recovered_empty():
    (call,) = recover_tool_calls("<tool_call><function=list_dir></function></tool_call>", NOMBRES)

    assert _args(call) == {}


class _Tools:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []

    def names(self) -> tuple[str, ...]:
        return ("list_dir",)

    async def call(self, name: str, args: dict) -> str:
        self.calls.append((name, args))
        return "add.py"


def _correr(*contenidos: str):
    sent: list[dict] = []
    guion = [httpx.Response(200, json={"choices": [{"message": {"content": c}}]}) for c in contenidos]

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return guion.pop(0)

    tools = _Tools()
    outcome = asyncio.run(
        run_tool_agent(
            endpoint=AgentEndpoint(base_url="http://modelo.test/v1", model="m1"),
            tools=tools,
            system="s",
            prompt="mirá qué hay",
            transport=httpx.MockTransport(handler),
        )
    )
    return outcome, tools, sent


def test_the_agent_runs_a_call_that_arrived_as_text():
    llamada = "<tool_call> \n<function=list_dir>\n<parameter=path>\n/app\n</parameter>\n</function>\n</tool_call>"

    outcome, tools, sent = _correr(llamada, "Listo: hay un archivo, add.py.")

    assert tools.calls == [("list_dir", {"path": "/app"})]
    assert outcome.output == "Listo: hay un archivo, add.py."
    historial = sent[1]["messages"]
    con_llamada = next(m for m in historial if m.get("tool_calls"))
    assert con_llamada["content"] == "" and con_llamada["tool_calls"][0]["function"]["name"] == "list_dir"
    assert [m["content"] for m in historial if m["role"] == "tool"] == ["add.py"]


def test_the_text_around_a_recovered_call_is_kept_as_what_the_model_said():
    llamada = (
        "Voy a mirar la carpeta.\n<tool_call><function=list_dir><parameter=path>/app</parameter></function></tool_call>"
    )

    _outcome, tools, sent = _correr(llamada, "Listo.")

    assert tools.calls == [("list_dir", {"path": "/app"})]
    assert any(m.get("content") == "Voy a mirar la carpeta." for m in sent[1]["messages"] if m["role"] == "assistant")


def test_a_cut_call_as_text_still_gets_the_usual_hint():
    cortada = "<tool_call>\n<function=list_dir>\n<parameter=path>\n/ap"

    _outcome, tools, sent = _correr(cortada, "Listo.")

    assert tools.calls == []
    assert "como texto" in sent[1]["messages"][-1]["content"]
