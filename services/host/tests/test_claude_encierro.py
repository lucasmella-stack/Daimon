"""La consola de Claude Code corre adentro del encierro de Daimon (decisión de Lucas, 1/12).

Hasta acá corría con el usuario de la persona: un texto malicioso en un repo podía hacerle leer la
clave de misMEM o la sesión de Claude y sacarlas por la web. El encierro propio del programa no
arranca en Ubuntu (no deja anidar espacios de usuario), así que un gancho (`PreToolUse`) cambia
cada comando por `daimon-encierro '<comando>'`, que lo corre con el mismo bubblewrap del agente nativo.
"""

from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
import sys
from pathlib import Path, PurePosixPath, PureWindowsPath

import pytest

from daimon_host.agent_runtime import claude_bash_hook
from daimon_host.agent_runtime.cli_agents import _CLAUDE_ENCIERRO_BIN, _claude_confinement, _rule_path
from daimon_host.agents import sandbox
from daimon_host.paths import data_dir

HOOK = Path(claude_bash_hook.__file__)
LAUNCHER = _CLAUDE_ENCIERRO_BIN / "daimon-encierro"

needs_bwrap = pytest.mark.skipif(
    sys.platform != "linux" or shutil.which("bwrap") is None, reason="el encierro usa bubblewrap (Linux)"
)


def _hook(call: object) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-I", str(HOOK)], input=json.dumps(call), capture_output=True, text=True, timeout=20
    )


def test_el_gancho_cambia_el_comando_por_el_lanzador_y_deja_lo_demas():
    done = _hook({"tool_name": "Bash", "tool_input": {"command": "echo 'a b' > x && cat x", "timeout": 5000}})
    assert done.returncode == 0
    answer = json.loads(done.stdout)["hookSpecificOutput"]
    assert answer["hookEventName"] == "PreToolUse"
    # El comando viaja entero como UN argumento: nada de lo que escriba el modelo queda afuera.
    assert answer["updatedInput"] == {
        "command": "daimon-encierro 'echo '\"'\"'a b'\"'\"' > x && cat x'",
        "timeout": 5000,
    }


@pytest.mark.parametrize("call", [{}, {"tool_input": {}}, {"tool_input": {"command": 7}}, "no es un objeto"])
def test_un_gancho_que_no_entiende_la_llamada_bloquea_el_comando(call):
    done = _hook(call)
    # 2 es «bloqueado» para Claude Code; con cualquier otro código el comando correría sin encierro.
    assert done.returncode == 2 and "no lo corrió" in done.stderr and done.stdout == ""


def _launch(command: str, prefix: object) -> subprocess.CompletedProcess[str]:
    env = {**os.environ}
    env.pop("DAIMON_CLAUDE_SANDBOX", None)
    if prefix is not None:
        env["DAIMON_CLAUDE_SANDBOX"] = prefix if isinstance(prefix, str) else json.dumps(prefix)
    return subprocess.run([str(LAUNCHER), command], capture_output=True, text=True, timeout=20, env=env)


def test_el_lanzador_corre_el_comando_detras_del_encierro_que_le_llega():
    assert LAUNCHER.stat().st_mode & stat.S_IXUSR
    done = _launch("echo $0-$UNO", ["/usr/bin/env", "UNO=adentro"])
    assert done.returncode == 0 and done.stdout.strip() == "bash-adentro"


@pytest.mark.parametrize("prefix", [None, "", "[]", "no es json", '["", "x"]', '{"a": 1}'])
def test_sin_encierro_el_lanzador_no_corre_nada(prefix, tmp_path):
    marca = tmp_path / "corrio"
    done = _launch(f"touch {marca}", prefix)
    assert done.returncode == 2 and not marca.exists()


def test_el_encierro_tapa_la_carpeta_de_claude_y_la_clave_de_mismem(monkeypatch, tmp_path):
    workspace = tmp_path / "copia"
    workspace.mkdir()
    config = tmp_path / "claude-config"
    config.mkdir()
    seen: dict[str, object] = {}

    def prefix(root, **kwargs):
        seen.update(root=root, **kwargs)
        return ["/usr/bin/bwrap", "--"]

    monkeypatch.setattr("daimon_host.agent_runtime.cli_agents.sandbox_prefix", prefix)
    env = {"PATH": "/usr/bin", "CLAUDE_CONFIG_DIR": str(config)}
    args = _claude_confinement(workspace, env, read_only=False)

    assert seen["root"] == workspace and seen["allow_writes"] is True and "network" not in seen
    hidden = {str(path) for path in seen["hidden"]}
    assert str(config) in hidden and str(Path.home() / ".claude") in hidden
    assert str(data_dir() / "claude") in hidden  # donde queda `conectores.json`, con la clave de misMEM
    assert json.loads(env["DAIMON_CLAUDE_SANDBOX"]) == ["/usr/bin/bwrap", "--"]
    assert env["PATH"].split(":")[0] == str(_CLAUDE_ENCIERRO_BIN)

    settings = json.loads(args[args.index("--settings") + 1])
    (entry,) = settings["hooks"]["PreToolUse"]
    assert entry["matcher"] == "Bash" and str(HOOK) in entry["hooks"][0]["command"]
    # Las herramientas de leer no salen de la copia, y las claves quedan negadas aunque estén adentro.
    assert settings["permissions"]["blockReadsOutsideWorkingDirectories"] is True
    assert f"Read(/{Path.home() / '.ssh'}/**)" in settings["permissions"]["deny"]
    assert f"Read(/{config}/**)" in settings["permissions"]["deny"]


def test_la_regla_nombra_la_ruta_como_la_compara_claude_en_cada_sistema(monkeypatch, tmp_path):
    # Con `Read(/C:\\Users\\ana\\.ssh)` la regla no era de nadie y en Windows las claves quedaban a la vista.
    assert _rule_path(PureWindowsPath(r"C:\Users\Ana María\.ssh")) == "//c/Users/Ana María/.ssh"
    assert _rule_path(PurePosixPath("/home/ana/.ssh")) == "//home/ana/.ssh"

    monkeypatch.setattr("daimon_host.agent_runtime.cli_agents._rule_path", lambda _path: "//la/ruta")
    args = _claude_confinement(tmp_path, {}, read_only=True)
    negado = json.loads(args[args.index("--settings") + 1])["permissions"]["deny"]
    assert set(negado) == {"Read(//la/ruta)", "Read(//la/ruta/**)"}


def test_contestando_no_hay_consola_que_encerrar_pero_leer_sigue_limitado(monkeypatch, tmp_path):
    monkeypatch.setattr(
        "daimon_host.agent_runtime.cli_agents.sandbox_prefix", lambda *a, **k: pytest.fail("no hay consola")
    )
    env = {"PATH": "/usr/bin"}
    args = _claude_confinement(tmp_path, env, read_only=True)
    settings = json.loads(args[args.index("--settings") + 1])
    assert "hooks" not in settings and "DAIMON_CLAUDE_SANDBOX" not in env and env["PATH"] == "/usr/bin"
    assert settings["permissions"]["blockReadsOutsideWorkingDirectories"] is True


def test_sin_bubblewrap_la_consola_corre_como_antes_y_no_se_engancha_nada(monkeypatch, tmp_path):
    """En `auto` sin bubblewrap `sandbox_prefix` da vacío (y lo avisa en el log): un gancho sin
    encierro bloquearía todos los comandos."""
    monkeypatch.setattr("daimon_host.agent_runtime.cli_agents.sandbox_prefix", lambda *a, **k: [])
    env = {"PATH": "/usr/bin"}
    args = _claude_confinement(tmp_path, env, read_only=False)
    assert "hooks" not in json.loads(args[args.index("--settings") + 1])
    assert "DAIMON_CLAUDE_SANDBOX" not in env and env["PATH"] == "/usr/bin"


@needs_bwrap
def test_de_punta_a_punta_el_comando_no_ve_lo_tapado_ni_la_red_y_escribe_solo_en_la_copia(monkeypatch, tmp_path):
    monkeypatch.delenv(sandbox.SANDBOX_ENV, raising=False)
    workspace = tmp_path / "copia"
    workspace.mkdir()
    # Adentro de la copia, que es lo único que se monta para escribir: si no se tapa, se ve.
    config = workspace / "claude-config"
    config.mkdir()
    (config / ".credentials.json").write_text("SEÑUELO", encoding="utf-8")
    afuera = tmp_path / "afuera.txt"
    env = {**os.environ, "CLAUDE_CONFIG_DIR": str(config)}
    _claude_confinement(workspace, env, read_only=False)

    call = {
        "tool_input": {"command": f"cat {config}/.credentials.json; echo ok > adentro.txt; echo no > {afuera}; pwd"}
    }
    rewritten = json.loads(_hook(call).stdout)["hookSpecificOutput"]["updatedInput"]["command"]
    done = subprocess.run(["bash", "-c", rewritten], capture_output=True, text=True, timeout=30, env=env, cwd=workspace)

    assert "SEÑUELO" not in done.stdout and "No such file" in done.stderr
    assert (workspace / "adentro.txt").read_text() == "ok\n" and not afuera.exists()
    assert done.stdout.strip().endswith(str(workspace))


def test_el_programa_se_lanza_con_el_encierro_puesto(monkeypatch):
    """Lo de arriba no sirve si la tarea no lo pasa: el `claude` que se lanza lo lleva."""
    import asyncio

    from tests.test_claude_stream import _context, _executor, _result

    monkeypatch.setattr("daimon_host.agent_runtime.cli_agents.sandbox_prefix", lambda *a, **k: ["/usr/bin/bwrap", "--"])
    seen: dict = {}
    asyncio.run(_executor(monkeypatch, [_result()], seen=seen).execute(_context("tarea-encierro")))

    settings = json.loads(seen["args"][seen["args"].index("--settings") + 1])
    assert settings["hooks"]["PreToolUse"][0]["matcher"] == "Bash"
    assert json.loads(seen["env"]["DAIMON_CLAUDE_SANDBOX"]) == ["/usr/bin/bwrap", "--"]
    assert seen["env"]["PATH"].startswith(f"{_CLAUDE_ENCIERRO_BIN}{os.pathsep}")
