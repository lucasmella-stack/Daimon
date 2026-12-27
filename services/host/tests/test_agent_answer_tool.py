"""El modo «elegir siempre»: un modelo chico tiene que elegir herramienta, y contestar es una más.

Sin esto, Gemma 4 E2B con las herramientas de un bot decía «programé un recordatorio» sin llamar a
nada (28/11: 0 de 18 acciones; obligado a elegir, 18 de 18). La medición real está en la PR; acá se
fija el contrato del bucle.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.agents.openai_agent import ANSWER_TOOL, run_tool_agent
from daimon_host.agents.workspace_tools import WorkspaceTools
from tests.test_openai_agent import _message, _scripted, _tool_call

ENDPOINT = AgentEndpoint(base_url="http://modelo.test/v1", model="m1", api_key="k")


def _correr(tmp_path: Path, transport, **kwargs):
    (tmp_path / "nota.txt").write_text("hola\n", encoding="utf-8")
    return asyncio.run(
        run_tool_agent(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=tmp_path),
            system="sos un bot",
            prompt="hola",
            transport=transport,
            **kwargs,
        )
    )


def test_responder_es_la_respuesta_y_no_un_paso(tmp_path: Path) -> None:
    transport, sent = _scripted(_message(None, [_tool_call(ANSWER_TOOL, {"texto": " Hola, ¿en qué te ayudo? "})]))
    outcome = _correr(tmp_path, transport, answer_tool=True)
    assert outcome.output == "Hola, ¿en qué te ayudo?" and outcome.tool_calls == 0 and outcome.steps == []
    # Se le publica `responder` y se lo obliga a elegir.
    assert sent[0]["tool_choice"] == "required"
    assert ANSWER_TOOL in [t["function"]["name"] for t in sent[0]["tools"]]
    assert len(sent) == 1


def test_obligado_hasta_que_hace_algo_y_despues_contesta_libre(tmp_path: Path) -> None:
    transport, sent = _scripted(
        _message(None, [_tool_call("file_read", {"path": "nota.txt"})]),
        _message("El archivo dice hola."),
    )
    outcome = _correr(tmp_path, transport, answer_tool=True)
    assert outcome.output == "El archivo dice hola." and outcome.tool_calls == 1
    assert [pedido["tool_choice"] for pedido in sent] == ["required", "auto"]


def test_responder_junto_con_otra_herramienta_espera_al_resultado(tmp_path: Path) -> None:
    transport, sent = _scripted(
        _message(
            None,
            [_tool_call("file_read", {"path": "nota.txt"}, "c1"), _tool_call(ANSWER_TOOL, {"texto": "Listo."}, "c2")],
        ),
        _message("El archivo dice hola."),
    )
    outcome = _correr(tmp_path, transport, answer_tool=True)
    # No se da por contestado antes de ver qué dio la herramienta, y `responder` no entra al historial.
    assert outcome.output == "El archivo dice hola."
    llamadas = [c["function"]["name"] for m in sent[1]["messages"] for c in m.get("tool_calls") or []]
    assert llamadas == ["file_read"]


def test_sin_el_modo_nada_cambia(tmp_path: Path) -> None:
    transport, sent = _scripted(_message("Hola."))
    _correr(tmp_path, transport, check_before_closing=False)
    assert sent[0]["tool_choice"] == "auto"
    assert ANSWER_TOOL not in json.dumps(sent[0]["tools"])
