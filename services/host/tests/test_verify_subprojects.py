"""El verificador en paralelo y el relevo corren también las pruebas de cada subproyecto (12/11/2026).

Hasta acá corrían sólo los comandos de la raíz: en un monorepo como Daimon (el host vive en
services/host) las pruebas del subproyecto no corrían nunca (/optimus, 11/11).
"""

from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path

from daimon_host.agent_runtime.model_agents import _relevo_reason
from daimon_host.agents.verify_env import SUBPROJECT_TESTS, VerifyEnvironment

PATH = f"{Path(sys.executable).parent}:{os.environ.get('PATH', '')}"


def _monorepo(tmp_path: Path, value: int) -> None:
    for rel, text in {
        "svc/pyproject.toml": "[project]\nname = 'svc'\n",
        "svc/m.py": f"value = {value}\n",
        # Sólo pasa desde la carpeta del subproyecto (lee un archivo relativo) y con SU entorno.
        "svc/tests/test_m.py": (
            "import os, pathlib, m\n\n\ndef test_value():\n"
            "    assert pathlib.Path('data.txt').read_text() == 'ok'\n"
            "    assert os.environ.get('SVC_MARK') == '1'\n"
            "    assert m.value == 2\n"
        ),
        "svc/data.txt": "ok",
        "svc/tests/conftest.py": "import sys, pathlib\nsys.path.insert(0, str(pathlib.Path(__file__).parents[1]))\n",
    }.items():
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / rel).write_text(text, encoding="utf-8")


def test_the_runs_are_the_root_commands_and_each_prepared_subproject():
    env = VerifyEnvironment(ready=True, verify_commands=("pnpm test",), by_dir={"services/host": {}, "apps/x": {}})
    assert env.verify_runs() == (("", "pnpm test"), ("apps/x", SUBPROJECT_TESTS), ("services/host", SUBPROJECT_TESTS))
    assert VerifyEnvironment(ready=True).verify_runs() == ()


def test_the_relevo_sees_a_red_subproject(tmp_path):
    _monorepo(tmp_path, 1)
    env = VerifyEnvironment(ready=True, env={"PATH": PATH}, by_dir={"svc": {"PATH": PATH, "SVC_MARK": "1"}})
    reason, evidence = asyncio.run(_relevo_reason("", env, tmp_path))
    assert reason == "las pruebas fallan"
    assert evidence.startswith(f"$ {SUBPROJECT_TESTS}   (en svc)\nexit=1") and "test_value" in evidence


def test_the_relevo_is_not_needed_when_the_subproject_is_green(tmp_path):
    _monorepo(tmp_path, 2)
    env = VerifyEnvironment(ready=True, env={"PATH": PATH}, by_dir={"svc": {"PATH": PATH, "SVC_MARK": "1"}})
    assert asyncio.run(_relevo_reason("", env, tmp_path)) == ("", "")
