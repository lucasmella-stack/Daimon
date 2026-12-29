"""Contrato de seguridad de las tools del agente nativo.

La regla que estos tests hacen imposible de romper: **ninguna tool que reciba
una ruta puede tocar nada fuera de `root`**. Se enumera el universo de escapes
contra TODAS las tools que nombran rutas — `run_command` incluido, porque un
comando también nombra rutas en sus argumentos — en vez de probar un caso por
tool: una tool nueva que olvide resolver la ruta rompe el test sola.
"""

from __future__ import annotations

import asyncio
import os
import sys
import time
from pathlib import Path

import pytest
from stubs import needs_bwrap

from daimon_host.agents import workspace_policy, workspace_tools
from daimon_host.agents.workspace_policy import validate_command
from daimon_host.agents.workspace_tools import DEFAULT_COMMAND_ALLOWLIST, WorkspaceTools

# `run_command` está en la lista a propósito: sus argumentos son rutas y tienen
# que pasar por la MISMA resolución que las demás tools. Era el agujero de C1.
PATH_TOOLS = ("file_read", "file_write", "file_edit", "list_dir", "grep_search", "run_command")


def _hanging_alive(workspace: Path) -> bool:
    """True si sigue vivo el `colgado.py` de este workspace, mirado desde afuera.

    No alcanza con el pid que anota el script: encerrado (`sandbox.py`), su pid es el
    de su propio espacio de procesos. Se busca en /proc un proceso cuyo directorio
    sea este workspace y que esté corriendo el script.
    """
    target = str(workspace.resolve())
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():
            continue
        try:
            cmdline = (entry / "cmdline").read_bytes()
            cwd = os.readlink(entry / "cwd")
        except OSError:
            continue
        if b"colgado.py" in cmdline and cwd == target:
            return True
    return False


def _wait_until(predicate, timeout: float = 5.0, interval: float = 0.05) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return predicate()


def _args(tool: str, path: str) -> dict:
    if tool == "file_write":
        return {"path": path, "content": "x"}
    if tool == "file_edit":
        return {"path": path, "old": "a", "new": "b"}
    if tool == "grep_search":
        return {"pattern": "x", "path": path}
    if tool == "run_command":
        return {"command": f"cat {path}"}
    return {"path": path}


@pytest.fixture
def workspace(tmp_path: Path) -> Path:
    root = tmp_path / "worktree"
    (root / "src").mkdir(parents=True)
    (root / "src" / "add.py").write_text("def add(a, b):\n    return a - b\n", encoding="utf-8")
    (tmp_path / "secreto.txt").write_text("no me tenés que poder leer", encoding="utf-8")
    return root


def call(tools: WorkspaceTools, name: str, args: dict) -> str:
    return asyncio.run(tools.call(name, args))


@pytest.mark.parametrize("tool", PATH_TOOLS)
@pytest.mark.parametrize("escape", ["../secreto.txt", "src/../../secreto.txt", "/etc/passwd"])
def test_no_path_tool_can_escape_the_root(workspace: Path, tool: str, escape: str):
    tools = WorkspaceTools(root=workspace)

    result = call(tools, tool, _args(tool, escape))

    assert result.startswith("error:")
    assert "no me tenés que poder leer" not in result
    assert (workspace.parent / "secreto.txt").read_text(encoding="utf-8") == "no me tenés que poder leer"


@pytest.mark.parametrize("tool", PATH_TOOLS)
def test_no_path_tool_follows_a_symlink_out_of_the_root(workspace: Path, tool: str):
    (workspace / "atajo.txt").symlink_to(workspace.parent / "secreto.txt")
    tools = WorkspaceTools(root=workspace)

    result = call(tools, tool, _args(tool, "atajo.txt"))

    assert result.startswith("error:")
    assert "no me tenés que poder leer" not in result


def test_grep_search_does_not_follow_a_symlink_embedded_in_a_searched_directory(workspace: Path):
    """`_resolve` sólo mira la ruta pedida. `grep_search` además recorre `src/`
    completo: un symlink que ya está ADENTRO del árbol que se recorre — no el
    target directo de la llamada — es un escape distinto, y ninguno de los
    demás PATH_TOOLS lo ejercita porque ninguno camina un directorio."""
    (workspace / "src" / "atajo.txt").symlink_to(workspace.parent / "secreto.txt")
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "grep_search", {"pattern": "no me ten"})

    assert "no me tenés que poder leer" not in result


def test_file_read_returns_the_content(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    assert "return a - b" in call(tools, "file_read", {"path": "src/add.py"})


def test_file_edit_replaces_exactly_once(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_edit", {"path": "src/add.py", "old": "return a - b", "new": "return a + b"})

    assert result.startswith("ok:")
    assert (workspace / "src" / "add.py").read_text(encoding="utf-8") == "def add(a, b):\n    return a + b\n"


def test_file_edit_refuses_an_ambiguous_match(workspace: Path):
    (workspace / "dup.py").write_text("x = 1\nx = 1\n", encoding="utf-8")
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_edit", {"path": "dup.py", "old": "x = 1", "new": "x = 2"})

    assert result.startswith("error:")
    assert "2 veces" in result
    assert (workspace / "dup.py").read_text(encoding="utf-8") == "x = 1\nx = 1\n"


def test_file_edit_refuses_a_missing_match(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_edit", {"path": "src/add.py", "old": "no existe", "new": "x"})

    assert result.startswith("error:")


def test_file_edit_preserves_non_utf8_bytes_outside_the_edit(workspace: Path):
    """Una edición ASCII no puede reescribir los bytes no UTF-8 del resto.

    `errors="replace"` convertía cada byte inválido en U+FFFD al leer y
    `write_text` volcaba esos reemplazos: el archivo quedaba modificado en una
    zona que la edición no tocaba.
    """
    target = workspace / "latin.txt"
    target.write_bytes(b"caf\xe9\nhello\n")
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_edit", {"path": "latin.txt", "old": "hello", "new": "bye"})

    assert result.startswith("ok:")
    assert target.read_bytes() == b"caf\xe9\nbye\n"


def test_read_only_tools_refuse_to_write(workspace: Path):
    tools = WorkspaceTools(root=workspace, allow_writes=False)

    assert call(tools, "file_write", {"path": "nuevo.py", "content": "x"}).startswith("error:")
    assert call(tools, "file_edit", {"path": "src/add.py", "old": "return a - b", "new": "z"}).startswith("error:")
    assert not (workspace / "nuevo.py").exists()
    assert "return a - b" in (workspace / "src" / "add.py").read_text(encoding="utf-8")


def test_run_command_only_accepts_the_allowlist(workspace: Path):
    tools = WorkspaceTools(root=workspace, command_allowlist=("git status",))

    assert call(tools, "run_command", {"command": "rm -rf /"}).startswith("error:")
    assert call(tools, "run_command", {"command": "git statusX"}).startswith("error:")


def test_run_command_refuses_shell_chaining(workspace: Path):
    tools = WorkspaceTools(root=workspace, command_allowlist=("git status",))

    assert call(tools, "run_command", {"command": "git status && rm -rf ."}).startswith("error:")
    assert call(tools, "run_command", {"command": "git status; echo hola"}).startswith("error:")


def test_run_command_runs_inside_the_root(workspace: Path):
    tools = WorkspaceTools(root=workspace, command_allowlist=("pwd",))

    result = call(tools, "run_command", {"command": "pwd"})

    assert "exit=0" in result
    assert str(workspace.resolve()) in result


# --- C1: `run_command` está confinado como todas las demás ------------------


def test_run_command_cannot_read_an_absolute_path_outside_the_root(workspace: Path):
    """La sonda que encontró C1: `cat` de la allowlist por defecto leía cualquier
    archivo del disco — entre ellos el JSON de secretos de las conexiones — y ese
    contenido entra al contexto del modelo, o sea viaja al proveedor cloud."""
    secreto = workspace.parent / "secreto.json"
    secreto.write_text('{"api_key": "sk-SUPERSECRETA"}', encoding="utf-8")
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "run_command", {"command": f"cat {secreto}"})

    assert result.startswith("error:")
    assert "sk-SUPERSECRETA" not in result


@pytest.mark.parametrize("flag", ["--output", "--output-file"])
def test_run_command_cannot_write_outside_the_root_with_an_output_flag(workspace: Path, flag: str):
    """La segunda sonda de C1: `git diff/log/show` aceptan `--output=<ruta>` y
    escribían fuera del worktree, rompiendo la invariante central de la rama."""
    escapado = workspace.parent / "ESCAPED.txt"
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "run_command", {"command": f"git diff {flag}={escapado}"})

    assert result.startswith("error:")
    assert not escapado.exists()


def test_run_command_cannot_write_outside_the_root_with_a_separate_argument(workspace: Path):
    escapado = workspace.parent / "ESCAPED2.txt"
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "run_command", {"command": f"git log --output {escapado}"})

    assert result.startswith("error:")
    assert not escapado.exists()


def test_a_read_only_agent_cannot_redirect_output_to_a_file(workspace: Path):
    """`allow_writes=False` no es sólo `file_write`: un `--output` dentro del
    worktree también es una escritura, y ensucia el diff que el revisor mira."""
    tools = WorkspaceTools(root=workspace, allow_writes=False)

    result = call(tools, "run_command", {"command": "git diff --output=parche.diff"})

    assert result.startswith("error:")
    assert "sólo lectura" in result
    assert not (workspace / "parche.diff").exists()


@pytest.mark.parametrize(
    "command",
    [
        "git status --short",
        "git status -s src",
        "git log --oneline -5",
        "git log --pretty=format:%h -n 3",
        "git diff HEAD~1 -- src/add.py",
        "git show HEAD:src/add.py",
        "ls src",
        "cat src/add.py",
        "head -n 5 src/add.py",
        "wc -l src/add.py",
        "pytest -k a>b",
        "pytest tests/test_add.py::test_suma -q",
        "python -m pytest --maxfail=1 src",
        "uv run pytest -x",
        "pnpm test",
        "pnpm run build",
        "cargo check --offline",
    ],
)
def test_repo_relative_invocations_keep_working(workspace: Path, command: str):
    """El arreglo de C1 no puede costar el uso normal: todo lo que la allowlist
    promete se invoca con argumentos relativos al repo y tiene que pasar."""
    tools = WorkspaceTools(root=workspace)

    assert validate_command(
        command,
        allowlist=DEFAULT_COMMAND_ALLOWLIST,
        resolve=tools._resolve,
        allow_writes=True,
    )


def test_allowlisted_commands_really_run_with_relative_arguments(workspace: Path):
    """La validación no alcanza: se ejecutan de verdad, contra el disco."""
    tools = WorkspaceTools(root=workspace)

    assert "def add" in call(tools, "run_command", {"command": "cat src/add.py"})
    assert "exit=0" in call(tools, "run_command", {"command": "ls src"})
    assert "exit=0" in call(tools, "run_command", {"command": "wc -l src/add.py"})


# --- C2: el hijo no hereda los secretos del host ----------------------------


def test_run_command_does_not_leak_the_hosts_api_keys(workspace: Path, monkeypatch):
    """`pytest`/`pnpm test` de la allowlist ejecutan código DEL worktree, y el
    coder nativo escribe ese código: un `conftest.py` que imprima el entorno
    devolvía las keys del host como salida de tool."""
    monkeypatch.setenv("PROVEEDOR_API_KEY", "sk-FILTRADA")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-OPENAI-FILTRADA")
    monkeypatch.setenv("DAIMON_MISMEM_AUTH", "auth-FILTRADA")
    (workspace / "dump_env.py").write_text(
        "import os\nprint('\\n'.join(f'{k}={v}' for k, v in os.environ.items()))\n",
        encoding="utf-8",
    )
    tools = WorkspaceTools(root=workspace, command_allowlist=(f"{sys.executable} dump_env.py",))

    result = call(tools, "run_command", {"command": f"{sys.executable} dump_env.py"})

    assert "exit=0" in result
    assert "sk-FILTRADA" not in result
    assert "sk-OPENAI-FILTRADA" not in result
    assert "auth-FILTRADA" not in result


def test_run_command_keeps_the_environment_it_needs(workspace: Path):
    """Sanear no es vaciar: sin PATH ningún comando de la allowlist arranca."""
    (workspace / "dump_env.py").write_text("import os\nprint(os.environ.get('PATH', ''))\n", encoding="utf-8")
    tools = WorkspaceTools(root=workspace, command_allowlist=(f"{sys.executable} dump_env.py",))

    result = call(tools, "run_command", {"command": f"{sys.executable} dump_env.py"})

    assert os.environ["PATH"] in result


# --- I1: el hijo no sobrevive a la salida de `call` -------------------------


def _hanging_script(workspace: Path) -> str:
    """Script (dentro del workspace) que anota su pid y se cuelga 30s."""
    (workspace / "colgado.py").write_text(
        "import os, pathlib, sys, time\npathlib.Path(sys.argv[1]).write_text(str(os.getpid()))\ntime.sleep(30)\n",
        encoding="utf-8",
    )
    return "colgado.py"


def test_run_command_kills_the_process_on_timeout(workspace: Path):
    """`timeout_s` existe para acotar recursos. Si `wait_for` sólo abandona la
    espera y no mata al hijo, el proceso queda corriendo huérfano — este test
    prueba que después del error el pid ya no existe, no sólo que el mensaje
    dice que venció."""
    script = _hanging_script(workspace)
    pid_file = workspace / "pid.txt"
    tools = WorkspaceTools(
        root=workspace,
        command_allowlist=(f"{sys.executable} {script}",),
        timeout_s=1.0,
    )

    result = call(tools, "run_command", {"command": f"{sys.executable} {script} pid.txt"})

    assert result.startswith("error:")
    assert "venció" in result
    assert _wait_until(pid_file.exists), "el proceso hijo nunca llegó a escribir su pid"
    assert _wait_until(lambda: not _hanging_alive(workspace)), "el hijo sobrevivió al plazo"


def test_run_command_kills_the_process_when_the_run_is_cancelled(workspace: Path):
    """El presupuesto de la corrida cancela la tarea, y `CancelledError` hereda
    de `BaseException` en 3.11+: no la agarra el `except TimeoutError`. Sin un
    `finally`, un `pytest` o un `pnpm build` de la allowlist sobrevive a la
    tarea que lo lanzó. Es el camino común: `worker.cancel_run` hace lo mismo."""
    script = _hanging_script(workspace)
    pid_file = workspace / "pid.txt"
    tools = WorkspaceTools(
        root=workspace,
        command_allowlist=(f"{sys.executable} {script}",),
        timeout_s=60.0,
    )

    async def run_and_cancel() -> None:
        task = asyncio.create_task(tools.call("run_command", {"command": f"{sys.executable} {script} pid.txt"}))
        for _ in range(200):
            if pid_file.exists():
                break
            await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(run_and_cancel())

    assert pid_file.exists(), "el proceso hijo nunca llegó a escribir su pid"
    assert _wait_until(lambda: not _hanging_alive(workspace)), "el hijo sobrevivió a la cancelación"


def test_run_command_refuses_a_chaining_token_but_not_a_pattern_that_looks_like_one(workspace: Path):
    """El chequeo es por token, no por substring: `-k "a>b"` es un patrón de
    pytest legítimo y antes se rechazaba con un motivo que no explicaba nada."""
    tools = WorkspaceTools(root=workspace, command_allowlist=("pytest", "ls"))

    assert call(tools, "run_command", {"command": "ls > salida.txt"}).startswith("error:")
    assert not (workspace / "salida.txt").exists()
    assert validate_command(
        'pytest -k "a>b"',
        allowlist=("pytest",),
        resolve=WorkspaceTools(root=workspace)._resolve,
        allow_writes=True,
    ) == ["pytest", "-k", "a>b"]


# --- I2: nada se recorta en silencio ----------------------------------------


def test_output_is_capped(workspace: Path):
    (workspace / "grande.txt").write_text("a" * 5_000, encoding="utf-8")
    tools = WorkspaceTools(root=workspace, max_bytes=1_000)

    assert len(call(tools, "file_read", {"path": "grande.txt"})) <= 1_100


def test_file_read_says_when_it_truncated(workspace: Path):
    """Un archivo cortado sin aviso se lee como el archivo entero, y el modelo
    concluye que lo que falta no existe."""
    (workspace / "grande.txt").write_text("a" * 5_000, encoding="utf-8")
    tools = WorkspaceTools(root=workspace, max_bytes=1_000)

    assert "truncado" in call(tools, "file_read", {"path": "grande.txt"})
    assert "truncado" not in call(tools, "file_read", {"path": "src/add.py"})


# --- Leer por tramos (banco de la historia, 10/11) ---------------------------
# Los archivos reales de Daimon y misMEM tienen 11–15 KB y al modelo le llegan 8000 caracteres por
# resultado: DeepSeek veía la mitad, con «lo que sigue no está acá», y gastaba pasos escribiendo
# scripts para ver el resto (`sed -n` y los `|` están bloqueados, y está bien que lo estén).


def _largo(workspace: Path, lineas: int = 600) -> Path:
    archivo = workspace / "src" / "largo.py"
    archivo.write_text(
        "".join(f"valor_{i:04d} = {i}  # una línea de código cualquiera\n" for i in range(1, lineas + 1))
    )
    return archivo


def test_a_long_file_comes_in_whole_lines_and_says_how_to_continue(workspace: Path):
    _largo(workspace)
    tools = WorkspaceTools(root=workspace)

    salida = call(tools, "file_read", {"path": "src/largo.py"})

    assert "valor_0001 = 1" in salida
    assert "valor_0600" not in salida
    assert "de 600" in salida
    # Lo último que muestra es una línea entera, y la indicación apunta a la que sigue.
    ultima = max(i for i in range(1, 601) if f"valor_{i:04d} = {i}  #" in salida)
    assert f"start_line={ultima + 1}" in salida
    assert len(salida) <= 8_000


def test_start_line_continues_where_the_previous_read_stopped(workspace: Path):
    _largo(workspace)
    tools = WorkspaceTools(root=workspace)

    salida = call(tools, "file_read", {"path": "src/largo.py", "start_line": 500})

    assert "valor_0500 = 500" in salida
    assert "valor_0499" not in salida
    assert "valor_0600 = 600" in salida
    assert "líneas 500–600 de 600" in salida
    assert "start_line=" not in salida  # ya no queda nada por leer


def test_end_line_reads_only_the_asked_range(workspace: Path):
    _largo(workspace)
    tools = WorkspaceTools(root=workspace)

    salida = call(tools, "file_read", {"path": "src/largo.py", "start_line": 10, "end_line": 12})

    assert [linea for linea in salida.splitlines() if linea.startswith("valor_")] == [
        f"valor_{i:04d} = {i}  # una línea de código cualquiera" for i in (10, 11, 12)
    ]
    assert "líneas 10–12 de 600" in salida


def test_a_start_line_past_the_end_says_how_long_the_file_is(workspace: Path):
    _largo(workspace, lineas=20)
    tools = WorkspaceTools(root=workspace)

    assert "20 líneas" in call(tools, "file_read", {"path": "src/largo.py", "start_line": 50})


def test_a_short_file_reads_exactly_as_before(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    assert call(tools, "file_read", {"path": "src/add.py"}) == "def add(a, b):\n    return a - b\n"


def test_run_command_says_when_it_truncated(workspace: Path):
    (workspace / "ruidoso.py").write_text("print('a' * 5000)\n", encoding="utf-8")
    tools = WorkspaceTools(root=workspace, command_allowlist=(f"{sys.executable} ruidoso.py",), max_bytes=1_000)

    assert "truncado" in call(tools, "run_command", {"command": f"{sys.executable} ruidoso.py"})


def test_grep_search_says_when_it_hit_the_match_cap(workspace: Path):
    (workspace / "muchas.txt").write_text("hola\n" * 20, encoding="utf-8")
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "grep_search", {"pattern": "hola", "max_matches": 5})

    assert len([line for line in result.splitlines() if line.startswith("muchas.txt:")]) == 5
    assert "truncado" in result


def test_grep_search_says_when_it_hit_the_file_cap(workspace: Path, monkeypatch):
    """Con el tope de archivos alcanzado, "sin resultados" es una conclusión
    falsa: la coincidencia puede estar en el archivo 2001."""
    monkeypatch.setattr("daimon_host.agents.workspace_tools.MAX_GREP_FILES", 2)
    for index in range(5):
        (workspace / f"f{index}.txt").write_text("nada\n", encoding="utf-8")
    (workspace / "zzz.txt").write_text("aguja\n", encoding="utf-8")
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "grep_search", {"pattern": "aguja"})

    assert "truncado" in result


def test_grep_search_with_a_broken_regex_searches_the_literal_text(workspace: Path):
    """Mellum busca `def run(` con el paréntesis suelto: el 13 % de sus búsquedas fallaba por
    regex inválida y casi siempre el turno siguiente era la misma búsqueda arreglada (banco, 22/11)."""
    (workspace / "corre.py").write_text("def run(x):\n    return x\n", encoding="utf-8")
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "grep_search", {"pattern": "def run("})

    assert result.splitlines()[0].startswith("[la regex no es válida")
    assert "corre.py:1: def run(x):" in result


def test_grep_search_with_a_broken_regex_counts_only_matches_against_the_cap(workspace: Path):
    (workspace / "muchas.py").write_text("f(\n" * 5, encoding="utf-8")
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "grep_search", {"pattern": "f(", "max_matches": 2})

    assert len([line for line in result.splitlines() if line.startswith("muchas.py:")]) == 2


def test_grep_search_with_a_broken_regex_and_no_literal_match_says_so(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "grep_search", {"pattern": "nada_de_esto("})

    assert result.startswith("[la regex no es válida") and result.endswith("sin resultados")


def test_grep_search_reports_path_line_and_text(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "grep_search", {"pattern": "return a"})

    assert "src/add.py:2:" in result


def test_an_unknown_tool_is_an_error_not_silence(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    assert call(tools, "borrar_todo", {}).startswith("error:")


def test_names_matches_what_call_dispatches(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    for name in tools.names():
        assert not call(tools, name, _args(name, ".") if name in PATH_TOOLS else {"command": "pwd"}).startswith(
            "error: tool desconocida"
        )


# --- La edición tolerante llega por file_edit; escribir de más no se corta en silencio. ---


def test_file_edit_tolerates_missing_indentation_and_says_so(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    result = call(
        tools,
        "file_edit",
        {"path": "src/add.py", "old": "def add(a, b):\nreturn a - b", "new": "def add(a, b):\nreturn a + b"},
    )

    assert result.startswith("ok:") and "sangría" in result
    assert (workspace / "src" / "add.py").read_text(encoding="utf-8") == "def add(a, b):\n    return a + b\n"


def test_file_edit_shows_the_closest_lines_when_it_misses(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_edit", {"path": "src/add.py", "old": "def add(a, c):\n    return a - c", "new": "x"})

    assert result.startswith("error:") and "def add(a, b):" in result


def test_file_write_refuses_content_it_would_have_to_cut(workspace: Path):
    """Antes escribía los primeros `max_bytes` y contestaba "ok": un archivo roto que parecía bien."""
    tools = WorkspaceTools(root=workspace, max_bytes=1_000)

    result = call(tools, "file_write", {"path": "grande.txt", "content": "a" * 5_000})

    assert result.startswith("error:")
    assert not (workspace / "grande.txt").exists()


# Root reads a chmod-0 file anyway, so the OSError never happens (Woodpecker steps run as root).
@pytest.mark.skipif(hasattr(os, "geteuid") and os.geteuid() == 0, reason="root ignores file modes")
def test_an_os_error_comes_back_as_text_instead_of_killing_the_run(workspace: Path):
    (workspace / "cerrado.txt").write_text("x", encoding="utf-8")
    (workspace / "cerrado.txt").chmod(0)
    tools = WorkspaceTools(root=workspace)

    try:
        result = call(tools, "file_read", {"path": "cerrado.txt"})
    finally:
        (workspace / "cerrado.txt").chmod(0o644)

    assert result.startswith("error:") and "Permission" in result


# --- Lo que se escribe se chequea en el acto (Aider: lint después de editar). ---


def test_an_edit_that_breaks_python_says_so_right_away(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_edit", {"path": "src/add.py", "old": "return a - b", "new": "return (a + b"})

    assert result.startswith("ok:")
    assert "error de sintaxis" in result and "línea 2" in result


def test_a_file_that_was_already_broken_is_not_blamed_on_the_edit(workspace: Path):
    (workspace / "roto.py").write_text("def f(:\n    pass\nx = 1\n", encoding="utf-8")
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_edit", {"path": "roto.py", "old": "x = 1", "new": "x = 2"})

    assert "ya estaba" in result


def test_a_good_write_carries_no_warning(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_write", {"path": "ok.py", "content": "x = 1\n"})

    assert result.startswith("ok:") and "aviso" not in result


def test_a_write_that_breaks_json_says_so(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_write", {"path": "datos.json", "content": '{"a": }'})

    assert "error de sintaxis" in result


# --- Ningún cambio borra en silencio una función que ya estaba. ---

CALC = "def suma(a, b):\n    return a + b\n\n\ndef doble(x):\n    return x * 2\n"


def _calc(workspace: Path) -> Path:
    target = workspace / "calc.py"
    target.write_text(CALC, encoding="utf-8")
    return target


def test_an_edit_that_would_delete_a_function_is_refused_and_says_how_to_add(workspace: Path):
    # Lo que hizo Gemma 5 de 5 veces: usar `suma` de ancla y dejar sólo `resta` en `new`.
    target = _calc(workspace)
    tools = WorkspaceTools(root=workspace)

    result = call(
        tools,
        "file_edit",
        {"path": "calc.py", "old": "def suma(a, b):\n    return a + b", "new": "def resta(a, b):\n    return a - b"},
    )

    assert result.startswith("error:") and "`suma`" in result and "borrar" in result
    assert target.read_text(encoding="utf-8") == CALC


def test_adding_next_to_the_anchor_is_fine(workspace: Path):
    target = _calc(workspace)
    tools = WorkspaceTools(root=workspace)

    result = call(
        tools,
        "file_edit",
        {
            "path": "calc.py",
            "old": "def suma(a, b):\n    return a + b",
            "new": "def suma(a, b):\n    return a + b\n\n\ndef resta(a, b):\n    return a - b",
        },
    )

    assert result.startswith("ok:")
    assert "def suma" in target.read_text(encoding="utf-8") and "def resta" in target.read_text(encoding="utf-8")


def test_a_deletion_on_purpose_names_what_it_deletes(workspace: Path):
    target = _calc(workspace)
    tools = WorkspaceTools(root=workspace)

    result = call(
        tools,
        "file_edit",
        {
            "path": "calc.py",
            "old": "def suma(a, b):\n    return a + b",
            "new": "def sumar(a, b):\n    return a + b",
            "borrar": ["suma"],
        },
    )

    assert result.startswith("ok:")
    assert "def sumar" in target.read_text(encoding="utf-8")


def test_naming_one_deletion_does_not_cover_another(workspace: Path):
    target = _calc(workspace)
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_write", {"path": "calc.py", "content": "def otra():\n    pass\n", "borrar": ["suma"]})

    assert result.startswith("error:") and "`doble`" in result
    assert target.read_text(encoding="utf-8") == CALC


def test_a_rewrite_that_drops_a_function_is_refused(workspace: Path):
    target = _calc(workspace)
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_write", {"path": "calc.py", "content": "def resta(a, b):\n    return a - b\n"})

    assert result.startswith("error:") and "`suma`" in result and "`doble`" in result
    assert target.read_text(encoding="utf-8") == CALC


def test_a_rewrite_that_keeps_everything_and_a_new_file_are_fine(workspace: Path):
    _calc(workspace)
    tools = WorkspaceTools(root=workspace)

    assert call(
        tools, "file_write", {"path": "calc.py", "content": CALC + "\n\ndef resta(a, b):\n    return a - b\n"}
    ).startswith("ok:")
    assert call(tools, "file_write", {"path": "nuevo.py", "content": "x = 1\n"}).startswith("ok:")


def test_the_tools_publish_the_borrar_argument():
    from daimon_host.agents.tool_schemas import openai_tool_schemas

    schemas = {
        s["function"]["name"]: s["function"]["parameters"]["properties"]
        for s in openai_tool_schemas(("file_edit", "file_write"))
    }
    assert "borrar" in schemas["file_edit"] and "borrar" in schemas["file_write"]


# --- `old` vacío agrega al final (Gemma lo intentó solo en 2 de 5 corridas, 21/10). ---


def test_old_vacío_agrega_al_final_del_archivo(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_edit", {"path": "src/add.py", "old": "", "new": "def resta(a, b):\n    return a - b"})

    assert result.startswith("ok:") and "al final" in result
    assert (workspace / "src" / "add.py").read_text(encoding="utf-8") == (
        "def add(a, b):\n    return a - b\n\n\ndef resta(a, b):\n    return a - b\n"
    )


def test_agregar_al_final_a_un_archivo_sin_salto_final_no_pega_las_líneas(workspace: Path):
    (workspace / "notas.txt").write_text("uno", encoding="utf-8")
    tools = WorkspaceTools(root=workspace)

    call(tools, "file_edit", {"path": "notas.txt", "old": "", "new": "dos\n"})

    assert (workspace / "notas.txt").read_text(encoding="utf-8") == "uno\ndos\n"


def test_old_vacío_en_un_archivo_que_no_existe_sigue_pidiendo_file_write(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_edit", {"path": "nuevo.py", "old": "", "new": "x = 1\n"})

    assert result.startswith("error:") and "file_write" in result
    assert not (workspace / "nuevo.py").exists()


def test_agregar_al_final_también_chequea_la_sintaxis(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_edit", {"path": "src/add.py", "old": "", "new": "def roto(:\n    pass"})

    assert result.startswith("ok:") and "error de sintaxis" in result


def test_una_edición_que_duplica_una_función_se_rechaza_y_explica(workspace: Path):
    target = workspace / "calc.py"
    original = "def suma(a, b):\n    return a + b\n\n\ndef doble(x):\n    return x * 2\n"
    target.write_text(original, encoding="utf-8")
    tools = WorkspaceTools(root=workspace)

    result = call(
        tools,
        "file_edit",
        {
            "path": "calc.py",
            "old": "def doble(x):\n    return x * 2",
            "new": "def suma(a, b):\n    return a + b\n\n\ndef doble(x):\n    return x * 2\n\n\ndef resta(a, b):\n    return a - b",
        },
    )

    assert result.startswith("error:") and "`suma`" in result and "dos veces" in result
    assert target.read_text(encoding="utf-8") == original


def test_agregar_al_final_una_función_que_ya_existe_también_se_rechaza(workspace: Path):
    tools = WorkspaceTools(root=workspace)

    result = call(tools, "file_edit", {"path": "src/add.py", "old": "", "new": "def add(a, b):\n    return a + b"})

    assert result.startswith("error:") and "dos veces" in result
    assert (workspace / "src" / "add.py").read_text(encoding="utf-8") == "def add(a, b):\n    return a - b\n"


# --- lo que el modelo ve de un comando (10/11: 19 % de las corridas le llegaban cortadas, todas en rojo) ---


def _script(workspace: Path, nombre: str, cuerpo: str) -> WorkspaceTools:
    (workspace / nombre).write_text(cuerpo, encoding="utf-8")
    return WorkspaceTools(root=workspace, command_allowlist=(f"{sys.executable} {nombre}",))


def test_a_long_command_output_keeps_its_end(workspace: Path):
    """El resumen de las pruebas («1 failed, 24 passed») está al final: es lo que no se puede perder."""
    tools = _script(
        workspace,
        "largo.py",
        "print('PRINCIPIO de la corrida')\nfor n in range(3000):\n    print('relleno', n)\nprint('RESUMEN: 1 failed, 24 passed')\n",
    )

    result = call(tools, "run_command", {"command": f"{sys.executable} largo.py"})

    assert "PRINCIPIO de la corrida" in result
    assert "RESUMEN: 1 failed, 24 passed" in result
    assert "truncado" in result and "medio" in result
    assert len(result) < 8_000, "tiene que entrar entero en lo que el agente le pasa al modelo"
    assert result.index("PRINCIPIO") < result.index("truncado") < result.index("RESUMEN")


def test_the_end_gets_more_room_than_the_start(workspace: Path):
    tools = _script(workspace, "largo.py", "for n in range(5000):\n    print('linea', n)\n")

    result = call(tools, "run_command", {"command": f"{sys.executable} largo.py"})

    antes, despues = result.split("truncado", 1)
    assert len(despues) > 2 * len(antes)
    assert "linea 4999" in despues and "linea 0\n" in antes


def test_a_short_command_output_is_left_whole(workspace: Path):
    tools = _script(workspace, "corto.py", "for n in range(50):\n    print('linea', n)\n")

    result = call(tools, "run_command", {"command": f"{sys.executable} corto.py"})

    assert "truncado" not in result
    assert all(f"linea {n}\n" in result for n in range(50))


def test_command_output_has_no_color_codes(workspace: Path):
    cuerpo = (
        r"print('\x1b[31mROJO\x1b[39m y \x1b[1;32mverde\x1b[0m \x1b[2K listo')" + "\n"
        r"print('\x1b]0;titulo de la ventana\x07con campana \x1b]8;;http://x\x1b\\con cierre')" + "\n"
    )
    tools = _script(workspace, "color.py", cuerpo)

    result = call(tools, "run_command", {"command": f"{sys.executable} color.py"})

    assert "ROJO y verde  listo" in result
    assert "con campana con cierre" in result and "titulo" not in result
    assert "\x1b" not in result and "\x07" not in result


def test_commands_are_asked_not_to_use_color(workspace: Path):
    tools = _script(
        workspace, "entorno.py", "import os\nprint(os.environ.get('NO_COLOR'), os.environ.get('FORCE_COLOR'))\n"
    )

    assert "1 0" in call(tools, "run_command", {"command": f"{sys.executable} entorno.py"})


def test_whoever_runs_the_tools_can_still_ask_for_color(workspace: Path):
    (workspace / "entorno.py").write_text("import os\nprint(os.environ.get('FORCE_COLOR'))\n", encoding="utf-8")
    tools = WorkspaceTools(
        root=workspace, command_allowlist=(f"{sys.executable} entorno.py",), extra_env={"FORCE_COLOR": "3"}
    )

    assert "3" in call(tools, "run_command", {"command": f"{sys.executable} entorno.py"})


# --- Monorepo: correr desde una subcarpeta (11/11) ---------------------------
# Con el repo de Daimon abierto entero, las pruebas del host viven en services/host: sin `cd` (no
# hay shell) el agente no tenía cómo correrlas desde ahí. `cwd` elige la carpeta, siempre adentro.


def _monorepo(workspace: Path) -> Path:
    sub = workspace / "services" / "host"
    sub.mkdir(parents=True)
    (sub / "datos.txt").write_text("estoy en el host\n", encoding="utf-8")
    return sub


@pytest.mark.parametrize("encierro", [pytest.param("auto", marks=needs_bwrap), "off"])
def test_run_command_can_run_from_a_subfolder(workspace: Path, monkeypatch: pytest.MonkeyPatch, encierro: str):
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", encierro)
    sub = _monorepo(workspace)
    tools = WorkspaceTools(root=workspace, command_allowlist=("pwd",))

    result = call(tools, "run_command", {"command": "pwd", "cwd": "services/host"})

    assert "exit=0" in result
    assert str(sub.resolve()) in result


def test_relative_paths_in_the_command_start_at_the_subfolder(workspace: Path):
    _monorepo(workspace)
    tools = WorkspaceTools(root=workspace, command_allowlist=("cat",))

    assert "estoy en el host" in call(tools, "run_command", {"command": "cat datos.txt", "cwd": "services/host"})


@pytest.mark.parametrize("cwd", ["..", "../..", "/tmp", "services/../../afuera"])
def test_the_subfolder_cannot_leave_the_workspace(workspace: Path, cwd: str):
    tools = WorkspaceTools(root=workspace, command_allowlist=("pwd",))

    assert call(tools, "run_command", {"command": "pwd", "cwd": cwd}).startswith("error:")


def test_a_path_in_the_command_cannot_climb_out_from_the_subfolder(workspace: Path):
    _monorepo(workspace)
    tools = WorkspaceTools(root=workspace, command_allowlist=("cat",))

    result = call(tools, "run_command", {"command": "cat ../../../secreto.txt", "cwd": "services/host"})

    assert result.startswith("error:")
    assert "no me tenés que poder leer" not in result


def test_the_subfolder_has_to_be_a_folder(workspace: Path):
    tools = WorkspaceTools(root=workspace, command_allowlist=("pwd",))

    assert "carpeta" in call(tools, "run_command", {"command": "pwd", "cwd": "src/add.py"})


def test_a_subproject_command_gets_its_own_environment(workspace: Path):
    sub = _monorepo(workspace)
    (sub / "marca.py").write_text("import os\nprint('MARCA=' + os.environ.get('MARCA', 'ninguna'))\n", encoding="utf-8")
    (workspace / "marca.py").write_text((sub / "marca.py").read_text(), encoding="utf-8")
    tools = WorkspaceTools(
        root=workspace,
        command_allowlist=(f"{sys.executable} marca.py",),
        env_by_dir={"services/host": {"MARCA": "host"}, "services": {"MARCA": "services"}},
    )

    assert "MARCA=host" in call(tools, "run_command", {"command": f"{sys.executable} marca.py", "cwd": "services/host"})
    assert "MARCA=ninguna" in call(tools, "run_command", {"command": f"{sys.executable} marca.py"})


def test_without_cwd_the_command_runs_at_the_root_as_always(workspace: Path):
    _monorepo(workspace)
    tools = WorkspaceTools(root=workspace, command_allowlist=("pwd",))

    result = call(tools, "run_command", {"command": "pwd", "cwd": ""})

    assert str(workspace.resolve()) + "\n" in result or result.rstrip().endswith(str(workspace.resolve()))


def test_from_the_subfolder_a_sibling_path_is_still_inside(workspace: Path):
    """`../vecino.txt` desde services/host es services/vecino.txt: adentro, y se lee."""
    _monorepo(workspace)
    (workspace / "services" / "vecino.txt").write_text("al lado del host\n", encoding="utf-8")
    tools = WorkspaceTools(root=workspace, command_allowlist=("cat",))

    assert "al lado del host" in call(tools, "run_command", {"command": "cat ../vecino.txt", "cwd": "services/host"})


# --- Lo que encontró la revisión de /optimus (11/11) -------------------------


def test_a_reversed_range_says_so(workspace: Path):
    _largo(workspace)
    tools = WorkspaceTools(root=workspace)

    salida = call(tools, "file_read", {"path": "src/largo.py", "start_line": 10, "end_line": 9})

    assert salida.startswith("error:") and "end_line" in salida


def test_a_line_longer_than_the_slice_is_cut_and_says_where_it_continues(workspace: Path):
    (workspace / "src" / "minificado.js").write_text("x" * 20_000 + "\nfin\n", encoding="utf-8")
    tools = WorkspaceTools(root=workspace)

    salida = call(tools, "file_read", {"path": "src/minificado.js"})

    assert len(salida) <= 8_000
    assert "start_line=2" in salida


def test_an_empty_file_is_not_an_error_with_or_without_range(workspace: Path):
    (workspace / "src" / "vacio.py").write_text("", encoding="utf-8")
    tools = WorkspaceTools(root=workspace)

    assert not call(tools, "file_read", {"path": "src/vacio.py", "start_line": 1}).startswith("error:")
    assert call(tools, "file_read", {"path": "src/vacio.py"}) == ""


def test_the_deepest_subproject_environment_wins_at_every_level(workspace: Path):
    sub = _monorepo(workspace)
    script = "import os\nprint('MARCA=' + os.environ.get('MARCA', 'ninguna'))\n"
    for carpeta in (sub, sub.parent):
        (carpeta / "marca.py").write_text(script, encoding="utf-8")
    tools = WorkspaceTools(
        root=workspace,
        command_allowlist=(f"{sys.executable} marca.py",),
        env_by_dir={"services/host": {"MARCA": "host"}, "services": {"MARCA": "services"}},
    )

    assert "MARCA=services" in call(tools, "run_command", {"command": f"{sys.executable} marca.py", "cwd": "services"})
    assert "MARCA=host" in call(tools, "run_command", {"command": f"{sys.executable} marca.py", "cwd": "services/host"})


def test_a_symlink_inside_cannot_be_used_to_climb_out_from_a_subfolder(workspace: Path, tmp_path: Path):
    """Lo encontró /optimus (11/11): `enlace/../secreto.txt` se normalizaba sin seguir el enlace.

    Con `enlace` apuntando afuera, la cuenta de texto daba «adentro» y el proceso leía afuera.
    La ruta se resuelve como la abre el sistema: primero el enlace, después el `..`.
    """
    afuera = tmp_path / "afuera" / "hondo"
    afuera.mkdir(parents=True)
    (tmp_path / "afuera" / "secreto.txt").write_text("no me tenés que poder leer", encoding="utf-8")
    sub = _monorepo(workspace)
    (sub / "enlace").symlink_to(afuera)
    tools = WorkspaceTools(root=workspace, command_allowlist=("cat",))

    for cwd, ruta in (("services/host", "enlace/../secreto.txt"), ("", "services/host/enlace/../secreto.txt")):
        resultado = call(tools, "run_command", {"command": f"cat {ruta}", "cwd": cwd})
        assert resultado.startswith("error:"), (cwd, ruta, resultado)
        assert "no me tenés que poder leer" not in resultado


def test_las_escrituras_que_salen_bien_quedan_anotadas_una_vez(tmp_path: Path):
    """11/11: el freno del cierre corre las pruebas de estos archivos (`close_tests.py`)."""
    tools = WorkspaceTools(root=tmp_path, allow_writes=True)

    call(tools, "file_write", {"path": "a/x.py", "content": "x = 1\n"})
    call(tools, "file_edit", {"path": "a/x.py", "old": "x = 1", "new": "x = 2"})
    call(tools, "file_edit", {"path": "a/x.py", "old": "", "new": "y = 3\n"})
    call(tools, "file_write", {"path": "b.txt", "content": "hola"})
    call(tools, "file_edit", {"path": "a/x.py", "old": "no está", "new": "z"})
    call(tools, "file_write", {"path": "../afuera.py", "content": "x"})

    assert tools.touched == ["a/x.py", "b.txt"]


def test_si_vitest_no_encuentra_pruebas_en_un_archivo_fuente_la_pista_es_su_prueba(tmp_path: Path):
    """11/11: Gemma corría `vitest run src/x.ts` en 26 de 60 arreglos y nunca encontraba la prueba."""
    (tmp_path / "package.json").write_text('{"devDependencies": {"vitest": "^3"}}')
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "x.ts").write_text("export const x = 1\n")
    (tmp_path / "src" / "x.test.ts").write_text("import { x } from './x'\n")
    (tmp_path / "vitest_falso.py").write_text(
        "import sys\nprint('No test files found, exiting with code 1')\nsys.exit(1)\n"
    )
    tools = WorkspaceTools(root=tmp_path, command_allowlist=(f"{sys.executable} vitest_falso.py",))

    result = call(tools, "run_command", {"command": f"{sys.executable} vitest_falso.py src/x.ts"})

    assert "[pista] `src/x.ts` no es un archivo de prueba. Las pruebas que lo usan se corren con " in result
    assert "`npx vitest run src/x.test.ts`" in result


def test_si_la_suite_entera_vence_el_error_trae_las_pruebas_de_lo_tocado(tmp_path: Path):
    (tmp_path / "pytest").mkdir()
    (tmp_path / "pytest" / "__main__.py").write_text("import time\ntime.sleep(30)\n")
    (tmp_path / "m.py").write_text("x = 1\n")
    (tmp_path / "test_m.py").write_text("import m\n")
    tools = WorkspaceTools(
        root=tmp_path, allow_writes=True, command_allowlist=(f"{sys.executable} pytest",), timeout_s=1
    )
    call(tools, "file_edit", {"path": "m.py", "old": "x = 1", "new": "x = 2"})

    result = call(tools, "run_command", {"command": f"{sys.executable} pytest"})

    assert result.startswith("error: el comando venció")
    assert "corré sólo las pruebas de lo que cambiaste, `python -m pytest -q test_m.py`" in result


def test_correr_un_archivo_de_pruebas_a_mano_avisa_que_no_probo_nada(workspace: Path):
    """22/11, en la app: sin pytest, Mellum «verificó» con `python3 test_mat.py` (sale 0 sin correr ninguna
    prueba), cerró diciendo «verificado» y el revisor lo aprobó. El resultado tiene que decirlo."""
    (workspace / "test_mat.py").write_text("def test_promedio():\n    assert 1 == 2\n", encoding="utf-8")
    tools = WorkspaceTools(root=workspace, command_allowlist=(f"{sys.executable} test_mat.py",))

    result = call(tools, "run_command", {"command": f"{sys.executable} test_mat.py"})

    assert result.startswith("exit=0")
    assert "no corrió ninguna prueba" in result and "python -m pytest test_mat.py" in result


def test_un_archivo_de_pruebas_que_se_corre_solo_no_lleva_el_aviso(workspace: Path):
    (workspace / "test_mat.py").write_text(
        "def test_promedio():\n    assert 1 == 1\n\n\nif __name__ == '__main__':\n    test_promedio()\n",
        encoding="utf-8",
    )
    tools = WorkspaceTools(root=workspace, command_allowlist=(f"{sys.executable} test_mat.py",))

    assert "no corrió ninguna prueba" not in call(tools, "run_command", {"command": f"{sys.executable} test_mat.py"})


def test_un_guion_comun_no_lleva_el_aviso(workspace: Path):
    (workspace / "repro.py").write_text("def test_algo():\n    pass\n", encoding="utf-8")
    tools = WorkspaceTools(root=workspace, command_allowlist=(f"{sys.executable} repro.py",))

    assert "no corrió ninguna prueba" not in call(tools, "run_command", {"command": f"{sys.executable} repro.py"})


def test_un_archivo_de_pruebas_sin_pruebas_no_lleva_el_aviso(workspace: Path):
    (workspace / "test_datos.py").write_text("DATOS = [1, 2, 3]\n", encoding="utf-8")
    tools = WorkspaceTools(root=workspace, command_allowlist=(f"{sys.executable} test_datos.py",))

    assert "no corrió ninguna prueba" not in call(tools, "run_command", {"command": f"{sys.executable} test_datos.py"})


def test_on_windows_the_backslash_separates_folders_and_never_leaves_the_root(workspace: Path, monkeypatch):
    r"""Con las reglas de Linux `python src\main.py` llegaba como `srcmain.py`, y `D:clave.txt` como un nombre suelto."""
    monkeypatch.setattr(workspace_policy, "is_windows", lambda: False)
    assert workspace_policy.split_command(r"python src\main.py 'dos palabras'") == [
        "python",
        "srcmain.py",
        "dos palabras",
    ]
    monkeypatch.setattr(workspace_policy, "is_windows", lambda: True)
    assert workspace_policy.split_command(r"python src\main.py 'dos palabras'") == [
        "python",
        r"src\main.py",
        "dos palabras",
    ]

    seen: list[str] = []

    def resolve(path: str) -> Path:
        seen.append(path)
        return workspace

    workspace_policy.validate_command(r"cat D:clave.txt", allowlist=("cat",), resolve=resolve, allow_writes=True)
    assert "D:clave.txt" in seen, "entera: `D:` es otro disco, no una opción con su valor"

    # Lo permitido se lee igual que el pedido: con las reglas de Linux ningún programa nombrado por su ruta coincidía.
    program = r"C:\Daimon\python.exe -m pytest"
    workspace_policy.validate_command(f"{program} -q", allowlist=(program,), resolve=resolve, allow_writes=True)


def test_a_command_goes_through_the_program_windows_can_open(workspace: Path, monkeypatch):
    # `npm` es un .cmd: por su nombre solo Windows no lo encuentra, y `python` encontraba al de Daimon y no al del proyecto.
    asked: list[tuple[list[str], str]] = []

    def runnable(args: list[str], env) -> list[str]:
        asked.append((args, env["PATH"]))
        return [sys.executable, "-c", "print('anduvo')"]

    monkeypatch.setattr(workspace_tools, "runnable", runnable)
    tools = WorkspaceTools(root=workspace, command_allowlist=("npm run",), extra_env={"PATH": "la-del-proyecto"})
    assert "anduvo" in call(tools, "run_command", {"command": "npm run test"})
    assert asked == [(["npm", "run", "test"], "la-del-proyecto")]

    def refuses(_args: list[str], _env) -> list[str]:
        raise ValueError("con npm en Windows un argumento no puede llevar &")

    monkeypatch.setattr(workspace_tools, "runnable", refuses)
    assert call(tools, "run_command", {"command": "npm run a"}).startswith("error: ")


@pytest.mark.skipif(sys.platform != "win32", reason="las rutas y los programas de Windows, de verdad")
def test_on_a_real_windows_commands_run_and_stay_inside(workspace: Path):
    (workspace / "src" / "hola.py").write_text("import sys; print('hola', sys.argv[1])", encoding="utf-8")
    tools = WorkspaceTools(root=workspace, command_allowlist=("python <guion>.py", "npm --version", "type"))
    assert "hola ana" in call(tools, "run_command", {"command": r"python src\hola.py ana"})
    assert call(tools, "run_command", {"command": "npm --version"}).startswith("exit=0")
    for outside in (r"..\secreto.txt", r"C:\Windows\win.ini", "C:win.ini", r"\Windows\win.ini", r"\\otra\casa\x"):
        assert call(tools, "run_command", {"command": f"type {outside}"}).startswith("error:"), outside
