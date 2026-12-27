"""El agente nativo dentro del kernel: escribe en el worktree y sólo ahí."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path

import pytest

from daimon_host.agent_kernel.presets import _coding_team_tasks
from daimon_host.agent_runtime import AgentExecutionResult, AgentTaskExecutor
from daimon_host.agents.endpoints import AgentEndpoint


class _FakeState:
    local = None
    cloud_backend = None
    provider_connections = None
    vision_captioner = None


def _context(worktree: Path, agent_id: str, model_ref: str = "local") -> dict:
    return {
        "task": {
            "id": "t1",
            "title": "Arreglar add",
            "instructions": "Cambiá la resta por suma en add.py",
            "agent_id": agent_id,
        },
        "run": {
            "id": "r1",
            "objective": "Arreglar add",
            "workspace": str(worktree),
            "policy": {"model_ref": model_ref, "max_steps": 6, "timeout_seconds": 60},
        },
        "session": {"metadata": {}},
        "dependencies": [],
        "attachments": [],
        "is_terminal_node": False,
    }


def test_the_coding_dag_pairs_native_coder_with_native_reviewer():
    """`_coding_team_tasks` picks the reviewer branch; the default itself is asserted
    against `CodingRunCreate` in test_coding_workflow.py."""
    tasks = _coding_team_tasks("objetivo", "native-coder")

    implementation = next(task for task in tasks if task.client_id == "implementation")
    review = next(task for task in tasks if task.client_id == "review")
    assert implementation.agent_id == "native-coder"
    assert review.agent_id == "native-reviewer"


def test_the_cli_writers_still_work():
    tasks = _coding_team_tasks("objetivo", "codex")

    implementation = next(task for task in tasks if task.client_id == "implementation")
    assert implementation.agent_id == "codex"


def test_the_native_coder_edits_the_worktree(monkeypatch, tmp_path: Path):
    worktree = tmp_path / "wt"
    worktree.mkdir()
    (worktree / "add.py").write_text("def add(a, b):\n    return a - b\n", encoding="utf-8")

    seen: dict = {}

    async def fake_run_tool_agent(*, endpoint, tools, system, prompt, max_steps, max_tokens, **_):
        seen["endpoint"] = endpoint
        seen["allow_writes"] = tools.allow_writes
        seen["root"] = tools.root
        await tools.call("file_edit", {"path": "add.py", "old": "a - b", "new": "a + b"})
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="cambié add.py", model_id="qwen3-vl-30b", tool_calls=1)

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context",
        lambda context: worktree,
        raising=True,
    )

    executor = AgentTaskExecutor(_FakeState())
    result = asyncio.run(executor._run_native_coder(_context(worktree, "native-coder")))

    assert (worktree / "add.py").read_text(encoding="utf-8") == "def add(a, b):\n    return a + b\n"
    assert result.output == "cambié add.py"
    assert result.metadata["provider"] == "native"
    assert seen["allow_writes"] is True
    assert seen["root"] == worktree
    assert isinstance(seen["endpoint"], AgentEndpoint)


def _in_place(folder: Path, agent_id: str) -> dict:
    context = _context(folder, agent_id)
    context["run"]["policy"]["read_in_place"] = True
    return context


def test_the_native_researcher_reads_a_personal_folder_where_it_is(monkeypatch, tmp_path: Path):
    """Descargas no se copia ni se vuelve repo: quien sólo lee la lee en el lugar."""
    descargas = tmp_path / "home" / "Descargas"
    descargas.mkdir(parents=True)
    (descargas / "playa.png").write_bytes(b"\x89PNG")
    monkeypatch.setenv("DAIMON_EXTERNAL_ROOTS", str(tmp_path / "home"))
    seen: dict = {}

    async def fake_run_tool_agent(*, tools, **_):
        seen["root"] = tools.root
        seen["allow_writes"] = tools.allow_writes
        seen["write"] = await tools.call("file_write", {"path": "README.md", "content": "no"})
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="playa.png", model_id="m")

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)

    executor = AgentTaskExecutor(_FakeState())
    result = asyncio.run(executor._run_native_researcher(_in_place(descargas, "native-researcher")))

    assert result.output == "playa.png"
    assert seen["root"] == descargas.resolve()
    assert seen["allow_writes"] is False
    assert sorted(path.name for path in descargas.iterdir()) == ["playa.png"]


def test_the_native_coder_never_gets_a_personal_folder(monkeypatch, tmp_path: Path):
    descargas = tmp_path / "home" / "Descargas"
    descargas.mkdir(parents=True)
    monkeypatch.setenv("DAIMON_EXTERNAL_ROOTS", str(tmp_path / "home"))

    async def fake_run_tool_agent(**_):
        raise AssertionError("no debería llegar a correr")

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)

    executor = AgentTaskExecutor(_FakeState())
    with pytest.raises(RuntimeError, match="inside the Daimon repo"):
        asyncio.run(executor._run_native_coder(_in_place(descargas, "native-coder")))
    assert list(descargas.iterdir()) == []


def test_the_native_reviewer_cannot_write(monkeypatch, tmp_path: Path):
    worktree = tmp_path / "wt"
    worktree.mkdir()
    (worktree / "add.py").write_text("x\n", encoding="utf-8")
    refused: dict = {}

    async def fake_run_tool_agent(*, tools, **_):
        refused["result"] = await tools.call("file_write", {"path": "add.py", "content": "roto"})
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="revisión", model_id="m")

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context",
        lambda context: worktree,
        raising=True,
    )

    executor = AgentTaskExecutor(_FakeState())
    asyncio.run(executor._run_native_reviewer(_context(worktree, "native-reviewer")))

    assert refused["result"].startswith("error:")
    assert (worktree / "add.py").read_text(encoding="utf-8") == "x\n"


def test_the_native_reviewer_cannot_write_through_run_command(monkeypatch, tmp_path: Path):
    """La contracara del test de arriba, y el hueco por el que se coló C1: el
    revisor no escribía por `file_write` pero SÍ por `run_command`, con la
    allowlist que se envía por defecto (`git diff --output=<ruta>`). Es la
    afirmación que `docs/ARCHITECTURE.md` hace sobre `native-reviewer`."""
    worktree = tmp_path / "wt"
    worktree.mkdir()
    escapado = tmp_path / "ESCAPED.txt"
    refused: dict = {}

    async def fake_run_tool_agent(*, tools, **_):
        refused["afuera"] = await tools.call("run_command", {"command": f"git diff --output={escapado}"})
        refused["adentro"] = await tools.call("run_command", {"command": "git diff --output=parche.diff"})
        refused["lectura"] = await tools.call("run_command", {"command": f"cat {tmp_path / 'secreto.txt'}"})
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="revisión", model_id="m")

    (tmp_path / "secreto.txt").write_text("sk-SUPERSECRETA", encoding="utf-8")
    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context",
        lambda context: worktree,
        raising=True,
    )

    executor = AgentTaskExecutor(_FakeState())
    asyncio.run(executor._run_native_reviewer(_context(worktree, "native-reviewer")))

    assert all(result.startswith("error:") for result in refused.values()), refused
    assert "sk-SUPERSECRETA" not in refused["lectura"]
    assert not escapado.exists()
    assert not (worktree / "parche.diff").exists()


def test_a_malformed_command_allowlist_fails_the_run_instead_of_blocking_everything(monkeypatch, tmp_path: Path):
    """`tuple("git status")` explota el string en caracteres y deja al agente
    mudo con un motivo incomprensible en cada llamada."""
    worktree = tmp_path / "wt"
    worktree.mkdir()
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context",
        lambda context: worktree,
        raising=True,
    )
    context = _context(worktree, "native-coder")
    context["run"]["policy"]["command_allowlist"] = "git status"

    executor = AgentTaskExecutor(_FakeState())

    with pytest.raises(RuntimeError, match="command_allowlist"):
        asyncio.run(executor._run_native_coder(context))


def test_a_bad_model_ref_fails_the_task(tmp_path: Path):
    worktree = tmp_path / "wt"
    worktree.mkdir()
    executor = AgentTaskExecutor(_FakeState())

    with pytest.raises(RuntimeError, match="referencia de modelo"):
        asyncio.run(executor._run_native_coder(_context(worktree, "native-coder", model_ref="glm-5.2")))


def test_a_run_that_exceeds_its_budget_fails_loudly_instead_of_running_on(monkeypatch, tmp_path: Path):
    """`timeout_seconds` is the run's own budget, not a per-command ceiling.

    A turn that outlives it must fail with that reason — never surface as a
    partial success, and never keep spending steps past the budget the user
    asked for.
    """
    worktree = tmp_path / "wt"
    worktree.mkdir()

    async def fake_run_tool_agent(**_):
        await asyncio.sleep(1)
        raise AssertionError("no debería seguir corriendo pasado el presupuesto de la corrida")

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context",
        lambda context: worktree,
        raising=True,
    )
    # `_cli_timeout` clampea a un piso de 30s (deliberado para corridas reales);
    # se lo parchea acá para poder probar el vencimiento sin esperarlo de verdad.
    monkeypatch.setattr(AgentTaskExecutor, "_cli_timeout", lambda self, context: 0.05, raising=True)

    executor = AgentTaskExecutor(_FakeState())

    with pytest.raises(RuntimeError, match="presupuesto de tiempo"):
        asyncio.run(executor._run_native_coder(_context(worktree, "native-coder")))


def test_the_native_planner_reads_but_cannot_write(monkeypatch, tmp_path: Path):
    """Modo Plan: el plan se arma leyendo el repo; nada se toca antes de aprobarlo."""
    worktree = tmp_path / "wt"
    worktree.mkdir()
    (worktree / "app.py").write_text("answer = 41\n", encoding="utf-8")
    seen: dict = {}

    async def fake_run_tool_agent(*, tools, system, **_):
        seen["system"] = system
        seen["read"] = await tools.call("file_read", {"path": "app.py"})
        seen["write"] = await tools.call("file_write", {"path": "app.py", "content": "roto"})
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="1. Cambiar app.py", model_id="m")

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context",
        lambda context: worktree,
        raising=True,
    )

    executor = AgentTaskExecutor(_FakeState())
    result = asyncio.run(executor.execute(_context(worktree, "native-planner")))

    assert result.output == "1. Cambiar app.py"
    assert "planificador" in seen["system"]
    assert "answer = 41" in seen["read"]
    assert seen["write"].startswith("error:")
    assert (worktree / "app.py").read_text(encoding="utf-8") == "answer = 41\n"


def _agents(writer: str, **kwargs) -> dict[str, str]:
    return {task.client_id: task.agent_id for task in _coding_team_tasks("objetivo", writer, **kwargs)}


def test_with_the_native_writer_whoever_investigates_and_designs_can_read_the_repo():
    """El 10/10/2026 "Investigar el repositorio" lo hizo un agente que no podía abrir un archivo."""
    agents = _agents("native-coder")

    assert agents["analysis"] == "native-researcher"
    assert agents["design"] == "native-planner"


def test_with_a_cli_writer_the_analysis_stays_as_it_was():
    agents = _agents("codex")

    assert agents["analysis"] == "researcher"
    assert agents["design"] == "builder"


def test_asking_is_a_single_read_only_task_and_nothing_gets_implemented():
    tasks = _coding_team_tasks("¿cómo está el repo?", "native-coder", run_mode="ask")

    assert [(task.agent_id, task.write_scopes) for task in tasks] == [("native-researcher", [])]
    assert "¿cómo está el repo?" in tasks[0].instructions


@pytest.mark.parametrize(
    ("runner", "agent_id", "may_wrap_up"),
    [("_run_native_researcher", "native-researcher", True), ("_run_native_coder", "native-coder", False)],
)
def test_only_the_readers_may_hand_in_a_partial_answer(monkeypatch, tmp_path: Path, runner, agent_id, may_wrap_up):
    """Quien escribe y no termina, falla: un cambio a medias no es un resultado."""
    worktree = tmp_path / "wt"
    worktree.mkdir()
    (worktree / "add.py").write_text("x\n", encoding="utf-8")
    seen: dict = {}

    async def fake_run_tool_agent(*, tools, wrap_up=False, check_before_closing=False, **_):
        seen["wrap_up"] = wrap_up
        seen["check_before_closing"] = check_before_closing
        seen["write"] = await tools.call("file_write", {"path": "add.py", "content": "roto"})
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="informe", model_id="m", ran_out_of_steps=wrap_up)

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: worktree, raising=True
    )

    executor = AgentTaskExecutor(_FakeState())
    result = asyncio.run(getattr(executor, runner)(_context(worktree, agent_id)))

    assert seen["wrap_up"] is may_wrap_up
    assert seen["check_before_closing"] is not may_wrap_up, "sólo a quien escribe se le pide verificar"
    assert seen["write"].startswith("error:") is may_wrap_up, "el investigador no escribe"
    assert result.metadata["ran_out_of_steps"] is may_wrap_up


def test_the_executor_sends_the_native_researcher_to_the_tool_loop(monkeypatch, tmp_path: Path):
    """Sin esta rama caía en el agente de sólo modelo: el mismo que no podía leer el repo."""
    reached: list[str] = []

    async def fake_researcher(self, context):
        reached.append(context["task"]["agent_id"])
        return AgentExecutionResult(output="informe", model_id="m")

    monkeypatch.setattr(AgentTaskExecutor, "_run_native_researcher", fake_researcher, raising=True)

    result = asyncio.run(AgentTaskExecutor(_FakeState()).execute(_context(tmp_path, "native-researcher")))

    assert reached == ["native-researcher"]
    assert result.output == "informe"


@pytest.mark.parametrize("runner", ["_run_native_coder", "_run_native_reviewer", "_run_native_researcher"])
def test_every_native_agent_gets_the_project_rules(monkeypatch, tmp_path: Path, runner):
    worktree = tmp_path / "wt"
    worktree.mkdir()
    (worktree / "AGENTS.md").write_text("Nunca uses print: usá logger.\n", encoding="utf-8")
    seen: dict = {}

    async def fake_run_tool_agent(*, system, prompt, **_):
        seen["system"] = system
        seen["prompt"] = prompt
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="listo", model_id="m")

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: worktree, raising=True
    )

    result = asyncio.run(getattr(AgentTaskExecutor(_FakeState()), runner)(_context(worktree, "native-coder")))

    assert "Nunca uses print" in seen["prompt"] and "Nunca uses print" not in seen["system"]
    # Junto a la tarea y antes de ella: medido con Gemma, en el sistema no las cumplía.
    assert seen["prompt"].index("Nunca uses print") < seen["prompt"].rindex("add.py"), (
        "la tarea va después de las reglas"
    )
    assert result.metadata["project_rules"] == ["AGENTS.md"]


def test_the_old_code_writer_runs_as_the_native_coder(monkeypatch, tmp_path: Path):
    """`code` corría `shell=True` sobre el checkout con el entorno entero; ahora escribe como el nativo."""
    reached: list[str] = []

    async def fake_coder(self, context):
        reached.append(context["task"]["agent_id"])
        return AgentExecutionResult(output="cambio", model_id="m")

    monkeypatch.setattr(AgentTaskExecutor, "_run_native_coder", fake_coder, raising=True)

    result = asyncio.run(AgentTaskExecutor(_FakeState()).execute(_context(tmp_path, "code")))

    assert reached == ["code"]
    assert result.output == "cambio"


@pytest.mark.parametrize(
    ("runner", "prepares"),
    [("_run_native_coder", True), ("_run_native_reviewer", True), ("_run_native_researcher", False)],
)
def test_quien_escribe_o_revisa_arranca_con_el_entorno_de_pruebas_preparado(
    monkeypatch, tmp_path: Path, runner, prepares
):
    """Lucas (23/10): Daimon instala solo las dependencias antes de quien verifica. Quien sólo
    investiga no lo necesita, y prepararlo le demoraría la respuesta."""
    from daimon_host.agents.verify_env import VerifyEnvironment

    worktree = tmp_path / "wt"
    worktree.mkdir()
    prepared: list[Path] = []
    seen: dict = {}

    async def fake_prepare(root, **_):
        prepared.append(root)
        return VerifyEnvironment(ready=True, note="Entorno de pruebas listo (Python).", env={"VIRTUAL_ENV": "/envs/x"})

    async def fake_run_tool_agent(*, tools, prompt, **_):
        seen["prompt"] = prompt
        seen["env"] = dict(tools.extra_env)
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="listo", model_id="m")

    monkeypatch.setattr("daimon_host.agent_runtime.model_agents.prepare_test_environment", fake_prepare, raising=True)
    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: worktree, raising=True
    )

    asyncio.run(getattr(AgentTaskExecutor(_FakeState()), runner)(_context(worktree, "native-coder")))

    assert prepared == ([worktree] if prepares else [])
    assert ("Entorno de pruebas listo" in seen["prompt"]) is prepares
    assert (seen["env"] == {"VIRTUAL_ENV": "/envs/x"}) is prepares


def test_el_arquitecto_que_revisa_al_peon_también_tiene_el_entorno(monkeypatch, tmp_path: Path):
    from daimon_host.agents.verify_env import VerifyEnvironment

    worktree = tmp_path / "wt"
    worktree.mkdir()
    prepared: list[Path] = []

    async def fake_prepare(root, **_):
        prepared.append(root)
        return VerifyEnvironment()

    async def fake_run_tool_agent(**_):
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="{}", model_id="m")

    monkeypatch.setattr("daimon_host.agent_runtime.model_agents.prepare_test_environment", fake_prepare, raising=True)
    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: worktree, raising=True
    )

    asyncio.run(AgentTaskExecutor(_FakeState())._run_arquitecto_review(_context(worktree, "arquitecto-review")))

    assert prepared == [worktree]


def test_native_result_metadata_carries_context(monkeypatch, tmp_path: Path):
    """El Resumen del editor muestra cuánto de la ventana ocupó la última tarea."""
    worktree = tmp_path / "wt"
    worktree.mkdir()

    async def fake_run_tool_agent(**_):
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="informe", model_id="m", last_prompt_tokens=4300, context_window=16384)

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: worktree, raising=True
    )

    result = asyncio.run(
        AgentTaskExecutor(_FakeState())._run_native_researcher(_context(worktree, "native-researcher"))
    )

    assert result.metadata["context_used"] == 4300
    assert result.metadata["context_window"] == 16384


def test_el_agente_arranca_con_el_mapa_del_repo_junto_a_la_tarea(monkeypatch, tmp_path: Path):
    """Prendido por defecto (24/10): con Gemma acertó 16/18 contra 9/18 sin mapa."""
    monkeypatch.delenv("DAIMON_REPO_MAP_TOKENS", raising=False)
    worktree = tmp_path / "wt"
    (worktree / "app").mkdir(parents=True)
    (worktree / "app" / "core.py").write_text("def clasificar_herramienta(t):\n    return t\n", encoding="utf-8")
    seen: dict = {}

    async def fake_run_tool_agent(*, system, prompt, **_):
        seen["prompt"], seen["system"] = prompt, system
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="listo", model_id="m")

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: worktree, raising=True
    )

    result = asyncio.run(
        AgentTaskExecutor(_FakeState())._run_native_researcher(_context(worktree, "native-researcher"))
    )

    assert "Mapa del repositorio" in seen["prompt"] and "1│def clasificar_herramienta(t):" in seen["prompt"]
    assert "Mapa del repositorio" not in seen["system"]
    assert seen["prompt"].index("Mapa del repositorio") < seen["prompt"].index("add.py"), "el mapa va antes de la tarea"
    assert result.metadata["repo_map_files"] == 1


def test_con_el_tope_en_cero_no_hay_mapa(monkeypatch, tmp_path: Path):
    monkeypatch.setenv("DAIMON_REPO_MAP_TOKENS", "0")
    worktree = tmp_path / "wt"
    (worktree / "app").mkdir(parents=True)
    (worktree / "app" / "core.py").write_text("def f():\n    pass\n", encoding="utf-8")
    seen: dict = {}

    async def fake_run_tool_agent(*, prompt, **_):
        seen["prompt"] = prompt
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="listo", model_id="m")

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: worktree, raising=True
    )

    asyncio.run(AgentTaskExecutor(_FakeState())._run_native_researcher(_context(worktree, "native-researcher")))

    assert "Mapa del repositorio" not in seen["prompt"]


def test_the_run_gets_the_steps_the_measurement_cap_allows(monkeypatch, tmp_path: Path):
    """`DAIMON_AGENT_MAX_STEPS_CAP` llega de verdad al ciclo del agente, no sólo a `_max_steps`."""
    worktree = tmp_path / "wt"
    worktree.mkdir()
    seen: dict = {}

    async def fake_run_tool_agent(*, max_steps, **_):
        seen["max_steps"] = max_steps
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="listo", model_id="m")

    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: worktree, raising=True
    )
    monkeypatch.setenv("DAIMON_AGENT_MAX_STEPS_CAP", "150")
    context = _context(worktree, "native-coder")
    context["run"]["policy"]["max_steps"] = 100

    asyncio.run(AgentTaskExecutor(_FakeState())._run_native_coder(context))

    assert seen["max_steps"] == 100


def test_en_un_monorepo_el_programador_recibe_el_entorno_de_cada_subproyecto(monkeypatch, tmp_path: Path):
    """11/11: con el repo de Daimon abierto entero, el host (services/host) tiene su propio entorno."""
    from daimon_host.agents.verify_env import VerifyEnvironment

    worktree = tmp_path / "wt"
    worktree.mkdir()
    seen: dict = {}

    async def fake_prepare(root, **_):
        return VerifyEnvironment(ready=True, note="listo", by_dir={"services/host": {"VIRTUAL_ENV": "/envs/host"}})

    async def fake_run_tool_agent(*, tools, **_):
        seen["by_dir"] = dict(tools.env_by_dir)
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="listo", model_id="m")

    monkeypatch.setattr("daimon_host.agent_runtime.model_agents.prepare_test_environment", fake_prepare, raising=True)
    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: worktree, raising=True
    )

    asyncio.run(AgentTaskExecutor(_FakeState())._run_native_coder(_context(worktree, "native-coder")))

    assert seen["by_dir"] == {"services/host": {"VIRTUAL_ENV": "/envs/host"}}


@pytest.mark.parametrize(("flag", "objects"), [("1", True), ("", False)])
def test_con_el_freno_prendido_el_cierre_corre_las_pruebas_de_lo_tocado(monkeypatch, tmp_path: Path, flag, objects):
    """11/11: `DAIMON_CLOSE_TESTS=1` le pone al cierre las pruebas de los archivos que escribió."""
    from daimon_host.agents.verify_env import VerifyEnvironment

    worktree = tmp_path / "wt"
    worktree.mkdir()
    seen: dict = {}

    async def fake_prepare(root, **_):
        return VerifyEnvironment(ready=True, note="listo")

    def fake_check(root, touched, run):
        seen["root"], seen["touched"], seen["run"] = root, touched, run

        async def check() -> str:
            return "fallan tus pruebas"

        return check

    async def fake_run_tool_agent(*, tools, before_close, **_):
        tools.touched.append("src/a.py")
        seen["objection"] = await before_close() if before_close is not None else None
        seen["touched_now"] = seen["touched"]() if "touched" in seen else None
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="listo", model_id="m")

    monkeypatch.setattr("daimon_host.agent_runtime.model_agents.prepare_test_environment", fake_prepare, raising=True)
    monkeypatch.setattr("daimon_host.agent_runtime.model_agents.close_tests_check", fake_check, raising=True)
    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: worktree, raising=True
    )
    monkeypatch.setenv("DAIMON_CLOSE_TESTS", flag)

    asyncio.run(AgentTaskExecutor(_FakeState())._run_native_coder(_context(worktree, "native-coder")))

    if objects:
        assert seen["objection"] == "fallan tus pruebas"
        assert seen["root"] == worktree
        assert seen["touched_now"] == ["src/a.py"]
    else:
        assert seen["objection"] is None


def test_los_roles_del_equipo_arrancan_igual_para_reusar_lo_leido(monkeypatch, tmp_path: Path):
    """12/11: el modelo local reusa lo que ya leyó mientras el comienzo sea idéntico.

    Antes cada rol tenía su system y el mapa salía del texto de cada tarea: el Peón releía todo
    (4638 tokens, unos 35 s con Mellum). Ahora el system es uno y el pedido empieza por las reglas
    y el mapa, armado con el objetivo de la corrida; el papel y la tarea de cada uno van después.
    """
    from daimon_host.agents.openai_agent import AgentOutcome
    from daimon_host.agents.verify_env import VerifyEnvironment

    monkeypatch.delenv("DAIMON_REPO_MAP_TOKENS", raising=False)
    worktree = tmp_path / "wt"
    (worktree / "app").mkdir(parents=True)
    (worktree / "app" / "core.py").write_text("def clasificar_herramienta(t):\n    return t\n", encoding="utf-8")
    (worktree / "AGENTS.md").write_text("Nunca uses print: usá logger.\n", encoding="utf-8")
    seen: list[tuple[str, str]] = []

    async def fake_prepare(root, **_):
        return VerifyEnvironment(ready=True, note="Entorno de pruebas listo (Python).")

    async def fake_run_tool_agent(*, system, prompt, **_):
        seen.append((system, prompt))
        return AgentOutcome(output="listo", model_id="m")

    from daimon_host.agent_runtime import model_agents

    real_map = model_agents.build_repo_map
    map_tasks: list[str] = []

    def spy_map(root, *, task, budget_tokens):
        map_tasks.append(task)
        return real_map(root, task=task, budget_tokens=budget_tokens)

    monkeypatch.setattr("daimon_host.agent_runtime.model_agents.prepare_test_environment", fake_prepare, raising=True)
    monkeypatch.setattr("daimon_host.agent_runtime.model_agents.build_repo_map", spy_map, raising=True)
    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: worktree, raising=True
    )

    executor = AgentTaskExecutor(_FakeState())
    arquitecto = _context(worktree, "arquitecto")
    arquitecto["run"]["objective"] = "Ordenar clasificar_herramienta en app/core.py"
    peon = _context(worktree, "peon")
    peon["run"]["objective"] = arquitecto["run"]["objective"]
    peon["task"]["instructions"] = "Micro-tarea 1: en app/otro3.py renombrá ayudante_3; corré pytest."
    peon["run"]["policy"]["peon_ref"] = "local"
    revision = _context(worktree, "arquitecto-review")
    revision["run"]["objective"] = arquitecto["run"]["objective"]
    revision["task"]["instructions"] = "Revisá la micro-tarea 1 del Peón en app/otro5.py."
    asyncio.run(executor._run_arquitecto(arquitecto))
    asyncio.run(executor._run_peon(peon))
    asyncio.run(executor._run_arquitecto_review(revision))

    # El mapa sale del objetivo de la corrida, el mismo para todos: con el texto de cada tarea no coincidía.
    assert map_tasks == [arquitecto["run"]["objective"]] * 3
    systems = {system for system, _ in seen}
    assert len(seen) == 3 and len(systems) == 1, "un solo system para los tres roles"
    prompts = [prompt for _, prompt in seen]
    comun = os.path.commonprefix(prompts)
    assert "Nunca uses print" in comun and "Mapa del repositorio" in comun and "clasificar_herramienta" in comun
    # Lo de cada uno va después de lo común: su papel, el aviso del entorno y la tarea, al final.
    for prompt, papel in zip(
        prompts, ("Sos el Arquitecto de Daimon.", "Sos el Peón", "revisando el trabajo del Peón"), strict=True
    ):
        assert papel not in comun and papel in prompt
        assert prompt.index("# Tu papel") < prompt.rindex("# La tarea")
    assert "Entorno de pruebas listo" in prompts[1] and "Entorno de pruebas listo" not in prompts[0]
    assert "corré pytest." in prompts[1][prompts[1].rindex("# La tarea") :]
    # Las reglas siguen en el pedido, no en el system (21/10: en el system Gemma no las cumplía).
    assert "Nunca uses print" not in next(iter(systems))


def test_la_foto_adjunta_le_llega_descrita_al_agente_nativo(monkeypatch, tmp_path: Path):
    """Work con foto: el agente nativo sólo veía «Imagen adjunta: captura.png»."""
    worktree = tmp_path / "wt"
    worktree.mkdir()
    seen: dict = {}

    async def fake_run_tool_agent(*, prompt, **_):
        seen["prompt"] = prompt
        from daimon_host.agents.openai_agent import AgentOutcome

        return AgentOutcome(output="listo", model_id="m")

    class _Ojos:
        def __init__(self) -> None:
            self.vistas: list[str] = []

        def caption(self, url: str) -> str:
            self.vistas.append(url)
            return "Una ventana de Ajustes con el campo «AI/ML API key» vacío."

    state = _FakeState()
    state.vision_captioner = _Ojos()
    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: worktree, raising=True
    )
    context = _context(worktree, "native-researcher")
    context["attachments"] = [
        {"name": "captura.png", "content_type": "image/png", "kind": "image", "data": b"\x89PNG"},
    ]

    asyncio.run(AgentTaskExecutor(state)._run_native_researcher(context))

    assert "campo «AI/ML API key» vacío" in seen["prompt"]
    assert state.vision_captioner.vistas == ["data:image/png;base64,iVBORw=="]
