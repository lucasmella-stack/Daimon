"""El entorno de pruebas de la corrida: se instala una vez, encerrado y con red, y los comandos lo usan.

Visto el 21 y el 23/10 con WCP: el agente no podía correr ni un test. `pytest` y `python`
no estaban en el PATH, y `uv run pytest` quería bajar las dependencias sin red. El worktree
es una copia hecha con git, sin el `.venv` de la persona. Lucas eligió (23/10) que Daimon
instale solo, siempre, encerrado y sin claves.
"""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from daimon_host.agents import verify_env
from daimon_host.agents.verify_env import prepare_test_environment


class FakeRunner:
    def __init__(self, fail_on: str | None = None) -> None:
        self.calls: list[dict] = []
        self.fail_on = fail_on

    async def __call__(self, argv, cwd, env, writable):
        self.calls.append({"argv": list(argv), "cwd": cwd, "env": dict(env), "writable": tuple(writable)})
        if self.fail_on and self.fail_on in " ".join(argv):
            return 1, "error: no se pudo resolver la dependencia mcp"
        return 0, "ok"


@pytest.fixture(autouse=True)
def tools(monkeypatch):
    monkeypatch.setattr(verify_env, "_which", lambda name: f"/usr/bin/{name}")


def prepare(root: Path, runtime: Path, runner: FakeRunner):
    return asyncio.run(prepare_test_environment(root, runtime_dir=runtime, run=runner))


def test_con_uv_lock_sincroniza_al_pie_de_la_letra_fuera_del_worktree(tmp_path):
    root = tmp_path / "wt"
    root.mkdir()
    (root / "pyproject.toml").write_text('[project]\nname = "x"\n', encoding="utf-8")
    (root / "uv.lock").write_text("version = 1\n", encoding="utf-8")
    runner = FakeRunner()

    env = prepare(root, tmp_path / "envs", runner)

    assert env.ready
    [call] = runner.calls
    assert call["argv"][:3] == ["/usr/bin/uv", "sync", "--frozen"]
    venv = Path(env.env["VIRTUAL_ENV"])
    assert not venv.is_relative_to(root), "el entorno no puede ensuciar el diff de la corrida"
    assert call["env"]["UV_PROJECT_ENVIRONMENT"] == str(venv)
    assert venv in call["writable"]


def test_sin_lock_instala_el_proyecto_editable_con_sus_extras_de_pruebas(tmp_path):
    root = tmp_path / "wt"
    root.mkdir()
    (root / "pyproject.toml").write_text(
        '[project]\nname = "wcp"\n[project.optional-dependencies]\ndev = ["pytest"]\ndocs = ["mkdocs"]\n',
        encoding="utf-8",
    )
    runner = FakeRunner()

    env = prepare(root, tmp_path / "envs", runner)

    assert env.ready
    argvs = [c["argv"] for c in runner.calls]
    assert argvs[0][:2] == ["/usr/bin/uv", "venv"]
    assert argvs[1][-2:] == ["-e", ".[dev]"], "editable: los tests importan el código de la corrida"


def test_requirements_tambien_suma_pytest(tmp_path):
    root = tmp_path / "wt"
    root.mkdir()
    (root / "requirements.txt").write_text("requests\n", encoding="utf-8")
    (root / "requirements-dev.txt").write_text("pytest-mock\n", encoding="utf-8")
    runner = FakeRunner()

    prepare(root, tmp_path / "envs", runner)

    install = runner.calls[1]["argv"]
    assert install.count("-r") == 2 and "pytest" in install


def test_un_repo_de_pnpm_instala_con_su_lock(tmp_path):
    root = tmp_path / "wt"
    root.mkdir()
    (root / "package.json").write_text("{}", encoding="utf-8")
    (root / "pnpm-lock.yaml").write_text("lockfileVersion: 9\n", encoding="utf-8")
    runner = FakeRunner()

    env = prepare(root, tmp_path / "envs", runner)

    assert env.ready and runner.calls[0]["argv"][1:] == ["install", "--frozen-lockfile"]
    assert str(root / "node_modules" / ".bin") in env.env["PATH"]


def test_los_comandos_usan_el_entorno_sin_sincronizar_ni_ir_a_la_red(tmp_path):
    root = tmp_path / "wt"
    root.mkdir()
    (root / "pyproject.toml").write_text('[project]\nname = "x"\n', encoding="utf-8")

    env = prepare(root, tmp_path / "envs", FakeRunner())

    assert env.env["PATH"].split(":")[0] == env.env["VIRTUAL_ENV"] + "/bin"
    assert env.env["UV_NO_SYNC"] == "1" and env.env["UV_OFFLINE"] == "1"
    assert "python -m pytest" in env.note


def test_en_windows_el_entorno_queda_al_alcance(tmp_path, monkeypatch):
    # Con el separador de Linux, el PATH quedaba en un solo pedazo: ni `python -m pytest` ni git ni nada.
    monkeypatch.setattr(verify_env, "is_windows", lambda: True)
    monkeypatch.setattr("os.pathsep", ";")
    root = tmp_path / "wt"
    root.mkdir()
    (root / "requirements.txt").write_text("rich\n", encoding="utf-8")
    (root / "package.json").write_text("{}", encoding="utf-8")
    runner = FakeRunner()

    env = prepare(root, tmp_path / "envs", runner)

    programs = Path(env.env["VIRTUAL_ENV"]) / "Scripts"
    assert env.env["PATH"].split(";")[:2] == [str(programs), str(root / "node_modules" / ".bin")]
    install = next(call["argv"] for call in runner.calls if "install" in call["argv"] and "--python" in call["argv"])
    assert install[install.index("--python") + 1] == str(programs / "python.exe")


def test_si_la_instalación_falla_lo_dice_con_el_motivo_y_no_se_hace_pasar_por_listo(tmp_path):
    root = tmp_path / "wt"
    root.mkdir()
    (root / "pyproject.toml").write_text('[project]\nname = "x"\n', encoding="utf-8")

    env = prepare(root, tmp_path / "envs", FakeRunner(fail_on="pip install"))

    assert not env.ready
    assert "mcp" in env.note and "No intentes instalar" in env.note
    assert env.env == {}


def test_sin_uv_no_inventa(tmp_path, monkeypatch):
    monkeypatch.setattr(verify_env, "_which", lambda name: None)
    root = tmp_path / "wt"
    root.mkdir()
    (root / "pyproject.toml").write_text('[project]\nname = "x"\n', encoding="utf-8")
    runner = FakeRunner()

    env = prepare(root, tmp_path / "envs", runner)

    assert not env.ready and "uv" in env.note and runner.calls == []


def test_un_repo_sin_dependencias_declaradas_no_dice_nada(tmp_path):
    root = tmp_path / "wt"
    root.mkdir()
    runner = FakeRunner()

    env = prepare(root, tmp_path / "envs", runner)

    assert not env.ready and env.note == "" and runner.calls == []


def test_un_proyecto_python_suelto_tambien_tiene_pytest(tmp_path):
    """22/11, tablero en la PC del autor: en un proyecto con mat.py y test_mat.py, sin pyproject, no había
    `python` (sólo python3) ni pytest; Mellum arregló en 35 s y gastó 115 s más (12 turnos) buscando cómo
    correr las pruebas. Ahora se le arma el mismo entorno que a un pyproject, con pytest."""
    root = tmp_path / "wt"
    root.mkdir()
    (root / "mat.py").write_text("def f():\n    return 1\n", encoding="utf-8")
    (root / "test_mat.py").write_text("from mat import f\n", encoding="utf-8")
    runner = FakeRunner()

    env = prepare(root, tmp_path / "envs", runner)

    assert env.ready
    assert runner.calls[0]["argv"][1:3] == ["venv", "--allow-existing"]
    assert runner.calls[1]["argv"][1:3] == ["pip", "install"] and runner.calls[1]["argv"][-1] == "pytest"
    assert env.env["PATH"].split(":")[0] == env.env["VIRTUAL_ENV"] + "/bin"
    assert "python -m pytest" in env.note


def test_una_carpeta_sin_python_no_arma_nada(tmp_path):
    root = tmp_path / "wt"
    root.mkdir()
    (root / "notas.md").write_text("hola\n", encoding="utf-8")
    runner = FakeRunner()

    env = prepare(root, tmp_path / "envs", runner)

    assert not env.ready and env.note == "" and runner.calls == []


def test_un_script_suelto_en_un_proyecto_de_javascript_no_arma_python(tmp_path):
    root = tmp_path / "wt"
    root.mkdir()
    (root / "package.json").write_text("{}", encoding="utf-8")
    (root / "generar.py").write_text("print(1)\n", encoding="utf-8")
    runner = FakeRunner()

    env = prepare(root, tmp_path / "envs", runner)

    assert not any("venv" in call["argv"] for call in runner.calls)
    assert "VIRTUAL_ENV" not in env.env


def test_un_proyecto_suelto_la_segunda_vez_no_reinstala(tmp_path):
    root = tmp_path / "wt"
    root.mkdir()
    (root / "mat.py").write_text("x = 1\n", encoding="utf-8")
    runner = FakeRunner()
    prepare(root, tmp_path / "envs", runner)

    again = FakeRunner()
    env = prepare(root, tmp_path / "envs", again)

    assert env.ready and again.calls == []


def test_la_segunda_vez_con_las_mismas_dependencias_no_reinstala(tmp_path):
    root = tmp_path / "wt"
    root.mkdir()
    (root / "pyproject.toml").write_text('[project]\nname = "x"\n', encoding="utf-8")
    runner = FakeRunner()

    first = prepare(root, tmp_path / "envs", runner)
    calls = len(runner.calls)
    second = prepare(root, tmp_path / "envs", runner)

    assert first.ready and second.ready and len(runner.calls) == calls
    (root / "pyproject.toml").write_text('[project]\nname = "x"\ndependencies = ["httpx"]\n', encoding="utf-8")
    prepare(root, tmp_path / "envs", runner)
    assert len(runner.calls) > calls, "si cambian las dependencias, se reinstala"


# --- Monorepo (11/11): el Python de cada subproyecto --------------------------
# El repo de Daimon tiene el package.json en la raíz y el host en services/host con su pyproject:
# sólo se preparaba la raíz, y el agente no podía correr las pruebas del host.


def _monorepo(tmp_path: Path) -> Path:
    root = tmp_path / "wt"
    (root / "services" / "host").mkdir(parents=True)
    (root / "package.json").write_text("{}", encoding="utf-8")
    (root / "pnpm-lock.yaml").write_text("lockfileVersion: 9\n", encoding="utf-8")
    (root / "services" / "host" / "pyproject.toml").write_text('[project]\nname = "host"\n', encoding="utf-8")
    (root / "services" / "host" / "uv.lock").write_text("version = 1\n", encoding="utf-8")
    # El host tiene además un package.json: su JavaScript lo instala la raíz (workspace), no él.
    (root / "services" / "host" / "package.json").write_text("{}", encoding="utf-8")
    (root / "node_modules" / "algo").mkdir(parents=True)
    (root / "node_modules" / "algo" / "pyproject.toml").write_text('[project]\nname = "no"\n', encoding="utf-8")
    return root


def test_un_monorepo_prepara_el_python_de_cada_subproyecto(tmp_path):
    root = _monorepo(tmp_path)
    runner = FakeRunner()

    env = prepare(root, tmp_path / "envs", runner)

    assert env.ready
    lugares = {(call["argv"][1], Path(call["cwd"])) for call in runner.calls}
    assert ("install", root) in lugares
    assert ("sync", root / "services" / "host") in lugares
    assert not any("node_modules" in str(call["cwd"]) for call in runner.calls)
    assert [Path(call["cwd"]) for call in runner.calls if call["argv"][0].endswith(("pnpm", "npm"))] == [root]
    host = env.by_dir["services/host"]
    assert host["PATH"].split(":")[0] == host["VIRTUAL_ENV"] + "/bin"
    assert not Path(host["VIRTUAL_ENV"]).is_relative_to(root)
    assert 'cwd="services/host"' in env.note


def test_un_subproyecto_solo_tambien_se_prepara(tmp_path):
    root = tmp_path / "wt"
    (root / "api").mkdir(parents=True)
    (root / "api" / "pyproject.toml").write_text('[project]\nname = "api"\n', encoding="utf-8")

    env = prepare(root, tmp_path / "envs", FakeRunner())

    assert env.ready
    assert list(env.by_dir) == ["api"]


def test_la_segunda_vez_el_monorepo_no_reinstala_y_recuerda_los_subproyectos(tmp_path):
    root = _monorepo(tmp_path)
    prepare(root, tmp_path / "envs", FakeRunner())
    runner = FakeRunner()

    env = prepare(root, tmp_path / "envs", runner)

    assert runner.calls == []
    assert "services/host" in env.by_dir


def test_un_subproyecto_con_package_json_y_sin_pnpm_prepara_igual_su_python(tmp_path, monkeypatch):
    """Lo encontró /optimus (11/11): el JavaScript del subproyecto no es asunto suyo (lo instala la raíz)."""
    root = _monorepo(tmp_path)
    (root / "services" / "host" / "pnpm-lock.yaml").write_text("lockfileVersion: 9\n", encoding="utf-8")
    monkeypatch.setattr(verify_env, "_which", lambda name: None if name in ("pnpm", "npm") else f"/usr/bin/{name}")

    env = prepare(root, tmp_path / "envs", FakeRunner())

    assert "services/host" in env.by_dir


def test_con_más_subproyectos_que_el_tope_lo_dice(tmp_path):
    root = tmp_path / "wt"
    for i in range(8):
        (root / f"p{i}").mkdir(parents=True)
        (root / f"p{i}" / "pyproject.toml").write_text(f'[project]\nname = "p{i}"\n', encoding="utf-8")

    env = prepare(root, tmp_path / "envs", FakeRunner())

    assert len(env.by_dir) == 6
    assert "6" in env.note and "subproyectos" in env.note


class SlowRunner(FakeRunner):
    async def __call__(self, argv, cwd, env, writable):
        await asyncio.sleep(0.2)
        return await super().__call__(argv, cwd, env, writable)


def test_la_preparación_entera_respeta_su_plazo_y_dice_qué_quedó_afuera(tmp_path):
    """Lo encontró /optimus (11/11): cada subproyecto tenía su propio plazo y seis podían sumar una hora."""
    root = tmp_path / "wt"
    for i in range(4):
        (root / f"p{i}").mkdir(parents=True)
        (root / f"p{i}" / "pyproject.toml").write_text(f'[project]\nname = "p{i}"\n', encoding="utf-8")
    runner = SlowRunner()

    env = asyncio.run(prepare_test_environment(root, runtime_dir=tmp_path / "envs", run=runner, timeout_s=0.5))

    assert 0 < len(env.by_dir) < 4
    assert "plazo" in env.note
