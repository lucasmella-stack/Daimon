"""Los pasos que ya hizo el agente, a la vista en el hilo.

Antes sólo existía el paso en curso, que se pisaba: de una corrida de veinte pasos el hilo mostraba
uno y, al terminar, ninguno. Ahora cada paso terminado queda anotado con lo que salió (el comando y
su salida, el archivo y su cambio), se consulta en vivo y se guarda con el resultado de la tarea.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import httpx

from daimon_host.agent_kernel import progress
from daimon_host.agent_runtime._base import AgentExecutionResult
from daimon_host.agent_runtime.executor import AgentTaskExecutor
from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.agents.openai_agent import run_tool_agent
from daimon_host.agents.step_text import trace_entry
from daimon_host.agents.workspace_tools import WorkspaceTools

ENDPOINT = AgentEndpoint(base_url="http://modelo.test/v1", model="m1", api_key="k")


def test_un_comando_guarda_su_salida_y_una_lectura_no_guarda_el_archivo():
    comando = trace_entry("run_command", {"command": "pytest -q"}, "exit=0\n3 passed")
    assert comando == {
        "tool": "run_command",
        "text": "Corrí pytest -q",
        "ok": True,
        "detail": "pytest -q",
        "output": "exit=0\n3 passed",
    }
    lectura = trace_entry("file_read", {"path": "precios.py"}, "IVA = 0.21\n" * 500)
    assert lectura == {"tool": "file_read", "text": "Leí precios.py", "ok": True, "detail": "precios.py"}


def test_una_edicion_guarda_lo_que_cambio_y_un_error_su_motivo():
    edicion = trace_entry("file_edit", {"path": "a.py", "old": "x = 1", "new": "x = 2"}, "ok: a.py")
    assert (edicion["old"], edicion["new"], edicion["ok"]) == ("x = 1", "x = 2", True)
    fallo = trace_entry("file_edit", {"path": "a.py", "old": "no está", "new": "y"}, "error: no encontré ese texto")
    assert fallo["ok"] is False and fallo["output"] == "error: no encontré ese texto"
    assert "old" not in fallo


def test_un_comando_que_termina_mal_se_marca():
    """19/11, primera corrida real: `pytest` no existía (exit=1) y el paso salía como hecho."""
    entry = trace_entry("run_command", {"command": "pytest"}, "exit=1\nbwrap: execvp pytest: No such file or directory")
    assert entry["ok"] is False and entry["output"].startswith("exit=1")
    assert trace_entry("run_command", {"command": "pytest"}, "exit=0\n")["ok"] is True
    # Con la nota de un comando traducido adelante, el código de salida sigue contando.
    assert trace_entry("run_command", {"command": "cat a"}, "[file_read en vez de `cat a`]\nexit=2\nno")["ok"] is False


def test_la_salida_larga_de_un_comando_se_corta_diciendolo():
    entry = trace_entry("run_command", {"command": "pytest"}, "x" * 9000)
    assert len(entry["output"]) < 1600 and entry["output"].endswith("… (sigue)")


def _reply(content=None, calls=None):
    message = {"role": "assistant", "content": content}
    if calls:
        message["tool_calls"] = calls
    return {"choices": [{"message": message, "finish_reason": "tool_calls" if calls else "stop"}], "model": "m1"}


def test_el_agente_anota_cada_paso_terminado(tmp_path: Path):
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
    hechos: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=guion.pop(0))

    asyncio.run(
        run_tool_agent(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=tmp_path),
            system="s",
            prompt="p",
            transport=httpx.MockTransport(handler),
            on_trace=hechos.append,
        )
    )
    assert hechos == [{"tool": "file_read", "text": "Leí precios.py", "ok": True, "detail": "precios.py"}]


def test_anotar_un_paso_que_falla_no_tira_la_corrida(tmp_path: Path):
    (tmp_path / "a.py").write_text("x\n", encoding="utf-8")
    guion = [
        _reply(
            calls=[
                {
                    "id": "c1",
                    "type": "function",
                    "function": {"name": "file_read", "arguments": json.dumps({"path": "a.py"})},
                }
            ]
        ),
        _reply("Listo."),
    ]

    def roto(_entry: dict) -> None:
        raise RuntimeError("sin pantalla")

    outcome = asyncio.run(
        run_tool_agent(
            endpoint=ENDPOINT,
            tools=WorkspaceTools(root=tmp_path),
            system="s",
            prompt="p",
            transport=httpx.MockTransport(lambda request: httpx.Response(200, json=guion.pop(0))),
            on_trace=roto,
        )
    )
    assert outcome.output == "Listo."


def test_el_registro_acumula_los_pasos_con_tope():
    try:
        for index in range(progress.MAX_STEPS + 20):
            progress.record("task_tope", {"tool": "file_read", "text": f"Leí {index}.py", "ok": True})
        assert len(progress.steps("task_tope")) == progress.MAX_STEPS
    finally:
        progress.clear("task_tope")
    assert progress.steps("task_tope") == []


def test_pasado_el_tope_de_texto_los_pasos_siguen_sin_su_salida():
    try:
        progress.record(
            "task_texto",
            {"tool": "run_command", "text": "Corrí a", "ok": True, "output": "x" * progress.MAX_OUTPUT_CHARS},
        )
        progress.record("task_texto", {"tool": "run_command", "text": "Corrí b", "ok": True, "output": "largo"})
        assert progress.steps("task_texto")[1] == {"tool": "run_command", "text": "Corrí b", "ok": True}
    finally:
        progress.clear("task_texto")


def test_la_corrida_devuelve_los_pasos_hechos_mientras_corre(client):
    session = client.post("/v1/agent-kernel/sessions", json={"title": "HTTP", "surface": "editor"}).json()
    run = client.post("/v1/agent-kernel/runs", json={"session_id": session["id"], "objective": "Arreglar"}).json()
    task_id = run["tasks"][0]["id"]
    try:
        progress.record(
            task_id,
            {"tool": "run_command", "text": "Corrí pytest", "ok": True, "detail": "pytest", "output": "3 passed"},
        )
        tasks = client.get(f"/v1/agent-kernel/runs/{run['id']}").json()["tasks"]
        # En la consulta de la corrida va el renglón; lo que salió se pide por tarea.
        assert tasks[0]["steps"] == [
            {"tool": "run_command", "text": "Corrí pytest", "ok": True, "detail": "pytest", "more": True}
        ]
        completos = client.get(f"/v1/agent-kernel/tasks/{task_id}/steps").json()["steps"]
        assert completos[0]["output"] == "3 passed"
        # La sesión entera (lo que sigue la app del teléfono) dice lo mismo que la corrida suelta.
        progress.report(task_id, "Corriendo las pruebas")
        en_sesion = client.get(f"/v1/agent-kernel/sessions/{session['id']}").json()["runs"][0]["tasks"][0]
        assert en_sesion["steps"] == tasks[0]["steps"]
        assert en_sesion["progress"]["text"] == "Corriendo las pruebas"
    finally:
        progress.clear(task_id)
    assert "steps" not in client.get(f"/v1/agent-kernel/runs/{run['id']}").json()["tasks"][0]


def test_al_terminar_los_pasos_quedan_con_el_resultado_y_el_registro_vacio():
    async def agente(context):
        progress.record("task_fin", {"tool": "file_read", "text": "Leí a.py", "ok": True})
        return AgentExecutionResult(output="Listo.", model_id="m1")

    executor = AgentTaskExecutor.__new__(AgentTaskExecutor)
    executor.handlers = {"prueba": agente}
    executor.context_store = SimpleNamespace(resolve_many=lambda ids, tenant_id: [])
    result = asyncio.run(executor.execute({"task": {"id": "task_fin", "agent_id": "prueba"}, "run": {}}))
    assert result.metadata["steps"] == [{"tool": "file_read", "text": "Leí a.py", "ok": True}]
    assert progress.steps("task_fin") == []


def test_los_pasos_no_viajan_a_la_tarea_siguiente(tmp_path: Path):
    """Son para la pantalla: lo que el modelo recibe de la tarea anterior no cambia."""
    from daimon_host.agent_kernel import (
        AgentKernelStore,
        LeaseRequest,
        RunCreate,
        SessionCreate,
        TaskCreate,
        TaskResult,
    )

    store = AgentKernelStore(tmp_path / "kernel.db")
    session = store.create_session(SessionCreate(title="Pasos", surface="editor"))
    run = store.create_run(
        RunCreate(
            session_id=session["id"],
            objective="Arreglar",
            mode="team",
            tasks=[
                TaskCreate(client_id="hacer", title="Hacer"),
                TaskCreate(client_id="revisar", title="Revisar", depends_on=["hacer"]),
            ],
        )
    )
    store.start_run(run["id"])
    first = store.lease_next(run["id"], LeaseRequest(worker_id="w1"))
    pasos = [{"tool": "run_command", "text": "Corrí pytest", "ok": True, "output": "3 passed"}]
    store.complete_task(first["id"], TaskResult(worker_id="w1", result={"output": "Hecho.", "steps": pasos}))
    second = store.lease_next(run["id"], LeaseRequest(worker_id="w2"))
    dependency = store.task_execution_context(second["id"])["dependencies"][0]
    assert dependency["result"] == {"output": "Hecho."}
    # Y siguen guardados para el hilo.
    hecha = next(task for task in store.snapshot(run["id"])["tasks"] if task["title"] == "Hacer")
    assert hecha["result"]["steps"] == pasos


def test_una_tarea_que_falla_conserva_lo_que_alcanzo_a_hacer(tmp_path: Path):
    """19/11: al cortar una corrida, el paso que se veía desapareció del hilo."""
    from daimon_host.agent_kernel import AgentKernelStore, LeaseRequest, RunCreate, SessionCreate, TaskCreate

    async def agente(context):
        progress.record("task_rota", {"tool": "file_read", "text": "Leí a.py", "ok": True})
        raise RuntimeError("se cayó el modelo")

    executor = AgentTaskExecutor.__new__(AgentTaskExecutor)
    executor.handlers = {"prueba": agente}
    executor.context_store = SimpleNamespace(resolve_many=lambda ids, tenant_id: [])
    try:
        asyncio.run(executor.execute({"task": {"id": "task_rota", "agent_id": "prueba"}, "run": {}}))
    except RuntimeError as exc:
        pasos = exc.daimon_steps
    assert pasos == [{"tool": "file_read", "text": "Leí a.py", "ok": True}]
    assert progress.steps("task_rota") == []

    store = AgentKernelStore(tmp_path / "kernel.db")
    session = store.create_session(SessionCreate(title="Pasos", surface="editor"))
    run = store.create_run(
        RunCreate(session_id=session["id"], objective="Arreglar", tasks=[TaskCreate(client_id="hacer", title="Hacer")])
    )
    store.start_run(run["id"])
    task = store.lease_next(run["id"], LeaseRequest(worker_id="w1"))
    store.keep_task_steps(task["id"], pasos)
    assert store.snapshot(run["id"])["tasks"][0]["result"] == {"steps": pasos}
    # Un resultado que ya existe no se pisa.
    store.keep_task_steps(task["id"], [])
    assert store.snapshot(run["id"])["tasks"][0]["result"] == {"steps": pasos}


# -- /optimus del 21/11/2026 ----------------------------------------------------------------


def test_un_exit_escrito_dentro_de_la_salida_no_marca_el_paso_como_fallido():
    """El código de salida va arriba; una línea «exit=1» más abajo es contenido (un log, un archivo)."""
    salida = "exit=0\nrevisando el log\nexit=1\nfin"
    assert trace_entry("run_command", {"command": "cat corrida.log"}, salida)["ok"] is True
    # Con la nota del traductor adelante, el código sigue siendo el del renglón que le sigue.
    assert trace_entry("run_command", {"command": "cat a"}, "[file_read en vez de `cat a`]\nexit=2\nno")["ok"] is False
    assert (
        trace_entry("run_command", {"command": "cat a"}, "[file_read en vez de `cat a`]\ncontenido\nexit=2")["ok"]
        is True
    )


def test_un_comando_o_un_patron_enorme_no_engorda_la_corrida():
    """El tope de texto contaba la salida y no el comando: 150 comandos de 20 KB eran 3 MB por tarea."""
    largo = "python -c '" + "x" * 20_000 + "'"
    entry = trace_entry("run_command", {"command": largo}, "exit=0\n")
    assert len(entry["detail"]) < 700 and entry["detail"].startswith("python -c 'xxx")
    assert len(trace_entry("grep_search", {"pattern": "y" * 5000}, "sin resultados")["detail"]) < 700


def test_el_tope_de_texto_de_una_tarea_cuenta_tambien_el_detalle():
    from daimon_host.agent_kernel import progress

    progress.clear("t_tope")
    try:
        for _ in range(progress.MAX_STEPS):
            progress.record(
                "t_tope",
                {"tool": "run_command", "text": "Corrí x", "ok": True, "detail": "d" * 600, "output": "o" * 1500},
            )
        pasos = progress.steps("t_tope")
        total = sum(len(str(paso.get(clave) or "")) for paso in pasos for clave in ("detail", "output", "old", "new"))
        assert total <= progress.MAX_OUTPUT_CHARS + 2100 + 150 * 80
        assert all(len(paso["detail"]) <= 80 for paso in pasos[-10:])
    finally:
        progress.clear("t_tope")


def test_el_renglon_de_un_paso_no_lleva_lo_que_salio_y_avisa_que_hay_mas():
    from daimon_host.agents.step_text import light_step

    comando = light_step(
        {"tool": "run_command", "text": "Corrí pytest", "ok": False, "detail": "pytest -q", "output": "x" * 1500}
    )
    assert comando == {"tool": "run_command", "text": "Corrí pytest", "ok": False, "detail": "pytest -q", "more": True}
    edicion = light_step(
        {"tool": "file_edit", "text": "Edité a.py", "ok": True, "detail": "a.py", "old": "x = 1", "new": "x = 2"}
    )
    assert edicion == {"tool": "file_edit", "text": "Edité a.py", "ok": True, "detail": "a.py", "more": True}
    # Una lectura no tiene nada más que mostrar: no se ofrece abrirla.
    lectura = light_step({"tool": "file_read", "text": "Leí a.py", "ok": True, "detail": "a.py"})
    assert lectura == {"tool": "file_read", "text": "Leí a.py", "ok": True, "detail": "a.py"}
    # Un comando largo se ve cortado en el renglón y entero al abrirlo.
    largo = light_step({"tool": "grep_search", "text": "Busqué «…»", "ok": True, "detail": "a" * 600})
    assert len(largo["detail"]) == 161 and largo["more"] is True


def test_la_corrida_terminada_viaja_sin_las_salidas_y_la_tarea_las_devuelve(client):
    from daimon_host.agent_kernel.schemas import LeaseRequest, TaskResult

    session = client.post("/v1/agent-kernel/sessions", json={"title": "HTTP", "surface": "editor"}).json()
    run = client.post("/v1/agent-kernel/runs", json={"session_id": session["id"], "objective": "Arreglar"}).json()
    store = client.app.state.agent_kernel
    store.start_run(run["id"])
    task = store.lease_next(run["id"], LeaseRequest(worker_id="w1"))
    pasos = [
        {"tool": "run_command", "text": "Corrí pytest", "ok": True, "detail": "pytest", "output": "3 passed " * 150},
        {"tool": "file_read", "text": "Leí a.py", "ok": True, "detail": "a.py"},
    ]
    store.complete_task(task["id"], TaskResult(worker_id="w1", result={"output": "Hecho.", "steps": pasos}))

    viaja = client.get(f"/v1/agent-kernel/runs/{run['id']}")
    resultado = viaja.json()["tasks"][0]["result"]
    assert resultado["output"] == "Hecho."
    assert resultado["steps"] == [
        {"tool": "run_command", "text": "Corrí pytest", "ok": True, "detail": "pytest", "more": True},
        {"tool": "file_read", "text": "Leí a.py", "ok": True, "detail": "a.py"},
    ]
    assert "3 passed" not in viaja.text
    assert client.get(f"/v1/agent-kernel/tasks/{task['id']}/steps").json() == {"steps": pasos}
    # Guardado sigue entero: lo liviano es sólo lo que viaja.
    assert store.snapshot(run["id"])["tasks"][0]["result"]["steps"] == pasos


def test_los_pasos_de_una_tarea_que_no_existe_o_de_un_correo_propuesto_no_se_sirven(client):
    assert client.get("/v1/agent-kernel/tasks/no-existe/steps").status_code == 404
