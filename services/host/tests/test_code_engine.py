"""El modelo de código sube a la placa mientras alguien programa y Gemma vuelve sola (12/11/2026)."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.backends import code_engine
from daimon_host.backends.code_engine import CodeEngine, CodeProfile
from daimon_host.backends.llama_server import LlamaServerBackend
from daimon_host.backends.local_switch import LocalSwitchBackend, LocalSwitchError

PROFILE = """\
# Mellum 2.1 para programar
DAIMON_LLM_GGUF=/modelos/mellum.gguf
DAIMON_LLM_ALIAS=mellum2.1
DAIMON_LLM_MMPROJ=none
DAIMON_CTX=32768
DAIMON_LLM_THINKING=1
DAIMON_AGENT_SAMPLING='{"temperature": 0.6, "top_p": 0.95, "top_k": 20}'
DAIMON_AGENT_TURN_TOKENS=8192
DAIMON_AGENT_MIN_STEPS=60
DAIMON_AGENT_MIN_SECONDS=3000
DAIMON_CLOSE_TESTS=1
"""


class Server:
    """llama-server de mentira: quién está cargado según el perfil con que se lo levantó."""

    def __init__(self, served="gemma4-e4b"):
        self.served = served


class FakeControl:
    def __init__(self, server, *, fail_config=None, foreign=False):
        self.server = server
        self.fail_config = fail_config
        self.foreign = foreign
        self.calls: list[tuple[str, str | None]] = []

    def running(self):
        return self.server.served is not None

    def stop(self, timeout=30.0):
        self.calls.append(("stop", None))
        if self.foreign:
            return ":8000 sigue ocupado por un llama-server que no arrancó Daimon"
        self.server.served = None
        return None

    def start(self, timeout=300.0, config=None):
        self.calls.append(("start", str(config) if config else None))
        if config is not None and str(config) == self.fail_config:
            return "llama-server no quedó listo en 300 s"
        self.server.served = "mellum2.1" if config else "gemma4-e4b"
        return None


class Timers:
    """Temporizadores que no corren solos: la prueba decide cuándo vence la espera."""

    def __init__(self):
        self.pending: list[FakeTimer] = []

    def __call__(self, seconds, fn):
        timer = FakeTimer(seconds, fn, self)
        return timer

    def fire(self):
        due, self.pending = self.pending, []
        for timer in due:
            timer.fn()


class FakeTimer:
    def __init__(self, seconds, fn, owner):
        self.seconds, self.fn, self.owner = seconds, fn, owner

    def start(self):
        self.owner.pending.append(self)

    def cancel(self):
        if self in self.owner.pending:
            self.owner.pending.remove(self)


def _profile(tmp_path: Path, text: str = PROFILE) -> CodeProfile:
    path = tmp_path / "local-model.codigo.env"
    path.write_text(text, encoding="utf-8")
    return CodeProfile.from_file(path)


def _engine(tmp_path, *, served="gemma4-e4b", **control_kw):
    server = Server(served)
    llama = LlamaServerBackend("http://llama.test/v1", "gemma4-e4b")
    llama.served_status = lambda: {"ready": server.served is not None, "served": server.served}
    control = FakeControl(server, **control_kw)
    switch = LocalSwitchBackend(llama, control=control, persist=False)
    timers = Timers()
    engine = CodeEngine(switch, _profile(tmp_path), grace_s=180, timer=timers)
    return engine, control, server, timers, switch


def test_the_profile_carries_how_mellum_was_measured(tmp_path):
    profile = _profile(tmp_path)
    assert profile.alias == "mellum2.1"
    assert profile.context_tokens == 32768
    assert profile.thinks and profile.close_tests
    assert profile.sampling == {"temperature": 0.6, "top_p": 0.95, "top_k": 20}
    assert (profile.turn_tokens, profile.min_steps, profile.min_seconds) == (8192, 60, 3000)


@pytest.mark.parametrize(
    "text",
    [
        "DAIMON_LLM_ALIAS=mellum2.1\n",
        "DAIMON_LLM_GGUF=/m.gguf\n",
        PROFILE.replace("DAIMON_CTX=32768", "DAIMON_CTX=mucho"),
        PROFILE.replace('\'{"temperature": 0.6, "top_p": 0.95, "top_k": 20}\'', "[0.6]"),
    ],
    ids=["sin-gguf", "sin-alias", "ventana-rota", "muestreo-no-objeto"],
)
def test_a_broken_profile_is_an_error_not_a_silent_gemma(tmp_path, text):
    with pytest.raises(ValueError):
        _profile(tmp_path, text)


def test_the_run_talks_to_mellum_as_it_was_measured(tmp_path):
    profile = _profile(tmp_path)
    base = AgentEndpoint(
        base_url="http://llama.test/v1",
        model="gemma4-e4b",
        context_tokens=16384,
        extra_body={"chat_template_kwargs": {"enable_thinking": True}},
        split_tool_text=True,
    )
    endpoint = profile.endpoint(base)
    assert endpoint.model == "mellum2.1"
    # Sin núcleo, Mellum se carga en el mismo servidor del chat.
    assert endpoint.base_url == "http://llama.test/v1"
    assert endpoint.context_tokens == 32768
    assert endpoint.keep_reasoning and endpoint.split_tool_text
    assert endpoint.extra_body == {
        "chat_template_kwargs": {"enable_thinking": True},
        "temperature": 0.6,
        "top_p": 0.95,
        "top_k": 20,
    }


def test_the_profile_raises_floors_and_keeps_what_already_asks_for_more(tmp_path):
    profile = _profile(tmp_path)
    assert profile.policy({"model_ref": "local"}) == {
        "model_ref": "local",
        "max_tokens": 8192,
        "max_steps": 60,
        "timeout_seconds": 3000,
        "close_tests": True,
    }
    generous = profile.policy({"max_tokens": 12000, "max_steps": 80, "timeout_seconds": 5000})
    assert (generous["max_tokens"], generous["max_steps"], generous["timeout_seconds"]) == (12000, 80, 5000)


def test_a_run_loads_mellum_and_gemma_comes_back_after_the_grace(tmp_path):
    engine, control, server, timers, switch = _engine(tmp_path)

    async def run():
        async with engine.lease() as profile:
            assert profile is not None and server.served == "mellum2.1"
            assert switch.switch.state == "idle"

    asyncio.run(run())
    assert control.calls == [("stop", None), ("start", str(engine.profile.path))]
    assert server.served == "mellum2.1" and [t.seconds for t in timers.pending] == [180]

    timers.fire()
    assert server.served == "gemma4-e4b"
    assert control.calls[-2:] == [("stop", None), ("start", None)]
    assert not engine.serving


def test_back_to_back_runs_do_not_bounce_the_model(tmp_path):
    # El Equipo corre micro-tareas seguidas: cada una no puede pagar dos cargas de modelo.
    engine, control, server, timers, _ = _engine(tmp_path)
    engine.acquire()
    engine.release()
    engine.acquire()
    assert timers.pending == []
    engine.release()
    assert control.calls.count(("stop", None)) == 1
    assert server.served == "mellum2.1"


def test_gemma_does_not_come_back_while_another_run_still_codes(tmp_path):
    engine, _, server, timers, _ = _engine(tmp_path)
    engine.acquire()
    engine.acquire()
    engine.release()
    assert timers.pending == []
    timers.fire()
    assert server.served == "mellum2.1"


def test_a_late_timer_does_nothing_if_a_run_started_meanwhile(tmp_path):
    engine, _, server, timers, _ = _engine(tmp_path)
    engine.acquire()
    engine.release()
    stale = timers.pending[0]
    engine.acquire()
    stale.fn()
    assert server.served == "mellum2.1"


def test_if_mellum_does_not_load_gemma_is_back_and_the_run_says_why(tmp_path):
    engine, control, server, _, switch = _engine(tmp_path, fail_config=None)
    control.fail_config = str(engine.profile.path)
    with pytest.raises(RuntimeError, match="mellum2.1"):
        engine.acquire()
    assert server.served == "gemma4-e4b"
    assert switch.switch.state == "failed" and "no quedó listo" in switch.switch.reason
    assert not engine.serving and engine._users == 0


def test_a_foreign_llama_server_is_left_alone(tmp_path):
    engine, control, server, _, _ = _engine(tmp_path, foreign=True)
    with pytest.raises(RuntimeError, match="no arrancó Daimon"):
        engine.acquire()
    assert ("start", str(engine.profile.path)) not in control.calls


def test_chat_requests_during_the_swap_are_refused_not_sent_to_a_half_loaded_model(tmp_path):
    engine, control, _, _, switch = _engine(tmp_path)
    seen = []
    original = control.start

    def start(timeout=300.0, config=None):
        with pytest.raises(LocalSwitchError):
            switch.generate([])
        seen.append(switch.switch.state)
        return original(timeout, config)

    control.start = start
    engine.acquire()
    assert seen == ["switching"]


def test_with_an_ollama_model_chosen_nobody_swaps_anything(tmp_path):
    engine, control, _, _, switch = _engine(tmp_path)
    switch.provider = "ollama"
    assert engine.acquire() is None
    assert control.calls == []


def test_a_host_restarted_with_mellum_loaded_returns_to_gemma_by_itself(tmp_path):
    engine, _, server, timers, _ = _engine(tmp_path, served="mellum2.1")
    assert engine.serving and len(timers.pending) == 1
    timers.fire()
    assert server.served == "gemma4-e4b"


def test_the_vision_probe_is_redone_after_a_swap(tmp_path):
    engine, _, _, _, switch = _engine(tmp_path)
    switch.llama._vision = True
    engine.acquire()
    assert switch.llama._vision is None


def test_configure_without_profile_leaves_gemma_doing_everything(tmp_path, monkeypatch):
    monkeypatch.setenv(code_engine.PROFILE_ENV, str(tmp_path / "no-existe.env"))
    switch = LocalSwitchBackend(LlamaServerBackend("http://llama.test/v1", "gemma4-e4b"), persist=False)
    assert code_engine.configure(switch) is None and code_engine.current() is None


def test_configure_with_a_profile_registers_the_engine(tmp_path, monkeypatch):
    profile = _profile(tmp_path)
    monkeypatch.setenv(code_engine.PROFILE_ENV, str(profile.path))
    llama = LlamaServerBackend("http://llama.test/v1", "gemma4-e4b")
    llama.served_status = lambda: {"ready": True, "served": "gemma4-e4b"}
    switch = LocalSwitchBackend(llama, persist=False)
    try:
        engine = code_engine.configure(switch)
        assert engine is code_engine.current() and engine.profile.alias == "mellum2.1"
    finally:
        code_engine._ENGINE = None


def test_with_the_core_mellum_stays_loaded_and_runs_talk_to_its_server(tmp_path, monkeypatch):
    # Con el núcleo (12/11), la charla es Gemma E2B en el procesador y Mellum vive en la placa:
    # nadie cambia de modelo, cada corrida le habla a su servidor.
    profile = _profile(tmp_path)
    monkeypatch.setenv(code_engine.PROFILE_ENV, str(profile.path))
    monkeypatch.setenv(code_engine.CODE_URL_ENV, "http://127.0.0.1:8000/v1/")
    monkeypatch.setenv("DAIMON_LOCAL_NUCLEO", "1")
    llama = LlamaServerBackend("http://127.0.0.1:8005/v1", "daimon-charla")
    switch = LocalSwitchBackend(llama, persist=False)
    switch.control = None  # si alguien quisiera cambiar de modelo, reventaría acá

    async def run():
        async with engine.lease() as leased:
            return leased

    try:
        engine = code_engine.configure(switch)
        assert isinstance(engine, code_engine.FixedCodeEngine) and engine is code_engine.current()
        leased = asyncio.run(run())
        base = AgentEndpoint(base_url="http://127.0.0.1:8005/v1", model="daimon-charla")
        endpoint = leased.endpoint(base)
        assert (endpoint.base_url, endpoint.model) == ("http://127.0.0.1:8000/v1", "mellum2.1")
        # El chat sigue en el núcleo.
        assert switch.llama.base_url == "http://127.0.0.1:8005/v1"
    finally:
        code_engine._ENGINE = None


@pytest.mark.parametrize(
    ("nucleo", "url"),
    [("", "http://127.0.0.1:8000/v1"), ("1", "http://192.168.1.20:8000/v1"), ("1", "https://api.otro.com/v1")],
    ids=["sin-nucleo", "otra-maquina", "afuera"],
)
def test_the_fixed_mode_needs_the_core_and_this_machine(tmp_path, monkeypatch, nucleo, url):
    # /optimus, 12/11: olvidada en el .env sin núcleo mandaba las corridas a Gemma con el perfil de
    # Mellum; con otra dirección, el código y la clave salían de la máquina. Ahora se cambia como siempre.
    profile = _profile(tmp_path)
    monkeypatch.setenv(code_engine.PROFILE_ENV, str(profile.path))
    monkeypatch.setenv(code_engine.CODE_URL_ENV, url)
    monkeypatch.setenv("DAIMON_LOCAL_NUCLEO", nucleo)
    llama = LlamaServerBackend("http://llama.test/v1", "gemma4-e4b")
    llama.served_status = lambda: {"ready": True, "served": "gemma4-e4b"}
    switch = LocalSwitchBackend(llama, persist=False)
    try:
        assert isinstance(code_engine.configure(switch), CodeEngine)
    finally:
        code_engine._ENGINE = None


# -- la corrida del agente -------------------------------------------------------------


class _RecordingEngine:
    """Un motor de código que dice cuándo se lo pidió y cuándo se lo soltó."""

    def __init__(self, profile):
        self.profile = profile
        self.events: list[str] = []

    def lease(self):
        from contextlib import asynccontextmanager

        @asynccontextmanager
        async def _lease():
            self.events.append("acquire")
            try:
                yield self.profile
            finally:
                self.events.append("release")

        return _lease()


def _coder_run(monkeypatch, tmp_path, *, model_ref="local", fail=False, relevo_ref=None, fail_first=False):
    from daimon_host.agent_runtime import AgentTaskExecutor
    from daimon_host.agents.openai_agent import AgentOutcome

    worktree = tmp_path / "wt"
    worktree.mkdir()
    engine = _RecordingEngine(_profile(tmp_path))
    seen: dict = {}

    async def fake_run_tool_agent(*, endpoint, max_steps, max_tokens, **_):
        engine.events.append("run")
        seen.update(endpoint=endpoint, max_steps=max_steps, max_tokens=max_tokens)
        seen.setdefault("endpoints", []).append(endpoint)
        if fail or (fail_first and len(seen["endpoints"]) == 1):
            raise RuntimeError("se cayó el servidor")
        return AgentOutcome(output="listo", model_id=endpoint.model)

    monkeypatch.setattr(code_engine, "_ENGINE", engine)
    monkeypatch.setattr("daimon_host.agents.openai_agent.run_tool_agent", fake_run_tool_agent, raising=True)
    monkeypatch.setattr("daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: worktree)
    monkeypatch.setattr(
        "daimon_host.agent_runtime.model_agents._resolve_native_endpoint",
        lambda policy, connections, **_: AgentEndpoint(base_url="http://llama.test/v1", model="gemma4-e4b"),
    )

    async def no_tests(workspace, *, timeout_s):
        from daimon_host.agents.verify_env import VerifyEnvironment

        return VerifyEnvironment(ready=False)

    monkeypatch.setattr("daimon_host.agent_runtime.model_agents.prepare_test_environment", no_tests)

    class _State:
        local = cloud_backend = provider_connections = vision_captioner = None

    context = {
        "task": {"id": "t1", "title": "Arreglar", "instructions": "Arreglá add", "agent_id": "native-coder"},
        "run": {
            "id": "r1",
            "objective": "Arreglar",
            "workspace": str(worktree),
            "policy": {
                "model_ref": model_ref,
                "max_steps": 6,
                "timeout_seconds": 60,
                **({"relevo_ref": relevo_ref} if relevo_ref else {}),
            },
        },
        "session": {"metadata": {}},
        "dependencies": [],
        "attachments": [],
        "is_terminal_node": False,
    }
    run = AgentTaskExecutor(_State())._run_native_coder(context)
    return engine, seen, run


def test_a_local_coding_run_programs_with_mellum_as_it_was_measured(monkeypatch, tmp_path):
    engine, seen, run = _coder_run(monkeypatch, tmp_path)
    result = asyncio.run(run)
    assert engine.events == ["acquire", "run", "release"]
    assert seen["endpoint"].model == "mellum2.1" and seen["endpoint"].context_tokens == 32768
    assert seen["endpoint"].keep_reasoning and seen["endpoint"].extra_body["temperature"] == 0.6
    assert seen["max_tokens"] == 8192
    # El producto topea en 60 pasos: el piso del perfil llega hasta ahí, no más.
    assert seen["max_steps"] == 60
    assert result.output == "listo"


def test_mellum_is_released_even_when_the_run_fails(monkeypatch, tmp_path):
    engine, _, run = _coder_run(monkeypatch, tmp_path, fail=True)
    with pytest.raises(RuntimeError, match="se cayó"):
        asyncio.run(run)
    assert engine.events == ["acquire", "run", "release"]


def test_a_local_relevo_programs_with_mellum_too(monkeypatch, tmp_path):
    """El relevo «local» es el mismo modelo con la conversación limpia: Mellum, no la charla.

    Sin el perfil, el relevo salía con el endpoint de la charla: con el núcleo prendido, una tarea
    que Mellum no pudo la seguía Gemma E2B (13/11).
    """
    engine, seen, run = _coder_run(monkeypatch, tmp_path, relevo_ref="local", fail_first=True)
    asyncio.run(run)
    assert [e.model for e in seen["endpoints"]] == ["mellum2.1", "mellum2.1"]
    assert all(e.context_tokens == 32768 for e in seen["endpoints"])
    assert engine.events == ["acquire", "run", "run", "release"], "Mellum sigue cargado durante el relevo"


def test_a_cloud_relevo_does_not_get_the_mellum_profile(monkeypatch, tmp_path):
    engine, seen, run = _coder_run(monkeypatch, tmp_path, relevo_ref="cloud", fail_first=True)
    asyncio.run(run)
    assert [e.model for e in seen["endpoints"]] == ["mellum2.1", "gemma4-e4b"]


def test_a_cloud_run_never_touches_the_local_model(monkeypatch, tmp_path):
    engine, seen, run = _coder_run(monkeypatch, tmp_path, model_ref="connection:pc_1")
    asyncio.run(run)
    assert engine.events == ["run"]
    assert seen["endpoint"].model == "gemma4-e4b" and seen["endpoint"].context_tokens != 32768
    # La nube tiene su propio tope por turno (A/B del 11/12), no el del perfil de Mellum.
    assert seen["max_tokens"] == 8192


def test_the_profile_turns_on_the_close_brake_only_for_its_runs(monkeypatch):
    from daimon_host.agent_runtime.model_agents import _close_tests_on

    monkeypatch.delenv("DAIMON_CLOSE_TESTS", raising=False)
    assert _close_tests_on({"close_tests": True})
    assert not _close_tests_on({"model_ref": "local"})


def test_the_launcher_gets_the_code_profile_and_gemma_its_own(tmp_path, monkeypatch):
    from daimon_host.backends.local_switch import LlamaServiceControl

    monkeypatch.delenv("DAIMON_LOCAL_MODEL_CONFIG", raising=False)
    calls: list[tuple[list[str], dict]] = []
    control = LlamaServiceControl("http://127.0.0.1:9/v1", run=lambda argv, env: calls.append((argv, env)) or 0)
    control.start(timeout=0, config=tmp_path / "local-model.codigo.env")
    control.start(timeout=0)
    (code_argv, code_env), (_, chat_env) = calls
    assert code_argv[-1] == "up" and code_env["DAIMON_SERVICES"] == "llm"
    assert code_env["DAIMON_LOCAL_MODEL_CONFIG"] == str(tmp_path / "local-model.codigo.env")
    assert "DAIMON_LOCAL_MODEL_CONFIG" not in chat_env
