from __future__ import annotations

import asyncio
import threading
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from daimon_host.agent_context import AgentContextStore
from daimon_host.agent_kernel import (
    AgentKernelStore,
    ApprovalResolve,
    RunCreate,
    SessionCreate,
    TaskCreate,
)
from daimon_host.agent_runtime import (
    AgentExecutionResult,
    AgentKernelWorker,
    AgentTaskExecutor,
)
from daimon_host.app_state import AppState
from daimon_host.backends import BackendResult, ChatMessage, StubBackend
from daimon_host.paths import DAIMON_ROOT
from daimon_host.server import create_app


class _ConcurrentBackend:
    """Contesta recién cuando hubo `meet` pedidos adentro a la vez, así se ve si entran juntos."""

    name = "concurrent-stub"
    model_id = "test-model"

    def __init__(self, meet: int = 1) -> None:
        self.active = 0
        self.max_active = 0
        self.prompts: list[str] = []
        self._lock = threading.Lock()
        self._meet, self._met = meet, threading.Event()

    def generate(self, messages: list[ChatMessage]) -> BackendResult:
        prompt = str(messages[-1].content)
        with self._lock:
            self.active += 1
            self.max_active = max(self.max_active, self.active)
            self.prompts.append(prompt)
            if self.active >= self._meet:
                self._met.set()
        self._met.wait(3)
        with self._lock:
            self.active -= 1
        return BackendResult(
            content=f"resultado verificable {len(prompt)}",
            model_id=self.model_id,
            prompt_tokens=10,
            completion_tokens=4,
        )


class _EmptyThenReadyBackend:
    name = "retry-stub"
    model_id = "retry-model"

    def __init__(self) -> None:
        self.calls: list[int | None] = []

    def generate(self, messages: list[ChatMessage], max_tokens: int | None = None) -> BackendResult:
        self.calls.append(max_tokens)
        return BackendResult(
            content="" if len(self.calls) == 1 else "respuesta recuperada",
            model_id=self.model_id,
            prompt_tokens=4,
            completion_tokens=2,
        )


# Lo que contestó deepseek-flash como "investigador" el 10/10/2026: pide una herramienta que
# ese rol no tiene, en el formato propio del proveedor, y nadie la ejecuta.
_TOOL_REQUEST = (
    "Voy a investigar el repositorio. Empiezo explorando la estructura.\n\n"
    '<\uff5c\uff5cDSML\uff5c\uff5c calls>\n<\uff5c\uff5cDSML\uff5c\uff5c invoke name="bash">\n'
    '<\uff5c\uff5cDSML\uff5c\uff5c parameter name="command">ls</\uff5c\uff5cDSML\uff5c\uff5c parameter>'
)


class _ScriptedBackend:
    name = "scripted-stub"
    model_id = "scripted-model"

    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)
        self.calls = 0

    def generate(self, messages: list[ChatMessage], max_tokens: int | None = None) -> BackendResult:
        answer = self.answers[min(self.calls, len(self.answers) - 1)]
        self.calls += 1
        return BackendResult(content=answer, model_id=self.model_id, prompt_tokens=4, completion_tokens=2)


def _research(backend: Any, attempts: int = 2):
    executor = AgentTaskExecutor(_state(backend), recall=lambda _query: [])
    return executor.execute(
        {
            "task": {"agent_id": "researcher", "title": "Investigar", "instructions": "Mirá el repo"},
            "run": {"objective": "Dame un reporte", "policy": {"model_attempts": attempts}},
            "dependencies": [],
        }
    )


def test_an_agent_without_tools_that_only_asks_for_tools_did_not_do_the_work():
    backend = _ScriptedBackend(_TOOL_REQUEST)

    with pytest.raises(RuntimeError, match="herramientas"):
        asyncio.run(_research(backend))

    assert backend.calls == 2, "se reintenta como una respuesta vacía, y después falla"


def test_a_tool_request_is_retried_and_a_real_answer_wins():
    backend = _ScriptedBackend(_TOOL_REQUEST, "El repo tiene tres servicios y sus tests pasan.")

    result = asyncio.run(_research(backend))

    assert result.output == "El repo tiene tres servicios y sus tests pasan."
    assert result.metadata["generation_attempts"] == 2


def test_talking_about_tools_is_not_asking_for_them():
    answer = "Conviene usar la tool run_command y revisar <config> en el XML antes de invocar nada."
    backend = _ScriptedBackend(answer)

    assert asyncio.run(_research(backend)).output == answer
    assert backend.calls == 1


def _state(backend: Any) -> AppState:
    return cast(
        AppState,
        SimpleNamespace(local=backend, cloud_backend=backend),
    )


def _team_run(store: AgentKernelStore, **kwargs: Any) -> dict[str, Any]:
    session = store.create_session(SessionCreate(title="Equipo", workspace="/repo"))
    run = store.create_run(
        RunCreate(
            session_id=session["id"],
            objective="Resolver el objetivo",
            mode="team",
            **kwargs,
        )
    )
    return store.start_run(run["id"])


def test_worker_runs_parallel_dag_creates_artifacts_and_remembers_terminal(tmp_path):
    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        backend = _ConcurrentBackend(meet=2)
        memories: list[dict[str, str]] = []
        executor = AgentTaskExecutor(
            _state(backend),
            recall=lambda _query: ["preferencia persistida"],
            remember=lambda **item: memories.append(item),
        )
        worker = AgentKernelWorker(store, executor, concurrency=2, poll_interval=0.01)
        created = _team_run(store)

        completed = await worker.run_until_blocked(created["id"], timeout=20)

        assert completed["status"] == "completed"
        assert backend.max_active == 2
        assert len(completed["artifacts"]) == 3
        assert all(task["status"] == "completed" for task in completed["tasks"])
        assert any("Resultados obligatorios" in prompt for prompt in backend.prompts)
        assert len(memories) == 1
        assert created["id"] in memories[0]["content"]

    asyncio.run(run())


def test_worker_avisa_cuando_termina_una_tarea_y_un_aviso_roto_no_lo_frena(tmp_path):
    """El flujo de programar suelta la copia intacta con este aviso (24/11)."""

    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        executor = AgentTaskExecutor(
            _state(_ConcurrentBackend()), recall=lambda _query: [], remember=lambda **_item: None
        )
        worker = AgentKernelWorker(store, executor, concurrency=2, poll_interval=0.01)
        settled: list[str] = []

        def on_settled(run_id: str) -> None:
            settled.append(run_id)
            raise RuntimeError("el aviso se rompió")

        worker.on_task_settled = on_settled
        created = _team_run(store)
        await worker.start()
        try:
            for _ in range(500):
                # El aviso llega en la vuelta siguiente a la que terminó la tarea.
                if store.snapshot(created["id"])["status"] == "completed" and settled:
                    break
                await asyncio.sleep(0.01)
        finally:
            await worker.stop()

        snapshot = store.snapshot(created["id"])
        # Roto y todo, el worker siguió hasta completar la corrida.
        assert snapshot["status"] == "completed"
        assert set(settled) == {created["id"]}
        assert len(settled) >= 1

    asyncio.run(run())


def test_model_agent_retries_empty_response_with_explicit_token_budget():
    async def run() -> None:
        backend = _EmptyThenReadyBackend()
        executor = AgentTaskExecutor(_state(backend), recall=lambda _query: [])

        result = await executor.execute(
            {
                "task": {
                    "agent_id": "researcher",
                    "title": "Analizar",
                    "instructions": "Inspeccioná el problema",
                },
                "run": {
                    "objective": "Corregir la implementación",
                    "policy": {"max_tokens": 3072, "model_attempts": 2},
                },
                "dependencies": [],
            }
        )

        assert result.output == "respuesta recuperada"
        assert backend.calls == [3072, 3072]
        assert result.metadata["generation_attempts"] == 2
        assert result.metadata["max_tokens"] == 3072

    asyncio.run(run())


def test_privileged_agent_waits_for_durable_approval_then_executes(tmp_path):
    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        calls: list[str] = []

        async def code_handler(context: dict[str, Any]) -> AgentExecutionResult:
            calls.append(context["task"]["id"])
            return AgentExecutionResult(output="cambio aplicado", model_id="test-code")

        executor = AgentTaskExecutor(_state(_ConcurrentBackend()), handlers={"code": code_handler})
        worker = AgentKernelWorker(store, executor, poll_interval=0.01)
        created = _team_run(
            store,
            tasks=[
                TaskCreate(
                    title="Editar código",
                    instructions="Hacer el cambio",
                    agent_id="code",
                    write_scopes=["services/host"],
                )
            ],
        )

        waiting = await worker.run_until_blocked(created["id"], timeout=3)
        assert waiting["status"] == "waiting_approval"
        assert calls == []
        approval = waiting["approvals"][0]
        assert approval["action_type"] == "workspace:write"

        store.resolve_approval(
            approval["id"],
            ApprovalResolve(decision="approved", resolved_by="lucas"),
        )
        completed = await worker.run_until_blocked(created["id"], timeout=3)
        assert completed["status"] == "completed"
        assert calls == [created["tasks"][0]["id"]]
        assert completed["artifacts"][0]["metadata"]["model"] == "test-code"

    asyncio.run(run())


def test_cancel_run_stops_inflight_executor_before_returning(tmp_path):
    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        started = asyncio.Event()
        cancelled = asyncio.Event()

        async def blocking_handler(_context: dict[str, Any]) -> AgentExecutionResult:
            started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                cancelled.set()
                raise

        executor = AgentTaskExecutor(_state(_ConcurrentBackend()), handlers={"researcher": blocking_handler})
        worker = AgentKernelWorker(store, executor, poll_interval=0.01)
        created = _team_run(
            store,
            tasks=[
                TaskCreate(
                    title="Bloqueada",
                    instructions="Esperar",
                    agent_id="researcher",
                )
            ],
        )
        await worker.start()
        await asyncio.wait_for(started.wait(), timeout=2)

        snapshot = await worker.cancel_run(created["id"])

        assert snapshot["status"] == "cancelled"
        assert cancelled.is_set()
        assert not worker.is_run_inflight(created["id"])
        assert store.snapshot(created["id"])["artifacts"] == []
        await worker.stop()

    asyncio.run(run())


def test_enabled_worker_starts_and_stops_with_host(monkeypatch, tmp_path):
    monkeypatch.setenv("DAIMON_AGENT_WORKER_ENABLED", "1")
    app = create_app(
        local_backend=StubBackend(),
        cloud_backend=None,
        config_path=tmp_path / "host.json",
        profile="workbench",
    )
    with TestClient(app) as client:
        assert client.get("/v1/agent-kernel/capabilities").status_code == 200
        assert app.state.agent_worker._supervisor is not None
    assert app.state.agent_worker._supervisor.done()


def test_claude_subscription_adapter_uses_safe_noninteractive_mode(monkeypatch):
    monkeypatch.setattr("daimon_host.agents.sandbox._can_enclose", lambda _bwrap: True)

    async def run() -> None:
        captured: dict[str, Any] = {}

        async def cli_runner(args, cwd, env, timeout):
            captured.update(args=args, cwd=cwd, env=env, timeout=timeout)
            return (
                0,
                '{"result":"cambio listo","usage":{"input_tokens":12,"output_tokens":5}}',
                "",
            )

        monkeypatch.setattr("daimon_host.agent_runtime.cli_agents.shutil.which", lambda _name: "/bin/tool")
        monkeypatch.setenv("ANTHROPIC_API_KEY", "must-not-leak")
        executor = AgentTaskExecutor(_state(_ConcurrentBackend()), cli_runner=cli_runner)
        result = await executor.execute(
            {
                "task": {
                    "agent_id": "claude-code",
                    "title": "Editar",
                    "instructions": "Aplicá el cambio",
                },
                "run": {
                    "objective": "Entregar un cambio revisado",
                    "workspace": str(DAIMON_ROOT),
                    "policy": {},
                },
                "dependencies": [
                    {
                        "title": "Investigar",
                        "result": {"output": "el parser falla con UTF-8"},
                    }
                ],
            }
        )

        assert result.output == "cambio listo"
        assert result.model_id == "claude-code-subscription"
        assert "ANTHROPIC_API_KEY" not in captured["env"]
        # 30/11: con la consola, la web y misMEM; lo demás (correo, Drive, tienda) se rechaza solo.
        args = captured["args"]
        assert args[args.index("--tools") + 1].split(",")[0] == "Bash"
        allowed = args[args.index("--allowedTools") + 1].split(",")
        assert allowed[:3] == ["Bash", "WebFetch", "WebSearch"] and "mcp__mismem__recall" in allowed
        assert "--no-session-persistence" in captured["args"]
        prompt = captured["args"][captured["args"].index("-p") + 1]
        assert "el parser falla con UTF-8" in prompt

    asyncio.run(run())


def test_codex_subscription_adapter_parses_jsonl_and_sanitizes_env(monkeypatch, tmp_path):
    async def run() -> None:
        captured: dict[str, Any] = {}

        async def cli_runner(args, cwd, env, timeout):
            captured.update(args=args, cwd=cwd, env=env, timeout=timeout)
            return (
                0,
                (
                    '{"type":"thread.started","thread_id":"test"}\n'
                    '{"type":"item.completed","item":{"type":"agent_message","text":"hecho"}}\n'
                    '{"type":"turn.completed","usage":{"input_tokens":21,"output_tokens":8}}'
                ),
                "",
            )

        monkeypatch.setattr("daimon_host.agent_runtime.cli_agents.shutil.which", lambda _name: "/bin/tool")
        monkeypatch.setenv("OPENAI_API_KEY", "must-not-leak")
        monkeypatch.setenv("CODEX_API_KEY", "must-not-leak")
        context_store = AgentContextStore(tmp_path / "context")
        text_context = context_store.put(
            filename="trace.txt",
            content_type="text/plain",
            data=b"fallo adjunto verificable",
            tenant_id="personal",
        )
        image_context = context_store.put(
            filename="captura.png",
            content_type="image/png",
            data=b"\x89PNG\r\n\x1a\nminimal",
            tenant_id="personal",
        )
        executor = AgentTaskExecutor(
            _state(_ConcurrentBackend()),
            cli_runner=cli_runner,
            context_store=context_store,
        )
        result = await executor.execute(
            {
                "task": {
                    "agent_id": "codex",
                    "title": "Revisar",
                    "instructions": "Revisá el cambio",
                },
                "run": {
                    "objective": "Entregar un cambio revisado",
                    "workspace": str(DAIMON_ROOT),
                    "policy": {},
                },
                "dependencies": [
                    {
                        "title": "Investigar",
                        "result": {"output": "el parser falla con UTF-8"},
                    }
                ],
                "session": {"metadata": {"attachment_ids": [text_context["id"], image_context["id"]]}},
            }
        )

        assert result.output == "hecho"
        assert result.model_id == "codex-subscription"
        assert "OPENAI_API_KEY" not in captured["env"]
        assert "CODEX_API_KEY" not in captured["env"]
        assert "--sandbox" in captured["args"]
        assert "workspace-write" in captured["args"]
        assert "--ignore-user-config" in captured["args"]
        assert "el parser falla con UTF-8" in captured["args"][-1]
        assert "fallo adjunto verificable" in captured["args"][-1]
        image_index = captured["args"].index("--image")
        assert captured["args"][image_index + 1].endswith(".blob")
        assert "Resultados obligatorios" in captured["args"][-1]

        captured.clear()
        await executor.execute(
            {
                "task": {
                    "agent_id": "codex-review",
                    "title": "Auditar",
                    "instructions": "Inspeccioná sin editar",
                },
                "run": {"workspace": str(DAIMON_ROOT), "policy": {}},
            }
        )
        sandbox_index = captured["args"].index("--sandbox")
        assert captured["args"][sandbox_index + 1] == "read-only"

    asyncio.run(run())


def test_opencode_qwen_review_uses_temporary_patch_snapshot(monkeypatch):
    async def run() -> None:
        captured: dict[str, Any] = {}
        calls = 0

        async def cli_runner(args, cwd, env, timeout):
            nonlocal calls
            calls += 1
            captured.update(args=args, cwd=cwd, env=env, timeout=timeout)
            assert cwd != DAIMON_ROOT
            assert (cwd / "change.patch").read_text(encoding="utf-8") == "diff seguro"
            if calls == 1:
                return (
                    0,
                    '{"type":"step_finish","part":{"tokens":{"input":10,"output":0}}}',
                    "",
                )
            return (
                0,
                (
                    '{"type":"text","part":{"type":"text","text":"revisión lista"}}\n'
                    '{"type":"step_finish","part":{"tokens":{"input":31,"output":7}}}'
                ),
                "",
            )

        monkeypatch.setattr("daimon_host.agent_runtime.cli_agents.shutil.which", lambda _name: "/bin/tool")
        monkeypatch.setattr(
            "daimon_host.agent_runtime.cli_agents.worktree_diff",
            lambda _workspace, _base: "diff seguro",
        )
        monkeypatch.setenv("DASHSCOPE_API_KEY", "must-not-leak")
        executor = AgentTaskExecutor(_state(_ConcurrentBackend()), cli_runner=cli_runner)
        result = await executor.execute(
            {
                "task": {
                    "agent_id": "opencode-qwen-review",
                    "title": "Revisar",
                    "instructions": "Auditá sin editar",
                },
                "run": {
                    "id": "run_qwen",
                    "workspace": str(DAIMON_ROOT),
                    "policy": {"opencode_qwen_model": "alibaba-token-plan/qwen3.7-max"},
                },
                "session": {"metadata": {"git": {"base_commit": "abc"}}},
            }
        )

        assert result.output == "revisión lista"
        assert result.model_id == "alibaba-token-plan/qwen3.7-max"
        assert result.prompt_tokens == 31
        assert result.completion_tokens == 7
        assert "DASHSCOPE_API_KEY" not in captured["env"]
        assert captured["args"][captured["args"].index("--agent") + 1] == "plan"
        assert captured["args"][captured["args"].index("--dir") + 1] == str(captured["cwd"])
        assert result.metadata["review_isolation"] == "patch-only-temporary-snapshot"
        assert result.metadata["generation_attempts"] == 2
        assert calls == 2
        assert not captured["cwd"].exists()

    asyncio.run(run())


def test_opencode_qwen_writer_uses_isolated_workspace_and_build_agent(monkeypatch, tmp_path):
    async def run() -> None:
        monkeypatch.setattr("daimon_host.agent_runtime.cli_agents.DAIMON_ROOT", tmp_path)
        workspace = tmp_path / "writer-worktree"
        workspace.mkdir()
        captured: dict[str, Any] = {}

        async def cli_runner(args, cwd, env, timeout):
            captured.update(args=args, cwd=cwd, env=env, timeout=timeout)
            return (
                0,
                (
                    '{"type":"text","part":{"type":"text","text":"cambio probado"}}\n'
                    '{"type":"step_finish","part":{"tokens":{"input":44,"output":9}}}'
                ),
                "",
            )

        monkeypatch.setattr("daimon_host.agent_runtime.cli_agents.shutil.which", lambda _name: "/bin/tool")
        executor = AgentTaskExecutor(_state(_ConcurrentBackend()), cli_runner=cli_runner)
        result = await executor.execute(
            {
                "task": {
                    "agent_id": "opencode-qwen",
                    "title": "Implementar",
                    "instructions": "Corregí el cálculo",
                },
                "run": {
                    "id": "run_writer",
                    "objective": "Corregir",
                    "workspace": str(workspace),
                    "policy": {},
                },
                "dependencies": [],
            }
        )

        assert result.output == "cambio probado"
        assert captured["cwd"] == workspace
        assert captured["args"][captured["args"].index("--agent") + 1] == "build"
        assert captured["args"][captured["args"].index("--dir") + 1] == str(workspace)
        assert result.metadata["workspace"].endswith("writer-worktree")

    asyncio.run(run())


def test_capabilities_lists_the_native_agents_truthfully(tmp_path):
    """The kernel's agent catalogue must not omit agents it can actually dispatch to."""
    app = create_app(
        local_backend=StubBackend(),
        cloud_backend=None,
        config_path=tmp_path / "host.json",
        profile="workbench",
    )
    with TestClient(app) as client:
        body = client.get("/v1/agent-kernel/capabilities").json()

    agents = {agent["id"]: agent for agent in body["agents"]}
    assert "native-coder" in agents
    assert "native-reviewer" in agents
    assert "workspace:write" in agents["native-coder"]["capabilities"]
    # El revisor comparte tools de lectura pero nunca puede escribir.
    assert "workspace:write" not in agents["native-reviewer"]["capabilities"]


def test_cli_agents_reports_which_subscription_clis_are_really_installed(tmp_path, monkeypatch):
    """El panel de Modelos muestra las suscripciones con su estado real, no una promesa.

    Usa el mismo `shutil.which` que el ejecutor: si el panel dijera "instalado"
    por otro camino, la corrida fallaría igual con "CLI is not installed".
    """
    from daimon_host.agent_runtime import cli_catalog

    monkeypatch.setattr(cli_catalog.shutil, "which", lambda name: "/usr/bin/claude" if name == "claude" else None)
    app = create_app(
        local_backend=StubBackend(),
        cloud_backend=None,
        config_path=tmp_path / "host.json",
        profile="workbench",
    )
    with TestClient(app) as client:
        body = client.get("/v1/agent-kernel/cli-agents").json()

    installed = {row["id"]: row["installed"] for row in body["clis"]}
    assert installed == {
        "claude-code": True,
        "codex": False,
        "opencode": False,
        "antigravity": False,
        "qwen-code": False,
        # El revisor Qwen del Equipo: corre sobre opencode.
        "opencode-qwen": False,
    }
    # Cada cajita trae el comando que la instala; el alias del Equipo no es una cajita.
    assert all(row.get("install") for row in body["clis"] if row["id"] != "opencode-qwen")


class _RecordingBackend:
    name = "recording-stub"
    model_id = "recording-model"

    def __init__(self) -> None:
        self.messages: list[ChatMessage] = []

    def generate(self, messages: list[ChatMessage], max_tokens: int | None = None) -> BackendResult:
        self.messages = list(messages)
        return BackendResult(content="Listo.", model_id=self.model_id, prompt_tokens=4, completion_tokens=2)


def test_el_cierre_no_lee_la_memoria_personal_ni_se_extiende():
    """16/11: el coordinador cerró un arreglo de código citando «fixes pendientes (Tienda
    del centro)» —un bot que le llegó por la memoria— y lo declaró «solución parcial»,
    con títulos, tablas y «[Fecha actual]». El cierre integra lo que hizo la corrida, nada más."""

    async def run() -> None:
        backend = _RecordingBackend()
        consultas: list[str] = []
        executor = AgentTaskExecutor(
            _state(backend), recall=lambda query: consultas.append(query) or ["Tienda del centro: fixes pendientes"]
        )

        result = await executor.execute(
            {
                "task": {"agent_id": "coordinator", "title": "Cerrar la ejecución", "instructions": "Cerrá"},
                "run": {"objective": "Los tests fallan, arreglalo", "policy": {}},
                "dependencies": [{"title": "Implementar y probar", "result": {"output": "Arreglé total_con_iva."}}],
            }
        )

        prompt = "\n".join(message.content for message in backend.messages)
        assert "Tienda del centro" not in prompt and consultas == []
        assert result.metadata["memory_recalled"] == 0
        system = backend.messages[0].content
        assert "no inventes" in system.lower() and "6 líneas" in system

    asyncio.run(run())


def test_el_programador_cierra_en_castellano_y_corto():
    """16/11: Mellum cerraba «anda Touched: precios.py Verified: …» (la consigna no pedía idioma)."""
    from daimon_host.agent_runtime.model_agents import _ModelAgentsMixin

    consigna = _ModelAgentsMixin._NATIVE_CODER_SYSTEM
    assert "en castellano" in consigna and "pocas líneas" in consigna


def test_cortar_o_fallar_no_borra_los_pasos_que_la_tarea_ya_hizo(tmp_path):
    """19/11: al cortar una corrida, lo que el agente había hecho desaparecía del hilo."""
    from daimon_host.agent_kernel import progress

    async def run() -> None:
        store = AgentKernelStore(tmp_path / "kernel.db")
        started = asyncio.Event()

        async def blocking_handler(context: dict[str, Any]) -> AgentExecutionResult:
            progress.record(context["task"]["id"], {"tool": "file_read", "text": "Leí a.py", "ok": True})
            started.set()
            await asyncio.Event().wait()
            raise AssertionError("no llega")

        async def failing_handler(context: dict[str, Any]) -> AgentExecutionResult:
            progress.record(context["task"]["id"], {"tool": "run_command", "text": "Corrí pytest", "ok": False})
            raise RuntimeError("se cayó el modelo")

        executor = AgentTaskExecutor(
            _state(_ConcurrentBackend()), handlers={"researcher": blocking_handler, "analyst": failing_handler}
        )
        worker = AgentKernelWorker(store, executor, poll_interval=0.01)
        cortada = _team_run(store, tasks=[TaskCreate(title="Bloqueada", instructions="Esperar", agent_id="researcher")])
        await worker.start()
        await asyncio.wait_for(started.wait(), timeout=2)
        await worker.cancel_run(cortada["id"])
        task = store.snapshot(cortada["id"])["tasks"][0]
        assert task["status"] == "cancelled"
        assert task["result"] == {"steps": [{"tool": "file_read", "text": "Leí a.py", "ok": True}]}

        rota = _team_run(store, tasks=[TaskCreate(title="Rota", instructions="Fallar", agent_id="analyst")])
        for _ in range(200):
            task = store.snapshot(rota["id"])["tasks"][0]
            if task["status"] == "failed" and task.get("result"):
                break
            await asyncio.sleep(0.01)
        assert task["status"] == "failed" and task["error"] == "se cayó el modelo"
        assert task["result"] == {"steps": [{"tool": "run_command", "text": "Corrí pytest", "ok": False}]}
        await worker.stop()

    asyncio.run(run())


@pytest.mark.parametrize(
    "papel", ["_NATIVE_CODER_SYSTEM", "_NATIVE_REVIEWER_SYSTEM", "_NATIVE_PLANNER_SYSTEM", "_NATIVE_RESEARCHER_SYSTEM"]
)
def test_los_agentes_nativos_piden_juntas_las_lecturas_que_no_dependen_entre_si(papel):
    """8/12: Mellum leía de a un archivo por turno (69 % de los turnos del banco) y se comía los pasos."""
    from daimon_host.agent_runtime.model_agents import _ModelAgentsMixin

    consigna = getattr(_ModelAgentsMixin, papel)
    assert "en la misma respuesta" in consigna and "de a uno" in consigna
