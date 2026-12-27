"""Lo que el agente está haciendo, en vivo.

Antes la corrida mostraba «trabajando…» quieto durante minutos con el modelo local: los pasos del
agente recién se veían al terminar. Ahora cada herramienta y cada vuelta del modelo dejan un texto
corto en castellano que la app muestra mientras corre.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx

from daimon_host.agent_kernel import progress
from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.agents.openai_agent import run_tool_agent
from daimon_host.agents.step_text import THINKING, done_text, step_text
from daimon_host.agents.workspace_tools import WorkspaceTools

ENDPOINT = AgentEndpoint(base_url="http://modelo.test/v1", model="m1", api_key="k")


def test_cada_herramienta_se_cuenta_en_castellano():
    assert step_text("file_read", {"path": "precios.py"}) == "Leyendo precios.py"
    assert step_text("file_edit", {"path": "precios.py"}) == "Editando precios.py"
    assert step_text("file_write", {"path": "tests/test_x.py"}) == "Escribiendo tests/test_x.py"
    assert step_text("grep_search", {"pattern": "total_con_iva"}) == "Buscando «total_con_iva»"
    assert step_text("list_dir", {"path": "src"}) == "Mirando la carpeta src"
    assert step_text("run_command", {"command": "python -m pytest -q"}) == "Corriendo python -m pytest -q"
    assert step_text("otra_cosa", {}) == "Usando otra_cosa"
    assert done_text("file_read", {"path": "a.py"}) == "Leí a.py"
    assert done_text("file_edit", {"path": "a.py"}) == "Edité a.py"
    assert done_text("file_write", {"path": "a.py"}) == "Escribí a.py"
    assert done_text("run_command", {"command": "pytest -q"}) == "Corrí pytest -q"
    assert done_text("grep_search", {"pattern": "x"}) == "Busqué «x»"
    assert done_text("list_dir", {"path": "src"}) == "Miré la carpeta src"
    largo = step_text("run_command", {"command": "x" * 200})
    assert len(largo) <= 80 and largo.endswith("…")


def _reply(content=None, calls=None):
    message = {"role": "assistant", "content": content}
    if calls:
        message["tool_calls"] = calls
    return {"choices": [{"message": message, "finish_reason": "tool_calls" if calls else "stop"}], "model": "m1"}


def test_el_agente_avisa_antes_de_pensar_y_antes_de_cada_herramienta(tmp_path: Path):
    (tmp_path / "precios.py").write_text("IVA = 0.21\n", encoding="utf-8")
    guion = [
        _reply(
            calls=[
                {
                    "id": "c1",
                    "type": "function",
                    "function": {"name": "file_read", "arguments": json.dumps({"path": "precios.py"})},
                }
            ]
        ),
        _reply("Listo."),
    ]
    vistos: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=guion.pop(0))

    asyncio.run(
        run_tool_agent(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=tmp_path),
            system="s",
            prompt="p",
            transport=httpx.MockTransport(handler),
            on_step=vistos.append,
        )
    )

    # Leer tarda milisegundos y la app mira cada 2 s: lo que se ve es el «pensando», que por eso
    # dice qué acaba de hacer.
    assert vistos == [THINKING, "Leyendo precios.py", "Leí precios.py · pensando el siguiente paso…"]


def test_un_aviso_que_falla_no_tira_la_corrida(tmp_path: Path):
    def roto(_text: str) -> None:
        raise RuntimeError("sin pantalla")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_reply("Listo."))

    outcome = asyncio.run(
        run_tool_agent(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=tmp_path),
            system="s",
            prompt="p",
            transport=httpx.MockTransport(handler),
            on_step=roto,
        )
    )
    assert outcome.output == "Listo."


def test_el_registro_guarda_el_ultimo_paso_de_cada_tarea_y_se_limpia():
    progress.report("task_a", "Leyendo a.py")
    progress.report("task_a", "Corriendo pytest")
    progress.report("task_b", "Leyendo b.py")
    assert progress.get("task_a")["text"] == "Corriendo pytest"
    assert progress.get("task_a")["since"] > 0
    progress.clear("task_a")
    assert progress.get("task_a") is None
    assert progress.get("task_b")["text"] == "Leyendo b.py"
    progress.clear("task_b")


def test_la_corrida_devuelve_el_paso_en_curso_de_cada_tarea(client):
    session = client.post("/v1/agent-kernel/sessions", json={"title": "HTTP", "surface": "editor"}).json()
    run = client.post("/v1/agent-kernel/runs", json={"session_id": session["id"], "objective": "Arreglar"}).json()
    task_id = run["tasks"][0]["id"]
    try:
        progress.report(task_id, "Leyendo precios.py")
        tasks = client.get(f"/v1/agent-kernel/runs/{run['id']}").json()["tasks"]
        assert tasks[0]["progress"]["text"] == "Leyendo precios.py"
    finally:
        progress.clear(task_id)
    tasks = client.get(f"/v1/agent-kernel/runs/{run['id']}").json()["tasks"]
    assert tasks[0].get("progress") is None


# «se deberían ver los ojitos y una sola línea y los pensamientos».
def _leer(path: str) -> list[dict]:
    return [
        {"id": "c1", "type": "function", "function": {"name": "file_read", "arguments": json.dumps({"path": path})}}
    ]


def _pensado(tmp_path: Path, guion: list[dict]) -> list[str]:
    (tmp_path / "precios.py").write_text("IVA = 0.21\n", encoding="utf-8")
    vistos: list[str] = []
    asyncio.run(
        run_tool_agent(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=tmp_path),
            system="s",
            prompt="p",
            transport=httpx.MockTransport(lambda request: httpx.Response(200, json=guion.pop(0))),
            on_thought=vistos.append,
        )
    )
    return vistos


def test_lo_que_el_modelo_razono_antes_de_un_paso_se_avisa(tmp_path: Path):
    paso = _reply(calls=_leer("precios.py"))
    paso["choices"][0]["message"]["reasoning_content"] = "  Primero miro dónde está el IVA.  "
    assert _pensado(tmp_path, [paso, _reply("Listo.")]) == ["Primero miro dónde está el IVA."]


def test_sin_razonamiento_aparte_vale_lo_que_escribio_junto_a_la_llamada(tmp_path: Path):
    guion = [_reply("Voy a leer precios.py.", calls=_leer("precios.py")), _reply("Listo.")]
    assert _pensado(tmp_path, guion) == ["Voy a leer precios.py."]


def test_la_respuesta_final_no_es_un_pensamiento_y_un_paso_callado_no_avisa(tmp_path: Path):
    assert _pensado(tmp_path, [_reply(calls=_leer("precios.py")), _reply("Listo.")]) == []


def test_el_pensamiento_viaja_con_el_paso_en_curso_cortado_y_sin_claves():
    progress.clear("t-piensa")
    progress.report("t-piensa", "Leyendo a.py")
    assert "thought" not in (progress.get("t-piensa") or {})
    progress.think("t-piensa", "Uso la clave sk-ant-api03-" + "A" * 40 + " para probar.")
    thought = progress.get("t-piensa")["thought"]
    assert "sk-ant-api03" not in thought and thought.endswith("para probar.")
    progress.think("t-piensa", "x" * 5000 + " y por eso leo el test.")
    thought = progress.get("t-piensa")["thought"]
    assert len(thought) == progress.MAX_THOUGHT_CHARS and thought.startswith("…") and thought.endswith("leo el test.")
    progress.clear("t-piensa")
    assert progress.get("t-piensa") is None
