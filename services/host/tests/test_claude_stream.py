"""Claude Code con la salida por renglones: cada herramienta que usa queda como un paso del hilo.

Las salidas son ficticias, con la forma de `--output-format stream-json`. No se corre `claude`.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from daimon_host.agent_kernel import progress
from daimon_host.agent_runtime import AgentTaskExecutor, claude_stream
from daimon_host.agent_runtime._base import _default_cli_line_runner
from daimon_host.agent_runtime.claude_connectors import Lent
from daimon_host.agent_runtime.claude_stream import ClaudeStream
from daimon_host.app_state import AppState
from daimon_host.backends import StubBackend
from daimon_host.paths import DAIMON_ROOT


@pytest.fixture(autouse=True)
def _el_encierro_anda(monkeypatch):
    # `which` contesta un programa de mentira: sin esto se lo intentaría correr para ver si encierra.
    monkeypatch.setattr("daimon_host.agents.sandbox._can_enclose", lambda _bwrap: True)


def _use(tool_id: str, name: str, **tool_input: Any) -> str:
    block = {"type": "tool_use", "id": tool_id, "name": name, "input": tool_input}
    return json.dumps({"type": "assistant", "session_id": "s-1", "message": {"content": [block]}})


def _done(tool_id: str, content: Any = "ok", *, is_error: bool = False) -> str:
    block = {"type": "tool_result", "tool_use_id": tool_id, "content": content, "is_error": is_error}
    return json.dumps({"type": "user", "message": {"content": [block]}})


def _result(text: str = "cambio listo", *, is_error: bool = False) -> str:
    return json.dumps(
        {
            "type": "result",
            "subtype": "success",
            "is_error": is_error,
            "result": text,
            "session_id": "s-1",
            "usage": {"input_tokens": 12, "output_tokens": 5},
        }
    )


def _run(lines: list[str], workspace: Path = DAIMON_ROOT) -> tuple[ClaudeStream, list[str], list[dict[str, Any]]]:
    reports: list[str] = []
    steps: list[dict[str, Any]] = []
    stream = ClaudeStream(workspace, on_report=reports.append, on_step=steps.append)
    for line in lines:
        stream.feed(line)
    return stream, reports, steps


def test_cada_herramienta_queda_como_un_paso_con_la_ruta_relativa_a_la_carpeta():
    archivo = str(DAIMON_ROOT / "services/host/precios.py")
    stream, reports, steps = _run(
        [
            json.dumps({"type": "system", "subtype": "init", "session_id": "s-1", "tools": ["Read"]}),
            _use("t1", "Read", file_path=archivo, offset=231, limit=70),
            _done("t1", "contenido largo del archivo que no se guarda"),
            _use("t2", "Edit", file_path=archivo, old_string="iva = 0.21", new_string="iva = 0.105"),
            _done("t2"),
            _use("t3", "Grep", pattern="def total"),
            _done("t3", [{"type": "text", "text": "precios.py:3"}]),
            _use("t4", "Write", file_path=str(DAIMON_ROOT / "nuevo.txt"), content="hola"),
            _done("t4"),
            _result(),
        ]
    )
    # Entre una herramienta y la otra está pensando: el cartel de la última ya no es verdad.
    assert reports == [
        "Pensando el siguiente paso…",
        "Leyendo services/host/precios.py, líneas 231–300",
        "Leí services/host/precios.py, líneas 231–300 · pensando el siguiente paso…",
        "Editando services/host/precios.py",
        "Edité services/host/precios.py · pensando el siguiente paso…",
        "Buscando «def total»",
        "Busqué «def total» · pensando el siguiente paso…",
        "Escribiendo nuevo.txt",
        "Escribí nuevo.txt · pensando el siguiente paso…",
    ]
    assert [(s["tool"], s["text"], s["ok"]) for s in steps] == [
        ("file_read", "Leí services/host/precios.py, líneas 231–300", True),
        ("file_edit", "Edité services/host/precios.py", True),
        ("grep_search", "Busqué «def total»", True),
        ("file_write", "Escribí nuevo.txt", True),
    ]
    assert steps[1]["old"] == "iva = 0.21" and steps[1]["new"] == "iva = 0.105"
    # Lo que leyó no viaja con el paso.
    assert "contenido largo" not in json.dumps(steps)
    assert stream.finished and stream.output == "cambio listo" and not stream.is_error
    assert stream.usage == {"input_tokens": 12, "output_tokens": 5} and stream.session_id == "s-1"


def test_una_herramienta_que_falla_queda_marcada_con_su_error():
    _, _, steps = _run(
        [_use("t1", "Edit", file_path="app.py"), _done("t1", "String to replace not found", is_error=True)]
    )
    assert steps[0]["ok"] is False and "String to replace not found" in steps[0]["output"]


def test_un_archivo_que_empieza_con_la_palabra_error_no_marca_la_lectura_como_fallida():
    # Si salió bien lo dice `is_error`, no lo que traía el archivo.
    _, _, steps = _run([_use("t1", "Read", file_path="log.txt"), _done("t1", "error: disco lleno\n(línea de un log)")])
    assert steps[0]["ok"] is True and "output" not in steps[0]


def test_lo_que_no_se_entiende_se_ignora_y_no_corta_la_corrida():
    stream, reports, steps = _run(
        [
            "no es json",
            "",
            "[1, 2]",
            json.dumps({"type": "evento_que_todavia_no_existe", "algo": 1}),
            json.dumps({"type": "assistant", "message": {"content": "texto suelto"}}),
            json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "pienso"}]}}),
            # Un resultado de una herramienta que nunca empezó.
            _done("fantasma"),
            _use("t1", "HerramientaNueva", lo_que_sea=1),
            _done("t1"),
            _result(),
        ]
    )
    assert reports == ["Usando HerramientaNueva", "Usé HerramientaNueva · pensando el siguiente paso…"]
    assert [s["text"] for s in steps] == ["Usé HerramientaNueva"]
    assert stream.finished and stream.output == "cambio listo"


def test_la_consola_misMEM_y_la_web_se_leen_como_pasos_y_buscar_herramientas_no():
    stream, _, steps = _run(
        [
            _use("t0", "ToolSearch", query="select:mcp__mismem__recall"),
            _done("t0"),
            _use("t1", "mcp__mismem__recall", query="Daimon"),
            _done("t1"),
            _use("t2", "WebSearch", query="llama.cpp"),
            _done("t2"),
            _use("t3", "Bash", command="pytest -q"),
            _done("t3", "3 passed"),
            _result(),
        ]
    )
    assert [s["text"] for s in steps] == ["Usé misMEM", "Usé la web", "Corrí pytest -q"]
    assert stream.finished


def test_la_herramienta_de_un_conector_se_lee_sin_su_nombre_interno():
    _stream, reports, steps = _run([_use("t1", "mcp__mi-tienda__buscar_pedidos"), _done("t1")])
    assert (reports[0], steps[0]["text"]) == ("Usando buscar_pedidos de mi-tienda", "Usé buscar_pedidos de mi-tienda")


def test_sin_senal_se_dice_que_esta_reintentando_y_al_volver_se_va():
    """El evento es el del programa real con la red cortada (2.1.354, 28/12)."""

    def retry(attempt: int, status: int | None = None) -> str:
        return json.dumps(
            {"type": "system", "subtype": "api_retry", "attempt": attempt, "max_retries": 10, "error_status": status}
        )

    answer = json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "hola"}]}})
    stream, reports, _steps = _run([retry(1), retry(2, 529), answer, answer])

    assert reports == [
        "Sin conexión con Claude, probando de nuevo (1 de 10)",
        "Claude está con problemas, probando de nuevo (2 de 10)",
        "Pensando el siguiente paso…",
    ]
    # Reintentar no es haber empezado: si termina fallando, el pedido se puede repetir.
    assert not _run([retry(1)])[0].started


def _init(**servers: str) -> str:
    listed = [{"name": name, "status": status} for name, status in servers.items()]
    return json.dumps({"type": "system", "subtype": "init", "session_id": "s-1", "mcp_servers": listed})


def test_mientras_espera_a_los_conectores_se_dice_y_queda_cual_no_anduvo(monkeypatch):
    """Hasta `init` el programa no dice nada: con uno caído eran 30 s de «trabajando» en cada pedido (28/12)."""
    reports: list[str] = []
    monkeypatch.setattr(progress, "report", lambda _task_id, text: reports.append(text))
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents.claude_connectors.lent_servers",
        lambda *_, **__: Lent({"empresa": {"command": "x"}}, ["mcp__empresa__buscar"], {}),
    )
    statuses = {"empresa": "failed", "foro": "pending", "ci": "needs-auth", "misMEM": "connected"}
    result = asyncio.run(_executor(monkeypatch, [_init(**statuses), _result()]).execute(_context("tarea-1")))

    assert reports == ["Conectando con tus conectores", "Pensando el siguiente paso…"]
    assert [(step["text"], step["ok"]) for step in result.metadata["steps"]] == [
        ("Conexión con empresa", False),
        ("foro tarda en conectarse: arranqué sin esperarlo", True),
        ("Conexión con ci", False),
    ]


def test_sin_conectores_prestados_no_se_dice_que_se_conecta(monkeypatch):
    reports: list[str] = []
    monkeypatch.setattr(progress, "report", lambda _task_id, text: reports.append(text))
    asyncio.run(_executor(monkeypatch, [_init(), _result()]).execute(_context("tarea-1")))
    assert reports == ["Pensando el siguiente paso…"]


#: Lo que el programa manda mientras el modelo piensa o escribe (2.1.354, con `--include-partial-messages`).
_ALIVE = [
    json.dumps({"type": "system", "subtype": "thinking_tokens", "estimated_tokens": 50}),
    json.dumps({"type": "stream_event", "event": {"type": "content_block_delta"}}),
]


class _Clocked:
    """Una corrida con el reloj en la mano: `at(segundo, renglones)` da el cartel que queda a la vista."""

    def __init__(self) -> None:
        self.now, self.reports = 0.0, [""]
        self.stream = ClaudeStream(DAIMON_ROOT, on_report=self.reports.append, clock=lambda: self.now)

    def at(self, second: float, *lines: str) -> str:
        self.now = second
        for line in lines:
            self.stream.feed(line)
        self.stream.tick()
        return self.reports[-1]


def test_si_claude_no_contesta_se_dice_hace_cuanto_y_al_volver_se_va():
    """Con la señal colgada, sin cortarse, el programa real calla hasta diez minutos (medido el 28/12)."""
    run = _Clocked()
    # `requesting` es que el pedido salió, no que alguien contestó.
    requesting = json.dumps({"type": "system", "subtype": "status", "status": "requesting"})
    assert run.at(0, _init(), requesting) == "Pensando el siguiente paso…"
    assert run.at(29) == "Pensando el siguiente paso…"
    assert run.at(31) == "Claude no contesta hace 31 s: puede ser la conexión"
    assert run.at(125) == "Claude no contesta hace 2 min: puede ser la conexión"
    assert run.at(126, _ALIVE[1]) == "Pensando el siguiente paso…"
    # Terminada, no se dice nada más.
    run.at(127, _result())
    assert run.at(500) == "Pensando el siguiente paso…"


@pytest.mark.parametrize("sign", _ALIVE)
def test_pensar_o_escribir_mucho_rato_no_es_quedarse_sin_conexion(sign):
    run = _Clocked()
    run.at(0, _init())
    assert {run.at(second, sign) for second in range(20, 600, 20)} == {"Pensando el siguiente paso…"}


def test_una_herramienta_que_tarda_no_es_silencio_y_el_reloj_arranca_cuando_termina():
    run = _Clocked()
    assert run.at(0, _use("t1", "Bash", command="pytest -q")) == "Corriendo pytest -q"
    assert run.at(300) == "Corriendo pytest -q"
    assert run.at(301, _done("t1", "3 passed")) == "Corrí pytest -q · pensando el siguiente paso…"
    assert run.at(330) == "Corrí pytest -q · pensando el siguiente paso…"
    assert run.at(332) == "Claude no contesta hace 31 s: puede ser la conexión"
    assert run.at(333, _ALIVE[0]) == "Corrí pytest -q · pensando el siguiente paso…"


def test_con_dos_herramientas_a_la_vez_el_cartel_queda_en_la_que_sigue():
    run = _Clocked()
    run.at(0, _use("t1", "Bash", command="pytest -q"), _use("t2", "Read", file_path="app.py"))
    assert run.at(1, _done("t2")) == "Corriendo pytest -q"
    assert run.at(2, _done("t1", "ok")) == "Corrí pytest -q · pensando el siguiente paso…"


def test_una_espera_que_ya_tiene_su_motivo_no_se_confunde_con_la_conexion():
    compacting = json.dumps({"type": "system", "subtype": "status", "status": "compacting"})
    retry = json.dumps({"type": "system", "subtype": "api_retry", "attempt": 1, "max_retries": 10})
    run = _Clocked()
    run.stream.connecting()
    assert run.at(50) == "Conectando con tus conectores"
    run.at(51, _init())
    assert run.at(52, compacting) == run.at(110) == "Resumiendo lo charlado para hacer lugar"
    assert run.at(111, _ALIVE[1]) == "Pensando el siguiente paso…"
    # Del silencio pasó a reintentar: manda lo último que se supo.
    assert run.at(150).startswith("Claude no contesta hace 39 s")
    assert run.at(151, retry) == run.at(200) == "Sin conexión con Claude, probando de nuevo (1 de 10)"


def test_mientras_corre_alguien_mira_el_reloj_y_al_terminar_deja_de_mirar(monkeypatch):
    monkeypatch.setattr(claude_stream, "SILENCE_S", 0.05)
    monkeypatch.setattr(claude_stream, "CHECK_S", 0.01)
    reports: list[str] = []
    monkeypatch.setattr(progress, "report", lambda _task_id, text: reports.append(text))
    executor = _executor(monkeypatch, [])
    args_seen: list[str] = []

    async def hangs(args, cwd, env, timeout, on_line):
        args_seen.extend(args)
        on_line(_init())
        await asyncio.sleep(0.2)
        on_line(_result())
        return 0, ""

    executor.cli_line_runner = hangs

    async def run() -> int:
        await executor.execute(_context("tarea-1"))
        await asyncio.sleep(0)
        return len(asyncio.all_tasks())

    assert asyncio.run(run()) == 1  # sólo esta: nadie quedó mirando
    assert reports[0] == "Pensando el siguiente paso…" and "no contesta" in reports[1]
    # Sin esto, un archivo largo se escribe en silencio y parecería que no contesta.
    assert "--include-partial-messages" in args_seen


def test_el_objeto_unico_del_formato_viejo_tambien_se_lee():
    stream, _, _ = _run(['{"result":"cambio listo","usage":{"input_tokens":12,"output_tokens":5}}'])
    assert stream.finished and stream.output == "cambio listo"


def _context(task_id: str) -> dict[str, Any]:
    return {
        "task": {"id": task_id, "agent_id": "claude-code", "title": "Editar", "instructions": "Aplicá el cambio"},
        "run": {"objective": "Entregar un cambio", "workspace": str(DAIMON_ROOT), "policy": {}},
        "dependencies": [],
    }


def _executor(monkeypatch, lines: list[str], *, code: int = 0, seen: dict[str, Any] | None = None) -> AgentTaskExecutor:
    async def line_runner(args, cwd, env, timeout, on_line):
        if seen is not None:
            seen.update(args=args, env=env)
        for line in lines:
            on_line(line)
            if seen is not None and "during" not in seen and progress.steps("tarea-1"):
                # Mientras corre, el paso ya hecho se puede consultar: es lo que mira el hilo cada 2 s.
                seen["during"] = progress.steps("tarea-1")
        return code, ""

    monkeypatch.setattr("daimon_host.agent_runtime.cli_agents.shutil.which", lambda _name: "/bin/tool")
    state = cast(AppState, SimpleNamespace(local=StubBackend(), cloud_backend=None))
    return AgentTaskExecutor(state, cli_line_runner=line_runner)


def test_la_corrida_pide_renglones_muestra_los_pasos_en_vivo_y_los_deja_con_el_resultado(monkeypatch):
    seen: dict[str, Any] = {}
    lines = [
        _use("t1", "Read", file_path="precios.py"),
        _done("t1"),
        _use("t2", "Edit", file_path="precios.py"),
        _done("t2"),
        _result(),
    ]
    executor = _executor(monkeypatch, lines, seen=seen)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "must-not-leak")
    result = asyncio.run(executor.execute(_context("tarea-1")))

    args = seen["args"]
    assert args[args.index("--output-format") + 1] == "stream-json" and "--verbose" in args
    assert "--no-session-persistence" in args and "Bash" in args[args.index("--tools") + 1].split(",")
    assert "ANTHROPIC_API_KEY" not in seen["env"]
    assert [s["text"] for s in seen["during"]] == ["Leí precios.py"]
    assert result.output == "cambio listo" and (result.prompt_tokens, result.completion_tokens) == (12, 5)
    assert [s["text"] for s in result.metadata["steps"]] == ["Leí precios.py", "Edité precios.py"]
    assert progress.steps("tarea-1") == []  # se los llevó el resultado


def _session_context(task_id: str, session: str = "sesion-1") -> dict[str, Any]:
    return {**_context(task_id), "session": {"id": session, "metadata": {}}}


def _attempts(monkeypatch, outcomes: list[tuple[int, list[str]]]) -> tuple[AgentTaskExecutor, list[list[str]]]:
    """Un `claude` de mentira que da un resultado distinto en cada intento; devuelve los argumentos de cada uno."""
    calls: list[list[str]] = []

    async def line_runner(args, cwd, env, timeout, on_line):
        code, lines = outcomes[len(calls)]
        calls.append(args)
        for line in lines:
            on_line(line)
        return code, ""

    monkeypatch.setattr("daimon_host.agent_runtime.cli_agents.shutil.which", lambda _name: "/bin/tool")
    state = cast(AppState, SimpleNamespace(local=StubBackend(), cloud_backend=None))
    return AgentTaskExecutor(state, cli_line_runner=line_runner), calls


def _flag(args: list[str], name: str) -> str | None:
    return args[args.index(name) + 1] if name in args else None


def test_el_primer_pedido_de_una_sesion_abre_una_conversacion_y_el_siguiente_la_sigue(monkeypatch, tmp_path):
    """30/11: cada pedido arrancaba de cero con un resumen de los anteriores. Ahora la sesión de
    Daimon es una conversación de Claude Code: el primero la abre y los demás la retoman."""
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    executor, calls = _attempts(monkeypatch, [(0, [_result()]), (0, [_result()]), (0, [_result()])])

    first = asyncio.run(executor.execute(_session_context("tarea-a")))
    conversation = _flag(calls[0], "--session-id")
    assert conversation and "--resume" not in calls[0] and "--no-session-persistence" not in calls[0]
    assert first.metadata["continued"] is False

    # Claude Code la guarda por carpeta; con el archivo ahí, el pedido siguiente la retoma.
    (tmp_path / "projects" / "-la-carpeta").mkdir(parents=True)
    (tmp_path / "projects" / "-la-carpeta" / f"{conversation}.jsonl").write_text("{}", encoding="utf-8")
    asyncio.run(executor.execute(_session_context("tarea-b")))
    assert _flag(calls[1], "--resume") == conversation and "--session-id" not in calls[1]

    # Otra sesión de Daimon es otra conversación.
    asyncio.run(executor.execute(_session_context("tarea-c", session="sesion-2")))
    assert _flag(calls[2], "--session-id") not in (None, conversation)


def test_la_sesion_sigue_su_conversacion_aunque_pase_a_otra_copia(monkeypatch, tmp_path):
    """1/12: un turno que no cambia nada suelta la copia y el siguiente arranca en otra carpeta.
    La conversación era por sesión Y carpeta, así que ahí Claude empezaba de cero con un resumen.
    El programa la retoma desde cualquier carpeta (probado con el real, 2.1.332): es por sesión."""
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    executor, calls = _attempts(monkeypatch, [(0, [_result()]), (0, [_result()])])

    asyncio.run(executor.execute(_session_context("tarea-a")))
    conversation = _flag(calls[0], "--session-id")
    (tmp_path / "projects" / "-la-copia-vieja").mkdir(parents=True)
    (tmp_path / "projects" / "-la-copia-vieja" / f"{conversation}.jsonl").write_text("{}", encoding="utf-8")

    moved = _session_context("tarea-b")
    moved["run"]["workspace"] = str(DAIMON_ROOT / "services")
    asyncio.run(executor.execute(moved))
    assert _flag(calls[1], "--resume") == conversation


def test_el_modelo_elegido_en_el_desplegable_se_le_pide_al_programa(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    executor, calls = _attempts(monkeypatch, [(0, [_result()]), (0, [_result()]), (0, [_result()])])

    def with_model(task_id: str, model: object) -> dict[str, Any]:
        context = _session_context(task_id)
        context["run"]["policy"] = {"writer_model": model}
        return context

    with_effort = with_model("tarea-g", "opus")
    with_effort["run"]["policy"]["writer_effort"] = "high"
    picked = asyncio.run(executor.execute(with_effort))
    assert _flag(calls[0], "--model") == "opus" and picked.metadata["model"] == "opus"
    # El esfuerzo elegido al lado del modelo llega como el del programa.
    assert _flag(calls[0], "--effort") == "high" and picked.metadata["effort"] == "high"
    # Sin elegir no se pide ninguno: corre con el que tenga el programa.
    asyncio.run(executor.execute(_session_context("tarea-h")))
    assert "--model" not in calls[1] and "--effort" not in calls[1]
    # Algo guardado que parece otra bandera no llega al programa.
    odd = with_model("tarea-i", "--dangerously-skip-permissions")
    odd["run"]["policy"]["writer_effort"] = "altisimo"
    asyncio.run(executor.execute(odd))
    assert "--effort" not in calls[2]
    assert "--model" not in calls[2] and "--dangerously-skip-permissions" not in calls[2]


def test_contestar_y_escribir_son_la_misma_conversacion_y_contestar_no_tiene_con_que_escribir(monkeypatch, tmp_path):
    """Sin el hilo, «¿por?» no se entiende: la respuesta y el cambio de código tienen que seguir
    la misma conversación de Claude Code."""
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    executor, calls = _attempts(monkeypatch, [(0, [_result("hola")]), (0, [_result()])])

    answer = _session_context("tarea-j")
    answer["task"] = {**answer["task"], "agent_id": "claude-code-answer", "client_id": "answer"}
    asyncio.run(executor.execute(answer))
    write = _session_context("tarea-k")
    write["task"] = {**write["task"], "client_id": "implementation"}
    asyncio.run(executor.execute(write))

    # Contestando: lee, busca en la web y en misMEM; sin consola, sin escribir ni guardar en la memoria.
    assert _flag(calls[0], "--tools") == "Read,Glob,Grep,WebSearch,WebFetch,ToolSearch"
    allowed = (_flag(calls[0], "--allowedTools") or "").split(",")
    assert "mcp__mismem__recall" in allowed and "Bash" not in allowed
    assert not any(tool in allowed for tool in ("mcp__mismem", "mcp__mismem__capture", "mcp__mismem__mem_save"))
    # Trabajando: Claude entero, con consola, web y misMEM...
    assert _flag(calls[1], "--tools") == "Bash,Read,Edit,Write,Glob,Grep,WebSearch,WebFetch,ToolSearch"
    working = (_flag(calls[1], "--allowedTools") or "").split(",")
    assert working[:3] == ["Bash", "WebFetch", "WebSearch"]
    # De misMEM, buscar y guardar. Ni el servidor entero ni lo que borra o reescribe la memoria
    # (/optimus del 1/12: `mcp__mismem` a secas habilitaba `forget` y `mem_update` sin preguntar).
    assert {"mcp__mismem__recall", "mcp__mismem__capture", "mcp__mismem__mem_save"} <= set(working)
    assert not any(
        tool in working
        for tool in ("mcp__mismem", "mcp__mismem__forget", "mcp__mismem__mem_update", "mcp__mismem__consolidate")
    )
    # ...y ningún conector que actúe hacia afuera: lo que no está permitido, el programa lo rechaza.
    for call in calls:
        assert not any(
            word in (_flag(call, "--allowedTools") or "")
            for word in ("Gmail", "Drive", "Calendar", "shopify", "mcp__*")
        )
        assert "bypassPermissions" not in call and "--dangerously-skip-permissions" not in call
    assert _flag(calls[0], "--session-id") == _flag(calls[1], "--session-id") is not None


def test_un_conector_prestado_sirve_tambien_en_una_consulta(monkeypatch, tmp_path):
    """Decidido con el interruptor (28/12): la ayuda del «?» lo dice."""
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    server = {"empresa": {"type": "http", "url": "https://empresa.example/mcp"}}

    def lent(*_, read_only: bool) -> Lent:
        return Lent(server, ["mcp__empresa__buscar", *([] if read_only else ["mcp__empresa__guardar"])], {})

    monkeypatch.setattr("daimon_host.agent_runtime.cli_agents.claude_connectors.lent_servers", lent)
    executor, calls = _attempts(monkeypatch, [(0, [_result()]), (0, [_result()])])

    answer = _session_context("tarea-m")
    answer["task"] = {**answer["task"], "agent_id": "claude-code-answer", "client_id": "answer"}
    asyncio.run(executor.execute(answer))
    asyncio.run(executor.execute(_session_context("tarea-n")))

    for call in calls:
        assert "mcp__empresa__buscar" in (_flag(call, "--allowedTools") or "").split(",")
    # Contestando, lo que escribe no va aunque esté prendido.
    assert ["mcp__empresa__guardar" in (_flag(call, "--allowedTools") or "") for call in calls] == [False, True]
    assert "Bash" not in (_flag(calls[0], "--tools") or "")


def test_un_saludo_contestado_por_claude_tampoco_se_guarda_como_conclusion(monkeypatch):
    remembered: list[dict[str, Any]] = []
    monkeypatch.setattr("daimon_host.agent_runtime.cli_agents.shutil.which", lambda _name: "/bin/tool")
    state = cast(AppState, SimpleNamespace(local=StubBackend(), cloud_backend=None))
    executor = AgentTaskExecutor(state, remember=lambda **kwargs: remembered.append(kwargs))
    result = SimpleNamespace(output="¡Hola!", metadata={})

    def context(run_mode: str | None) -> dict[str, Any]:
        return {
            "is_terminal_node": True,
            "task": {"agent_id": "claude-code-answer"},
            "run": {"id": "r1", "objective": "hola", "workspace": "repos/demo", "policy": {"run_mode": run_mode}},
        }

    executor.remember_terminal_result(context("talk"), result)  # type: ignore[arg-type]
    assert remembered == []
    # Una consulta contestada sí es una conclusión.
    executor.remember_terminal_result(context("ask"), result)  # type: ignore[arg-type]
    assert len(remembered) == 1


def test_claude_arranca_solo_con_misMEM_y_su_clave_no_va_en_la_linea_de_comandos(monkeypatch, tmp_path):
    """30/11: un «hola» tardó 11 s. El programa cargaba los ~140 conectores de la cuenta, que acá no
    puede usar: 5,6 s con todos contra 2,5 s con sólo misMEM (medido con el programa real)."""
    import stat

    from daimon_host.paths import data_dir

    config = tmp_path / "config"
    config.mkdir()
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(config))
    secret = "Bearer clave-de-misMEM"
    (config / ".claude.json").write_text(
        json.dumps(
            {
                "mcpServers": {
                    "mismem": {"type": "http", "url": "https://mem.example/mcp", "headers": {"Authorization": secret}},
                    "otro": {"type": "http", "url": "https://otro.example"},
                },
                "oauthAccount": {"emailAddress": "x@example.com"},
            }
        ),
        encoding="utf-8",
    )
    executor, calls = _attempts(monkeypatch, [(0, [_result()])])

    asyncio.run(executor.execute(_session_context("tarea-m")))

    args = calls[0]
    assert "--strict-mcp-config" in args
    written = Path(_flag(args, "--mcp-config") or "")
    assert written.is_relative_to(data_dir()) and stat.S_IMODE(written.stat().st_mode) == 0o600
    assert json.loads(written.read_text(encoding="utf-8")) == {
        "mcpServers": {
            "mismem": {
                "type": "http",
                "url": "https://mem.example/mcp",
                "headers": {"Authorization": "${DAIMON_CONECTOR_0}"},
            }
        }
    }
    # La clave va en el entorno de Claude: ni en el archivo ni en los argumentos, que cualquier proceso puede ver.
    assert not any(secret in arg or "clave-de-misMEM" in arg for arg in args)


@pytest.mark.parametrize(
    "content", [None, "{no es json", "[]", '{"mcpServers": {"otro": {}}}', '{"mcpServers": {"mismem": "x"}}']
)
def test_sin_misMEM_configurado_claude_arranca_sin_conectores(monkeypatch, tmp_path, content):
    from daimon_host.agent_runtime.cli_agents import _claude_connectors

    config = tmp_path / "config"
    config.mkdir()
    if content is not None:
        (config / ".claude.json").write_text(content, encoding="utf-8")

    assert _claude_connectors({"CLAUDE_CONFIG_DIR": str(config)}) == (["--strict-mcp-config"], [])


def test_si_la_conversacion_no_arranca_se_sigue_sin_ella_como_antes(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    broken = [_result("No conversation found with session ID", is_error=True)]
    executor, calls = _attempts(monkeypatch, [(1, broken), (0, [_result("cambio listo")])])

    result = asyncio.run(executor.execute(_session_context("tarea-d")))

    assert result.output == "cambio listo" and len(calls) == 2
    assert "--no-session-persistence" in calls[1] and "--session-id" not in calls[1] and "--resume" not in calls[1]


def test_si_fallo_despues_de_ponerse_a_trabajar_no_se_repite_el_pedido(monkeypatch, tmp_path):
    """Repetirlo haría el trabajo (y el gasto) dos veces sobre una carpeta ya tocada."""
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    worked = [_use("t1", "Edit", file_path="precios.py"), _done("t1"), _result("se cortó", is_error=True)]
    executor, calls = _attempts(monkeypatch, [(1, worked), (0, [_result()])])

    with pytest.raises(RuntimeError, match="se cortó"):
        asyncio.run(executor.execute(_session_context("tarea-e")))
    assert len(calls) == 1


def test_sin_sesion_iniciada_el_error_que_se_ve_es_el_del_programa_aunque_se_reintente(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    login = [_result("Invalid API key · Please run /login", is_error=True)]
    executor, calls = _attempts(monkeypatch, [(1, login), (1, login)])

    with pytest.raises(RuntimeError, match="Please run /login"):
        asyncio.run(executor.execute(_session_context("tarea-f")))
    assert len(calls) == 2


def test_el_programa_arranca_sin_entrada_para_no_esperarla(tmp_path, monkeypatch):
    """Medido el 30/11 con Claude Code real: sin esto espera 3 s por si le llega algo por la entrada."""
    import sys

    from daimon_host.agent_runtime import _base

    seen: list[Any] = []
    real = asyncio.create_subprocess_exec

    async def spy(*args: Any, **kwargs: Any) -> Any:
        seen.append(kwargs.get("stdin"))
        return await real(*args, **kwargs)

    monkeypatch.setattr(_base.asyncio, "create_subprocess_exec", spy)
    command = [sys.executable, "-c", "print('ok')"]
    lines: list[str] = []
    code, _ = asyncio.run(_base._default_cli_line_runner(command, tmp_path, {}, 20, lines.append))
    assert (code, "".join(lines).strip()) == (0, "ok")
    code, out, _ = asyncio.run(_base._default_cli_runner(command, tmp_path, {}, 20))
    assert (code, out.strip()) == (0, "ok")
    assert seen == [asyncio.subprocess.DEVNULL, asyncio.subprocess.DEVNULL]


def test_en_windows_un_programa_puesto_con_npm_arranca(tmp_path, monkeypatch):
    """Ahí `codex` es un `.cmd`: por su nombre no aparecía, y Daimon decía que no estaba instalado."""
    import sys

    from daimon_host.agent_runtime import _base

    monkeypatch.setattr(_base, "runnable", lambda args, env: [sys.executable, "-c", f"print({args[0]!r})"])
    code, out, _ = asyncio.run(_base._default_cli_runner(["codex", "exec"], tmp_path, {}, 20))
    assert (code, out.strip()) == (0, "codex")
    lines: list[str] = []
    code, _ = asyncio.run(_base._default_cli_line_runner(["codex", "exec"], tmp_path, {}, 20, lines.append))
    assert (code, "".join(lines).strip()) == (0, "codex")

    def too_long(_args, _env):
        raise ValueError("el pedido a codex es demasiado largo para Windows")

    monkeypatch.setattr(_base, "runnable", too_long)
    with pytest.raises(RuntimeError, match="demasiado largo"):
        asyncio.run(_base._default_cli_runner(["codex", "exec"], tmp_path, {}, 20))
    with pytest.raises(RuntimeError, match="demasiado largo"):
        asyncio.run(_base._default_cli_line_runner(["codex", "exec"], tmp_path, {}, 20, lines.append))


def test_sin_sesion_el_programa_lo_dice_en_el_resultado_y_eso_es_el_error(monkeypatch):
    executor = _executor(monkeypatch, [_result("Invalid API key · Please run /login", is_error=True)], code=1)
    with pytest.raises(RuntimeError, match="Please run /login"):
        asyncio.run(executor.execute(_context("tarea-2")))
    # También con código 0: `is_error` manda.
    executor = _executor(monkeypatch, [_result("Credit balance is too low", is_error=True)])
    with pytest.raises(RuntimeError, match="Credit balance is too low"):
        asyncio.run(executor.execute(_context("tarea-3")))


def test_lo_que_dice_el_programa_al_fallar_se_guarda_sin_secretos(monkeypatch):
    """El error queda con la tarea y se muestra en el hilo: si el programa repite una clave, no va."""
    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-clave-que-no-tiene-que-verse-1234567890")
    leaked = _result("No pude autenticar con sk-clave-que-no-tiene-que-verse-1234567890", is_error=True)
    executor = _executor(monkeypatch, [leaked], code=1)
    with pytest.raises(RuntimeError) as error:
        asyncio.run(executor.execute(_context("tarea-s")))
    assert "No pude autenticar" in str(error.value)
    assert "sk-clave-que-no-tiene-que-verse" not in str(error.value)


def test_si_falla_al_retomar_una_conversacion_guardada_se_sigue_sin_ella(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    executor, calls = _attempts(monkeypatch, [(0, [_result()]), (1, []), (0, [_result("seguí sin el hilo")])])
    asyncio.run(executor.execute(_session_context("tarea-t")))
    conversation = _flag(calls[0], "--session-id")
    (tmp_path / "projects" / "-carpeta").mkdir(parents=True)
    (tmp_path / "projects" / "-carpeta" / f"{conversation}.jsonl").write_text("{}", encoding="utf-8")

    # El programa sale con error y sin decir nada (la conversación guardada no le sirve).
    result = asyncio.run(executor.execute(_session_context("tarea-u")))

    assert _flag(calls[1], "--resume") == conversation
    assert "--no-session-persistence" in calls[2] and "--resume" not in calls[2]
    assert result.output == "seguí sin el hilo" and result.metadata["continued"] is False


def test_si_se_corta_sin_resultado_no_se_inventa_una_respuesta(monkeypatch):
    executor = _executor(monkeypatch, [_use("t1", "Read", file_path="precios.py"), _done("t1")])
    with pytest.raises(RuntimeError, match="no result") as error:
        asyncio.run(executor.execute(_context("tarea-4")))
    # Lo que alcanzó a hacer viaja con el error.
    assert [s["text"] for s in error.value.daimon_steps] == ["Leí precios.py"]  # type: ignore[attr-defined]
    executor = _executor(monkeypatch, [], code=3)
    with pytest.raises(RuntimeError, match="exited with code 3"):
        asyncio.run(executor.execute(_context("tarea-5")))


def test_el_lanzador_por_renglones_entrega_cada_uno_cuando_llega_y_mata_al_vencer(tmp_path):
    script = "import sys,time\nfor i in range(3):\n    print('renglon', i, flush=True)\nsys.stderr.write('aviso')\nsys.exit(4)\n"
    got: list[str] = []
    code, stderr = asyncio.run(_default_cli_line_runner([sys.executable, "-c", script], tmp_path, {}, 20, got.append))
    assert code == 4 and stderr == "aviso"
    assert [line.strip() for line in got] == ["renglon 0", "renglon 1", "renglon 2"]

    lento = "import os,time\nprint(os.getpid(), flush=True)\ntime.sleep(30)\n"
    got.clear()
    with pytest.raises(TimeoutError):
        asyncio.run(_default_cli_line_runner([sys.executable, "-c", lento], tmp_path, {}, 1, got.append))
    # Al vencer el tiempo el proceso no queda vivo de fondo.
    with pytest.raises(ProcessLookupError):
        os.kill(int(got[0]), 0)


@pytest.mark.parametrize("runner", ["_default_cli_runner", "_default_cli_line_runner"])
def test_cortar_a_un_cli_no_frena_lo_demas(monkeypatch, tmp_path, runner):
    """En Windows cortar es correr otro programa: en el hilo de todos, nada más contestaba mientras tanto."""
    from daimon_host.agent_runtime import _base

    kill, en_el_principal = _base.kill_tree, []

    def espia(pid):
        en_el_principal.append(threading.current_thread() is threading.main_thread())
        kill(pid)

    monkeypatch.setattr(_base, "kill_tree", espia)
    renglones = [lambda _line: None] if "line" in runner else []
    with pytest.raises(TimeoutError):
        asyncio.run(
            getattr(_base, runner)([sys.executable, "-c", "import time; time.sleep(30)"], tmp_path, {}, 0.3, *renglones)
        )
    assert en_el_principal == [False]


def test_contestar_leyendo_una_carpeta_personal_devuelve_la_respuesta(monkeypatch, tmp_path):
    """12/12: «hola» en un hilo de Descargas con Claude daba «'/home/ana/Descargas' is not in the
    subpath of daimon-main». Claude contestaba bien; lo que fallaba era anotar la carpeta al final,
    y con eso se perdía la respuesta."""
    descargas = tmp_path / "home" / "Descargas"
    descargas.mkdir(parents=True)
    monkeypatch.setenv("DAIMON_EXTERNAL_ROOTS", str(tmp_path / "home"))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "claude"))
    executor, calls = _attempts(monkeypatch, [(0, [_result("hola, ¿qué buscás en Descargas?")])])

    answer = _session_context("tarea-d")
    answer["task"] = {**answer["task"], "agent_id": "claude-code-answer", "client_id": "answer"}
    answer["run"] = {**answer["run"], "workspace": str(descargas), "policy": {"read_in_place": True}}
    result = asyncio.run(executor.execute(answer))

    assert result.output == "hola, ¿qué buscás en Descargas?"
    assert result.metadata["workspace"] == str(descargas.resolve())
    assert len(calls) == 1
