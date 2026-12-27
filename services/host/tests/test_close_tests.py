"""Las pruebas de lo que tocó el agente, corridas cuando quiere cerrar (banco de la historia, 11/11)."""

from __future__ import annotations

import asyncio
from pathlib import Path

from daimon_host.agents.close_tests import RelatedRun, close_tests_check, related_tests


def _write(root: Path, rel: str, text: str = "") -> None:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _host(root: Path) -> None:
    _write(root, "services/host/pyproject.toml", "[project]\nname = 'h'\n")
    _write(root, "services/host/daimon_host/git_workflow.py", "def run(): ...\n")
    _write(root, "services/host/tests/test_git_workflow.py", "def test_a(): ...\n")
    _write(root, "services/host/tests/test_uses_it.py", "from daimon_host.git_workflow import run\n")
    _write(root, "services/host/tests/test_import_from.py", "from daimon_host import git_workflow\n")
    _write(root, "services/host/tests/test_unrelated.py", "from daimon_host.git_workflow_extra import x\n")


def _shell(root: Path) -> None:
    _write(root, "apps/shell/package.json", '{"devDependencies": {"vitest": "^3"}}')
    _write(root, "apps/shell/src/hooks/usePaneWeights.ts", "export const w = 1\n")
    _write(root, "apps/shell/src/hooks/usePaneWeights.test.ts", "import { w } from './usePaneWeights'\n")
    _write(root, "apps/shell/src/app/Pane.test.tsx", "import { w } from '../hooks/usePaneWeights.ts'\n")
    _write(root, "apps/shell/src/app/Other.test.tsx", "import { w } from '../hooks/usePaneWeightsOld'\n")
    _write(root, "apps/shell/node_modules/lib/usePaneWeights.test.ts", "import './usePaneWeights'\n")


def test_un_modulo_python_trae_sus_pruebas_por_nombre_y_por_import(tmp_path: Path):
    _host(tmp_path)

    runs = related_tests(tmp_path, ["services/host/daimon_host/git_workflow.py"])

    assert runs == [
        RelatedRun(
            cwd="services/host",
            command="python -m pytest -q tests/test_git_workflow.py tests/test_import_from.py tests/test_uses_it.py",
        )
    ]


def test_un_archivo_typescript_trae_su_prueba_vecina_y_las_que_lo_importan(tmp_path: Path):
    _shell(tmp_path)

    runs = related_tests(tmp_path, ["apps/shell/src/hooks/usePaneWeights.ts"])

    assert runs == [
        RelatedRun(cwd="apps/shell", command="npx vitest run src/app/Pane.test.tsx src/hooks/usePaneWeights.test.ts")
    ]


def test_una_prueba_que_toco_el_agente_se_corre_ella_misma(tmp_path: Path):
    _host(tmp_path)

    runs = related_tests(tmp_path, ["services/host/tests/test_unrelated.py"])

    assert runs == [RelatedRun(cwd="services/host", command="python -m pytest -q tests/test_unrelated.py")]


def test_sin_pruebas_que_lo_usen_no_hay_nada_que_correr(tmp_path: Path):
    _host(tmp_path)
    _write(tmp_path, "services/host/daimon_host/solo.py", "x = 1\n")

    assert related_tests(tmp_path, ["services/host/daimon_host/solo.py", "README.md"]) == []


def test_sin_vitest_ni_jest_en_el_proyecto_no_se_inventa_un_corredor(tmp_path: Path):
    _shell(tmp_path)
    _write(tmp_path, "apps/shell/package.json", '{"devDependencies": {}}')

    assert related_tests(tmp_path, ["apps/shell/src/hooks/usePaneWeights.ts"]) == []


def test_un_archivo_que_ya_no_existe_o_sale_del_workspace_no_rompe(tmp_path: Path):
    _host(tmp_path)

    assert related_tests(tmp_path, ["services/host/daimon_host/borrado.py", "../afuera.py"]) == []


def test_cada_proyecto_corre_lo_suyo_desde_su_carpeta(tmp_path: Path):
    _host(tmp_path)
    _shell(tmp_path)

    runs = related_tests(
        tmp_path, ["apps/shell/src/hooks/usePaneWeights.test.ts", "services/host/tests/test_git_workflow.py"]
    )

    assert runs == [
        RelatedRun(cwd="apps/shell", command="npx vitest run src/hooks/usePaneWeights.test.ts"),
        RelatedRun(cwd="services/host", command="python -m pytest -q tests/test_git_workflow.py"),
    ]


def _check(touched: list[str], results: dict[str, str], root: Path) -> tuple[str, list[RelatedRun]]:
    seen: list[RelatedRun] = []

    async def run(related: RelatedRun) -> str:
        seen.append(related)
        return results[related.command]

    objection = asyncio.run(close_tests_check(root, lambda: touched, run)())
    return objection, seen


def test_si_las_pruebas_de_lo_que_toco_fallan_se_le_objeta_el_cierre(tmp_path: Path):
    _host(tmp_path)
    command = "python -m pytest -q tests/test_git_workflow.py tests/test_import_from.py tests/test_uses_it.py"

    objection, seen = _check(
        ["services/host/daimon_host/git_workflow.py"],
        {command: "exit=1\nFAILED tests/test_git_workflow.py::test_a - AssertionError\n1 failed"},
        tmp_path,
    )

    assert [r.command for r in seen] == [command]
    assert "Todavía no cierres" in objection
    assert f"$ {command}   (en services/host)" in objection
    assert "FAILED tests/test_git_workflow.py::test_a" in objection


def test_con_las_pruebas_en_verde_el_cierre_pasa(tmp_path: Path):
    _host(tmp_path)
    command = "python -m pytest -q tests/test_git_workflow.py tests/test_import_from.py tests/test_uses_it.py"

    objection, _ = _check(["services/host/daimon_host/git_workflow.py"], {command: "exit=0\n3 passed"}, tmp_path)

    assert objection == ""


def test_pytest_sin_pruebas_juntadas_no_es_un_rojo(tmp_path: Path):
    _host(tmp_path)

    objection, _ = _check(
        ["services/host/tests/test_unrelated.py"],
        {"python -m pytest -q tests/test_unrelated.py": "exit=5\nno tests ran"},
        tmp_path,
    )

    assert objection == ""


def test_sin_archivos_tocados_no_se_corre_nada(tmp_path: Path):
    _host(tmp_path)

    objection, seen = _check([], {}, tmp_path)

    assert (objection, seen) == ("", [])


def test_la_salida_larga_se_recorta_a_la_cola(tmp_path: Path):
    _host(tmp_path)
    command = "python -m pytest -q tests/test_unrelated.py"

    objection, _ = _check(
        ["services/host/tests/test_unrelated.py"],
        {command: "exit=1\n" + "ruido\n" * 2000 + "FAILED al final"},
        tmp_path,
    )

    assert "FAILED al final" in objection
    assert len(objection) < 3_000


def test_de_punta_a_punta_corre_pytest_encerrado_desde_la_carpeta_del_proyecto(tmp_path: Path):
    """Con el corredor de verdad (`model_agents._related_runner`): el rojo objeta y el verde deja cerrar."""
    import os
    import sys

    from daimon_host.agent_runtime.model_agents import _related_runner
    from daimon_host.agents.workspace_tools import WorkspaceTools

    _write(tmp_path, "svc/pyproject.toml", "[project]\nname = 'svc'\n")
    _write(tmp_path, "svc/m.py", "value = 1\n")
    _write(tmp_path, "svc/tests/test_m.py", "import m\n\n\ndef test_value():\n    assert m.value == 2\n")
    _write(
        tmp_path,
        "svc/tests/conftest.py",
        "import sys, pathlib\nsys.path.insert(0, str(pathlib.Path(__file__).parents[1]))\n",
    )
    path = f"{Path(sys.executable).parent}:{os.environ.get('PATH', '')}"
    tools = WorkspaceTools(root=tmp_path, allow_writes=True, extra_env={"PATH": path})
    check = close_tests_check(tmp_path, lambda: list(tools.touched), _related_runner(tools))

    assert asyncio.run(tools.call("file_write", {"path": "svc/m.py", "content": "value = 3\n"})).startswith("ok")
    objection = asyncio.run(check())
    assert "$ python -m pytest -q tests/test_m.py   (en svc)" in objection
    assert "test_value" in objection

    asyncio.run(tools.call("file_edit", {"path": "svc/m.py", "old": "value = 3", "new": "value = 2"}))
    assert asyncio.run(check()) == ""


def test_una_prueba_fuera_del_workspace_no_se_corre(tmp_path: Path):
    workspace = tmp_path / "ws"
    _host(workspace)
    _write(tmp_path, "test_afuera.py", "def test_x(): ...\n")

    assert related_tests(workspace, ["../test_afuera.py"]) == []


def test_a_vitest_le_paso_el_archivo_fuente_y_la_pista_dice_cual_es_su_prueba(tmp_path: Path):
    from daimon_host.agents.close_tests import source_hint

    _shell(tmp_path)

    hint = source_hint(
        tmp_path,
        tmp_path / "apps/shell",
        ["npx", "vitest", "run", "src/hooks/usePaneWeights.ts"],
        "No test files found, exiting with code 1",
    )

    assert hint == (
        "`src/hooks/usePaneWeights.ts` no es un archivo de prueba. Las pruebas que lo usan se corren con "
        "`npx vitest run src/app/Pane.test.tsx src/hooks/usePaneWeights.test.ts` (cwd `apps/shell`)."
    )


def test_si_el_archivo_fuente_no_tiene_prueba_la_pista_dice_como_llamarla(tmp_path: Path):
    from daimon_host.agents.close_tests import source_hint

    _shell(tmp_path)
    _write(tmp_path, "apps/shell/src/solo.ts", "export const s = 1\n")

    hint = source_hint(
        tmp_path, tmp_path / "apps/shell", ["npx", "vitest", "run", "src/solo.ts"], "No test files found"
    )

    assert hint == "`src/solo.ts` no es un archivo de prueba y ninguna prueba lo usa: escribí `src/solo.test.ts`."


def test_sin_ese_error_no_hay_pista_de_archivo_fuente(tmp_path: Path):
    from daimon_host.agents.close_tests import source_hint

    _shell(tmp_path)
    tokens = ["npx", "vitest", "run", "src/hooks/usePaneWeights.ts"]

    assert source_hint(tmp_path, tmp_path / "apps/shell", tokens, "1 failed") is None


def test_si_la_suite_entera_vence_la_pista_son_las_pruebas_de_lo_tocado(tmp_path: Path):
    from daimon_host.agents.close_tests import timeout_hint

    _host(tmp_path)

    hint = timeout_hint(tmp_path, ["python", "-m", "pytest"], ["services/host/daimon_host/git_workflow.py"])

    assert hint == (
        "La suite entera tarda más que el tope: corré sólo las pruebas de lo que cambiaste, "
        "`python -m pytest -q tests/test_git_workflow.py tests/test_import_from.py tests/test_uses_it.py` "
        "(cwd `services/host`)."
    )


def test_si_vence_sin_nada_tocado_la_pista_pide_el_archivo_de_prueba(tmp_path: Path):
    from daimon_host.agents.close_tests import timeout_hint

    hint = timeout_hint(tmp_path, ["npx", "vitest", "run"], [])

    assert hint == "La suite entera tarda más que el tope: pasale al comando el archivo de prueba que te importa."


def test_si_vence_algo_que_no_es_una_suite_no_hay_pista(tmp_path: Path):
    from daimon_host.agents.close_tests import timeout_hint

    assert timeout_hint(tmp_path, ["pnpm", "test"], []) is not None
    assert timeout_hint(tmp_path, ["python", "script.py"], []) is None
    assert timeout_hint(tmp_path, ["python", "-m", "pytest", "tests/test_a.py"], []) is None


def test_si_el_archivo_ya_es_una_prueba_o_queda_afuera_no_hay_pista_de_fuente(tmp_path: Path):
    from daimon_host.agents.close_tests import source_hint

    _shell(tmp_path / "ws")
    _write(tmp_path, "afuera.ts", "export const a = 1\n")
    workdir = tmp_path / "ws/apps/shell"
    tokens = ["npx", "vitest", "run", "src/hooks/usePaneWeights.test.ts", "../../../afuera.ts"]

    assert source_hint(tmp_path / "ws", workdir, tokens, "No test files found") is None
