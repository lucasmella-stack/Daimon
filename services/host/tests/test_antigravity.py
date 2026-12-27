"""Gemini en el Editor, con la suscripción de Google (Antigravity CLI, `agy`), como Claude Code.

«integremos como integramos la suscripción de claude». Gemini CLI ya no sirve con
cuentas personales (Google lo cortó el 18/6/2026 y manda a Antigravity). `agy -p` corre sin
pantalla con eventos por renglón; su encierro propio no arranca en Ubuntu (probado el 13/12: el
comando vio `~/.ssh`, la red y los Documentos), así que, como con Claude, un gancho (`PreToolUse`)
cambia cada comando por `daimon-encierro '<comando>'`.

Lo que se comprobó con el programa real (1.5.30, 13/12) y estos tests fijan:
- El permiso se revisa contra el comando ORIGINAL y recién después corre el gancho, que lo
  reemplaza; un comando negado no llega al gancho.
- El gancho corre en cada comando permitido.
- Una acción negada en modo sin pantalla termina la corrida con la respuesta vacía y la lista en
  `denied_actions`.
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from daimon_host.agent_runtime import AgentTaskExecutor, agy_hook
from daimon_host.agent_runtime.agy_agent import _AGY_HOOK_NAME, _agy_settings, ensure_agy_hook
from daimon_host.agent_runtime.agy_stream import AgyStream
from daimon_host.app_state import AppState
from daimon_host.backends import StubBackend

HOOK = Path(agy_hook.__file__)
LAUNCHER = Path(agy_hook.__file__).parent / "encierro" / "daimon-encierro"


def _hook(call: object, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    base = {key: value for key, value in os.environ.items() if not key.startswith("DAIMON_AGY")}
    return subprocess.run(
        [sys.executable, "-I", str(HOOK)],
        input=json.dumps(call),
        capture_output=True,
        text=True,
        timeout=20,
        env={**base, **(env or {})},
    )


_CALL = {
    "toolCall": {
        "id": "c1",
        "name": "run_command",
        "args": {"CommandLine": "echo 'a b' > x", "WaitMsBeforeAsync": 5000},
    }
}
_DAIMON = {"DAIMON_AGY_SANDBOX": json.dumps(["/usr/bin/bwrap", "--"])}


# --- El gancho -----------------------------------------------------------------------------------


def test_fuera_de_daimon_el_gancho_no_toca_nada():
    """El archivo de ganchos es el global de la persona: su `agy` de todos los días sigue igual."""
    done = _hook(_CALL)
    assert done.returncode == 0 and json.loads(done.stdout) == {}


def test_en_una_corrida_de_daimon_el_comando_va_detras_del_lanzador_entero():
    done = _hook(_CALL, _DAIMON)
    answer = json.loads(done.stdout)
    assert answer["decision"] == "allow"
    # El comando viaja como UN argumento del lanzador; el resto de la llamada no se toca.
    assert answer["overwrite"] == {"CommandLine": f"{LAUNCHER} 'echo '\"'\"'a b'\"'\"' > x'"}


def test_otra_herramienta_no_se_toca():
    done = _hook({"toolCall": {"name": "read_file", "args": {"Path": "/x"}}}, _DAIMON)
    assert json.loads(done.stdout) == {}


@pytest.mark.parametrize(
    "call",
    [
        {},
        {"toolCall": {"name": "run_command"}},
        {"toolCall": {"name": "run_command", "args": {"CommandLine": 7}}},
        "no",
    ],
)
def test_un_comando_que_no_entiende_lo_niega_explicito(call):
    """`agy` deja pasar un gancho que falla sin decir nada; uno que dice «deny» lo respeta."""
    done = _hook(call, _DAIMON)
    assert done.returncode == 0 and json.loads(done.stdout)["decision"] == "deny"


# --- El archivo de ganchos -----------------------------------------------------------------------


def test_el_gancho_se_suma_al_archivo_global_sin_pisar_los_de_la_persona(tmp_path):
    hooks = tmp_path / "hooks.json"
    hooks.write_text(json.dumps({"suyo": {"Stop": [{"command": "true"}]}}), encoding="utf-8")
    assert ensure_agy_hook(hooks) is True
    saved = json.loads(hooks.read_text(encoding="utf-8"))
    assert saved["suyo"] == {"Stop": [{"command": "true"}]}
    (group,) = saved[_AGY_HOOK_NAME]["PreToolUse"]
    assert group["matcher"] == "run_command" and str(HOOK) in group["hooks"][0]["command"]
    # Una segunda vez no lo duplica.
    assert ensure_agy_hook(hooks) is True
    assert json.loads(hooks.read_text(encoding="utf-8")) == saved


def test_sin_archivo_lo_crea(tmp_path):
    hooks = tmp_path / "config" / "hooks.json"
    assert ensure_agy_hook(hooks) is True and _AGY_HOOK_NAME in json.loads(hooks.read_text(encoding="utf-8"))


def test_un_archivo_roto_no_se_pisa_y_avisa_que_no_hay_gancho(tmp_path):
    hooks = tmp_path / "hooks.json"
    hooks.write_text("{roto", encoding="utf-8")
    assert ensure_agy_hook(hooks) is False and hooks.read_text(encoding="utf-8") == "{roto"


# --- Los permisos de la corrida ------------------------------------------------------------------


def test_trabajando_con_gancho_los_comandos_se_permiten_y_lo_peligroso_se_niega(tmp_path):
    settings = _agy_settings(tmp_path, read_only=False, commands=True)
    assert settings["agentMode"] == "accept-edits"
    allow, deny = settings["permissions"]["allow"], settings["permissions"]["deny"]
    assert "command(*)" in allow and "read_url(*)" in allow
    assert f"read_file({Path.home() / '.ssh'})" in deny and f"read_file({Path.home() / '.gemini'})" in deny
    # Los ganchos de la carpeta corren fuera de todo encierro: el agente no puede escribirlos.
    for name in (".agents", ".agent", "_agents", "_agent"):
        assert f"write_file({tmp_path / name})" in deny


def test_sin_gancho_no_hay_comandos(tmp_path):
    """Si no se pudo poner el gancho, un comando permitido correría sin encierro: se niegan todos."""
    settings = _agy_settings(tmp_path, read_only=False, commands=False)
    assert not any(rule.startswith("command(") for rule in settings["permissions"]["allow"])


def test_contestando_no_se_escribe_nada(tmp_path):
    settings = _agy_settings(tmp_path, read_only=True, commands=True)
    assert "write_file(*)" in settings["permissions"]["deny"]


# --- La salida, renglón por renglón -------------------------------------------------------------


def _step(index: int, state: str, **extra: Any) -> str:
    return json.dumps(
        {
            "event": "step_update",
            "step_update": {"conversation_id": "conv-1", "step_index": index, "state": state, **extra},
        }
    )


def _tool(index: int, name: str, params: dict[str, Any], output: str | None = None) -> list[str]:
    info: dict[str, Any] = {"name": name, "parameters": params}
    done_info = {**info, **({"output": output} if output is not None else {})}
    return [
        _step(index, "ACTIVE", step_type="tool", tool_name=name, tool_info=info),
        _step(index, "DONE", step_type="tool", tool_name=name, tool_info=done_info),
    ]


def _result(response: str = "Listo.", status: str = "SUCCESS", **extra: Any) -> str:
    usage = {"input_tokens": 120, "output_tokens": 30, "thinking_tokens": 10, "total_tokens": 150}
    return json.dumps(
        {
            "event": "result",
            "result": {"conversation_id": "conv-1", "status": status, "response": response, "usage": usage, **extra},
        }
    )


_INIT = json.dumps(
    {
        "event": "init",
        "conversation_id": "conv-1",
        "init": {"cwd": "/x", "tools": ["run_command"], "model": "gemini-4-neon"},
    }
)


def _feed(lines: list[str], workspace: Path) -> tuple[AgyStream, list[str], list[dict[str, Any]]]:
    reports: list[str] = []
    steps: list[dict[str, Any]] = []
    stream = AgyStream(workspace, on_report=reports.append, on_step=steps.append)
    for line in lines:
        stream.feed(line)
    return stream, reports, steps


def test_cada_herramienta_queda_como_un_paso_del_hilo(tmp_path):
    archivo = str(tmp_path / "calc.py")
    lines = [
        _INIT,
        *_tool(2, "read_file", {"Path": archivo}, "2 lines, 33 bytes"),
        *_tool(3, "edit_file", {"Path": archivo}),
        *_tool(4, "write_file", {"Path": str(tmp_path / "NOTAS.md")}),
        *_tool(
            5,
            "run_command",
            {"CommandLine": "echo listo"},
            "A pre-tool hook changed the arguments of this tool call before it ran. Changed: CommandLine.\n\nCommand exited with code 0.\n\nCommand output:\nlisto\r\n",
        ),
        *_tool(6, "search_web", {"query": "python sum"}),
        "no es json",
        _result("Arreglé suma."),
    ]
    stream, reports, steps = _feed(lines, tmp_path)
    assert [step["tool"] for step in steps] == ["file_read", "file_edit", "file_write", "run_command", "la web"]
    assert steps[0]["detail"] == "calc.py" and steps[2]["detail"] == "NOTAS.md"
    # Lo que dijo el comando queda; el aviso del gancho, que es de Daimon, no.
    assert steps[3]["ok"] and "listo" in steps[3]["output"] and "pre-tool hook" not in steps[3]["output"]
    assert len(reports) == 5
    assert stream.finished and not stream.is_error and stream.output == "Arreglé suma."
    assert stream.conversation_id == "conv-1" and stream.started
    assert stream.usage["input_tokens"] == 120 and stream.usage["output_tokens"] == 30


def test_una_accion_negada_se_explica_en_vez_de_quedar_muda(tmp_path):
    lines = [_INIT, _result("", denied_actions=[{"action": "execute_url", "display_name": "Browser"}])]
    stream, _reports, _steps = _feed(lines, tmp_path)
    assert stream.finished and stream.is_error
    assert "execute_url" in stream.output and "no tiene permiso" in stream.output


def test_un_estado_que_no_es_exito_es_error(tmp_path):
    stream, _r, _s = _feed([_result("cupo agotado", status="ERROR")], tmp_path)
    assert stream.is_error and stream.output == "cupo agotado"


# --- La corrida ----------------------------------------------------------------------------------


def _context(
    task_id: str, session: str | None = "sesion-1", agent: str = "antigravity", policy: dict | None = None
) -> dict[str, Any]:
    from daimon_host.paths import DAIMON_ROOT

    return {
        "task": {"id": task_id, "agent_id": agent, "title": "Editar", "instructions": "Aplicá el cambio"},
        "run": {"objective": "Entregar un cambio", "workspace": str(DAIMON_ROOT), "policy": policy or {}},
        "session": {"id": session} if session else None,
        "dependencies": [],
    }


def _executor(
    monkeypatch, tmp_path, runs: list[tuple[int, list[str]]], calls: list[dict[str, Any]]
) -> AgentTaskExecutor:
    pending = list(runs)

    async def line_runner(args, cwd, env, timeout, on_line):
        calls.append({"args": args, "env": env, "cwd": cwd})
        code, lines = pending.pop(0)
        for line in lines:
            on_line(line)
        return code, ""

    monkeypatch.setattr("daimon_host.agent_runtime.agy_agent.shutil.which", lambda _name: "/bin/agy")
    monkeypatch.setattr("daimon_host.agent_runtime.agy_agent.sandbox_prefix", lambda *a, **k: ["/usr/bin/bwrap", "--"])
    monkeypatch.setattr("daimon_host.agent_runtime.agy_agent._AGY_HOOKS_FILE", tmp_path / "hooks.json")
    monkeypatch.setattr("daimon_host.agent_runtime.agy_agent.data_dir", lambda: tmp_path / "datos")
    state = cast(AppState, SimpleNamespace(local=StubBackend(), cloud_backend=None))
    return AgentTaskExecutor(state, cli_line_runner=line_runner)


def test_la_corrida_lanza_agy_sin_pantalla_encerrado_y_con_el_modelo_elegido(monkeypatch, tmp_path):
    calls: list[dict[str, Any]] = []
    executor = _executor(
        monkeypatch, tmp_path, [(0, [_INIT, *_tool(2, "read_file", {"Path": "a.py"}), _result()])], calls
    )
    monkeypatch.setenv("GEMINI_API_KEY", "no-se-filtra")
    policy = {"writer_model": "gemini-4-neon", "writer_effort": "high"}
    result = asyncio.run(executor.execute(_context("t-agy-1", policy=policy)))

    args, env = calls[0]["args"], calls[0]["env"]
    assert args[:3] == ["agy", "-p", args[2]] and "Aplicá el cambio" in args[2]
    assert args[args.index("--output-format") + 1] == "stream-json"
    assert args[args.index("--mode") + 1] == "accept-edits"
    assert args[args.index("--model") + 1] == "gemini-4-neon" and args[args.index("--effort") + 1] == "high"
    assert "--dangerously-skip-permissions" not in args
    settings = json.loads(args[args.index("--settings") + 1])
    assert "command(*)" in settings["permissions"]["allow"]
    assert json.loads(env["DAIMON_AGY_SANDBOX"]) == ["/usr/bin/bwrap", "--"]
    assert "GEMINI_API_KEY" not in env
    assert (tmp_path / "hooks.json").is_file()
    assert result.output == "Listo." and result.model_id == "antigravity-subscription"
    assert result.metadata["provider"] == "antigravity" and result.metadata["billing"] == "google-subscription"


def test_un_modelo_con_forma_de_bandera_no_se_pasa(monkeypatch, tmp_path):
    calls: list[dict[str, Any]] = []
    executor = _executor(monkeypatch, tmp_path, [(0, [_result()])], calls)
    asyncio.run(executor.execute(_context("t-agy-2", policy={"writer_model": "--yolo", "writer_effort": "loquisimo"})))
    args = calls[0]["args"]
    assert "--model" not in args and "--effort" not in args


def test_la_sesion_sigue_la_misma_conversacion_de_gemini(monkeypatch, tmp_path):
    calls: list[dict[str, Any]] = []
    runs = [(0, [_INIT, _result("primera")]), (0, [_INIT, _result("segunda")])]
    executor = _executor(monkeypatch, tmp_path, runs, calls)
    asyncio.run(executor.execute(_context("t-agy-3")))
    asyncio.run(executor.execute(_context("t-agy-4")))
    assert "--conversation" not in calls[0]["args"]
    second = calls[1]["args"]
    assert second[second.index("--conversation") + 1] == "conv-1"


def test_sin_sesion_no_se_guarda_ni_se_retoma_nada(monkeypatch, tmp_path):
    calls: list[dict[str, Any]] = []
    executor = _executor(monkeypatch, tmp_path, [(0, [_INIT, _result()]), (0, [_INIT, _result()])], calls)
    asyncio.run(executor.execute(_context("t-agy-5", session=None)))
    asyncio.run(executor.execute(_context("t-agy-6", session=None)))
    assert all("--conversation" not in call["args"] for call in calls)


def test_si_la_conversacion_guardada_no_arranca_se_sigue_sin_ella(monkeypatch, tmp_path):
    calls: list[dict[str, Any]] = []
    runs = [(0, [_INIT, _result("primera")]), (1, []), (0, [_INIT, _result("de nuevo")])]
    executor = _executor(monkeypatch, tmp_path, runs, calls)
    asyncio.run(executor.execute(_context("t-agy-7")))
    result = asyncio.run(executor.execute(_context("t-agy-8")))
    assert "--conversation" in calls[1]["args"] and "--conversation" not in calls[2]["args"]
    assert result.output == "de nuevo"


def test_un_error_del_programa_se_muestra(monkeypatch, tmp_path):
    calls: list[dict[str, Any]] = []
    executor = _executor(
        monkeypatch, tmp_path, [(0, [_INIT, _result("Se agotó tu cupo semanal", status="ERROR")])], calls
    )
    with pytest.raises(RuntimeError, match="cupo semanal"):
        asyncio.run(executor.execute(_context("t-agy-9", session=None)))


def test_contestando_los_comandos_van_encerrados_sin_poder_escribir(monkeypatch, tmp_path):
    calls: list[dict[str, Any]] = []
    seen: dict[str, Any] = {}

    def prefix(root, **kwargs):
        seen.update(kwargs)
        return ["/usr/bin/bwrap", "--"]

    executor = _executor(monkeypatch, tmp_path, [(0, [_INIT, _result("Es así.")])], calls)
    monkeypatch.setattr("daimon_host.agent_runtime.agy_agent.sandbox_prefix", prefix)
    result = asyncio.run(executor.execute(_context("t-agy-10", agent="antigravity-answer", session=None)))
    settings = json.loads(calls[0]["args"][calls[0]["args"].index("--settings") + 1])
    assert seen["allow_writes"] is False
    assert "write_file(*)" in settings["permissions"]["deny"]
    assert result.metadata["terminal_allowed"] is False and result.output == "Es así."


def test_si_el_gancho_no_se_pudo_poner_no_hay_comandos(monkeypatch, tmp_path):
    calls: list[dict[str, Any]] = []
    executor = _executor(monkeypatch, tmp_path, [(0, [_result()])], calls)
    (tmp_path / "hooks.json").write_text("{roto", encoding="utf-8")
    asyncio.run(executor.execute(_context("t-agy-11", session=None)))
    settings = json.loads(calls[0]["args"][calls[0]["args"].index("--settings") + 1])
    assert not any(rule.startswith("command(") for rule in settings["permissions"]["allow"])
    assert "DAIMON_AGY_SANDBOX" not in calls[0]["env"]


def test_un_comando_que_falla_queda_marcado_con_su_codigo(tmp_path):
    salida = "A pre-tool hook changed the arguments of this tool call before it ran. Changed: CommandLine.\n\nCommand exited with code 1.\n\nCommand output:\nFAILED test_x\r\n"
    _stream, _reports, steps = _feed([*_tool(2, "run_command", {"CommandLine": "pytest"}, salida), _result()], tmp_path)
    (step,) = steps
    assert step["ok"] is False and step["output"].startswith("exit=1\n") and "FAILED test_x" in step["output"]
