"""El tope de memoria de lo que corre el agente.

El 10/11/2026 una prueba corrió un bucle sin fin del código que había escrito el modelo (un
analizador que no avanzaba y agregaba tokens para siempre) y se comió 16 GB en dos minutos: la
notebook se congeló. Un comando del agente que pasa de su tope se mata y se le explica al modelo.
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from daimon_host.agents import memory_guard
from daimon_host.agents.memory_guard import DEFAULT_LIMIT_MB, limit_mb_from_env, tree_rss_bytes, wait_until_over
from daimon_host.agents.workspace_tools import WorkspaceTools

measured = pytest.mark.skipif(sys.platform not in ("linux", "win32"), reason="ahí no se mide")
MB = 1024 * 1024

# Cada vuelta toca 10 MB de verdad (no páginas en cero) y deja un latido para saber si sigue viva.
# Seguro por construcción: a los 600 MB deja de pedir memoria y sólo late. Si el tope está roto,
# el test falla por los latidos y por el plazo, pero la máquina que corre los tests no sufre.
TECHO_DEL_SCRIPT_MB = 600
COME_MEMORIA = f"""
import sys, time
datos = []
while True:
    if len(datos) * 10 < {TECHO_DEL_SCRIPT_MB}:
        datos.append(b"x" * 10_000_000)
    with open("latidos.txt", "a") as f:
        f.write("x")
    time.sleep(0.02)
"""
COME_EL_HIJO = """
import subprocess, sys
subprocess.run([sys.executable, "come.py"])
"""
MODERADO = """
datos = [b"x" * 10_000_000 for _ in range(4)]
print("terminó con", len(datos) * 10, "MB")
"""


def _tools(workspace: Path, *scripts: tuple[str, str], **kwargs) -> WorkspaceTools:
    for nombre, cuerpo in scripts:
        (workspace / nombre).write_text(cuerpo, encoding="utf-8")
    permitidos = tuple(f"{sys.executable} {nombre}" for nombre, _ in scripts)
    return WorkspaceTools(root=workspace, command_allowlist=permitidos, **kwargs)


def _call(tools: WorkspaceTools, command: str) -> str:
    return asyncio.run(tools.call("run_command", {"command": command}))


def _sigue_latiendo(workspace: Path) -> bool:
    latidos = workspace / "latidos.txt"
    antes = latidos.stat().st_size if latidos.exists() else 0
    time.sleep(0.6)
    return (latidos.stat().st_size if latidos.exists() else 0) > antes


@pytest.fixture
def workspace(tmp_path: Path) -> Path:
    root = tmp_path / "worktree"
    root.mkdir()
    return root


@measured
def test_a_command_that_keeps_eating_memory_is_stopped_and_explained(workspace: Path):
    tools = _tools(workspace, ("come.py", COME_MEMORIA), memory_limit_mb=150, timeout_s=25)
    empezo = time.monotonic()

    result = _call(tools, f"{sys.executable} come.py")

    assert result.startswith("error:")
    assert "memoria" in result and "150 MB" in result
    assert time.monotonic() - empezo < 15, "se frena por la memoria, no por el plazo"
    assert not _sigue_latiendo(workspace), "el proceso sobrevivió al tope"


@measured
def test_the_memory_of_a_child_process_counts_too(workspace: Path):
    """Las pruebas corren en procesos hijos (pytest, vitest, sus workers): se mide el árbol entero."""
    tools = _tools(workspace, ("padre.py", COME_EL_HIJO), ("come.py", COME_MEMORIA), memory_limit_mb=150, timeout_s=25)

    result = _call(tools, f"{sys.executable} padre.py")

    assert result.startswith("error:") and "memoria" in result
    assert not _sigue_latiendo(workspace), "el nieto sobrevivió al tope"


@measured
def test_a_command_under_the_limit_runs_as_always(workspace: Path):
    tools = _tools(workspace, ("moderado.py", MODERADO), memory_limit_mb=400)

    result = _call(tools, f"{sys.executable} moderado.py")

    assert result.startswith("exit=0") and "terminó con 40 MB" in result


@measured
def test_without_a_limit_nothing_is_watched(workspace: Path, monkeypatch):
    async def nunca(*_args, **_kwargs):
        raise AssertionError("sin tope no se mide nada")

    monkeypatch.setattr(memory_guard, "wait_until_over", nunca)
    tools = _tools(workspace, ("moderado.py", MODERADO), memory_limit_mb=None)

    assert _call(tools, f"{sys.executable} moderado.py").startswith("exit=0")


def test_the_tools_take_their_limit_from_the_environment(workspace: Path, monkeypatch):
    monkeypatch.setenv("DAIMON_AGENT_MEMORY_MB", "1234")
    assert WorkspaceTools(root=workspace).memory_limit_mb == 1234
    monkeypatch.delenv("DAIMON_AGENT_MEMORY_MB")
    assert WorkspaceTools(root=workspace).memory_limit_mb == DEFAULT_LIMIT_MB


@pytest.mark.parametrize(
    "valor,esperado",
    [(None, DEFAULT_LIMIT_MB), ("", DEFAULT_LIMIT_MB), ("2048", 2048), ("0", None), ("off", None), ("no", None)],
)
def test_the_limit_from_the_environment(valor, esperado):
    env = {} if valor is None else {"DAIMON_AGENT_MEMORY_MB": valor}
    assert limit_mb_from_env(env) == esperado


@pytest.mark.parametrize("valor", ["mucho", "-5", "4GB", "1.5"])
def test_a_value_that_is_not_a_limit_falls_back_to_the_default_instead_of_turning_it_off(valor):
    """Un valor mal escrito no puede dejar a la máquina sin tope."""
    assert limit_mb_from_env({"DAIMON_AGENT_MEMORY_MB": valor}) == DEFAULT_LIMIT_MB


def test_the_default_leaves_room_for_real_work_and_for_the_machine():
    assert 2048 <= DEFAULT_LIMIT_MB <= 8192


@measured
def test_the_tree_adds_up_the_process_and_its_descendants():
    hijo = subprocess.Popen([sys.executable, "-c", "import time; x = b'x' * 60_000_000; time.sleep(30)"])
    try:
        time.sleep(1.0)
        solo_hijo = tree_rss_bytes(hijo.pid)
        con_padre = tree_rss_bytes(os.getpid())
        assert solo_hijo > 55 * MB
        assert con_padre >= solo_hijo + 10 * MB, "el árbol de este proceso incluye al hijo y a sí mismo"
    finally:
        hijo.kill()
        hijo.wait()


@measured
def test_a_process_that_is_gone_weighs_nothing():
    hijo = subprocess.Popen([sys.executable, "-c", "pass"])
    hijo.wait()
    assert tree_rss_bytes(hijo.pid) == 0


@measured
def test_waiting_returns_how_much_it_was_using_when_it_went_over():
    hijo = subprocess.Popen([sys.executable, "-c", "import time; x = b'x' * 80_000_000; time.sleep(30)"])
    try:
        usado = asyncio.run(asyncio.wait_for(wait_until_over(hijo.pid, 50 * MB, interval_s=0.05), timeout=10))
        assert usado > 50 * MB
    finally:
        hijo.kill()
        hijo.wait()


@measured
def test_waiting_never_returns_while_under_the_limit():
    hijo = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        with pytest.raises(TimeoutError):
            asyncio.run(asyncio.wait_for(wait_until_over(hijo.pid, 4096 * MB, interval_s=0.05), timeout=0.6))
    finally:
        hijo.kill()
        hijo.wait()


@measured
def test_the_tree_lists_the_descendants_before_their_parent():
    from daimon_host.agents.memory_guard import tree_pids

    hijo = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        time.sleep(0.3)
        orden = tree_pids(os.getpid())
        assert hijo.pid in orden and orden[-1] == os.getpid()
        assert orden.index(hijo.pid) < orden.index(os.getpid())
    finally:
        hijo.kill()
        hijo.wait()


@measured
@pytest.mark.parametrize("encierro", ["off", "required"])
def test_the_limit_holds_with_and_without_the_sandbox(workspace: Path, monkeypatch, encierro):
    import shutil

    if encierro == "required" and shutil.which("bwrap") is None:
        pytest.skip("esta máquina no tiene bubblewrap")
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", encierro)
    tools = _tools(workspace, ("padre.py", COME_EL_HIJO), ("come.py", COME_MEMORIA), memory_limit_mb=150, timeout_s=25)

    result = _call(tools, f"{sys.executable} padre.py")

    assert result.startswith("error:") and "memoria" in result
    assert not _sigue_latiendo(workspace)


def test_the_scripts_of_these_tests_cannot_hurt_the_machine_that_runs_them():
    """Si alguien rompe el tope, estos tests fallan; no se comen la memoria de quien los corre."""
    assert TECHO_DEL_SCRIPT_MB <= 1024 and f"< {TECHO_DEL_SCRIPT_MB}" in COME_MEMORIA


def test_on_windows_without_psutil_commands_still_run(monkeypatch):
    """It comes with the installed app; a clone may lack it, and every command failed because of that."""
    monkeypatch.setattr(memory_guard, "is_windows", lambda: True)
    monkeypatch.setitem(sys.modules, "psutil", None)
    assert tree_rss_bytes(os.getpid()) == 0


@pytest.mark.skipif(sys.platform != "linux", reason="compara las dos maneras de medir")
def test_the_way_windows_measures_gives_the_same_as_proc():
    hijo = subprocess.Popen([sys.executable, "-c", "import time; x = b'x' * 60_000_000; time.sleep(30)"])
    try:
        time.sleep(1.0)
        assert memory_guard._windows_rss(hijo.pid) == pytest.approx(tree_rss_bytes(hijo.pid), rel=0.05)
        assert memory_guard._windows_rss(os.getpid()) == pytest.approx(tree_rss_bytes(os.getpid()), rel=0.05)
    finally:
        hijo.kill()
        hijo.wait()
    assert memory_guard._windows_rss(hijo.pid) == 0
