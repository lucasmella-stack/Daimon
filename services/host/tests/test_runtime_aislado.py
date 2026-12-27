"""Ningún test deja nada en `.daimon-runtime/` del repo (29/11/2026).

Cada corrida de la suite armaba tres entornos de Python de verdad en `.daimon-runtime/test-envs/`
(7,6 MB cada uno) y un registro en `compile-logs/`, y nadie los borraba: en un worktree donde se
corrió la suite unas treinta veces había 98 entornos, 744 MB. El conftest los manda a la carpeta
temporal del test; esto comprueba que siga siendo así.
"""

from __future__ import annotations

from pathlib import Path

from daimon_host.agents import verify_env
from daimon_host.paths import DAIMON_RUNTIME
from daimon_host.routes import spores_routes


def test_los_entornos_de_prueba_no_van_al_runtime_del_repo(tmp_path: Path) -> None:
    assert verify_env.DAIMON_RUNTIME.is_relative_to(tmp_path)
    assert not verify_env.DAIMON_RUNTIME.is_relative_to(DAIMON_RUNTIME)


def test_los_registros_de_compilacion_tampoco(tmp_path: Path) -> None:
    assert spores_routes.COMPILE_LOGS_DIR.is_relative_to(tmp_path)
    assert not spores_routes.COMPILE_LOGS_DIR.is_relative_to(DAIMON_RUNTIME)
