"""Lo que Gemma pidió y la lista le negó en el banco (8/11, 225 corridas): 128 comandos bloqueados.

87 eran `npm install` (el entorno ya está instalado antes de empezar), 20 `mkdir` (file_write crea
las carpetas) y 9 `npx tsc` (una tarea pedía TypeScript estricto y no había cómo comprobarlo).
El bloqueo ahora dice qué hacer en vez, y `npx tsc` / `npm run` se permiten: no ejecutan nada que
`npm test` no ejecute ya.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from daimon_host.agents.workspace_policy import validate_command
from daimon_host.agents.workspace_tools import DEFAULT_COMMAND_ALLOWLIST, WorkspaceToolError


def _validar(comando: str, tmp_path: Path) -> list[str]:
    return validate_command(
        comando, allowlist=DEFAULT_COMMAND_ALLOWLIST, resolve=lambda p: tmp_path / p, allow_writes=True
    )


@pytest.mark.parametrize("comando", ["npm install", "npm i vitest", "pnpm install", "pip install pytest"])
def test_instalar_dice_que_ya_esta_instalado(comando: str, tmp_path: Path):
    with pytest.raises(WorkspaceToolError, match="ya están instaladas"):
        _validar(comando, tmp_path)


def test_mkdir_dice_que_file_write_crea_las_carpetas(tmp_path: Path):
    with pytest.raises(WorkspaceToolError, match="file_write crea las carpetas"):
        _validar("mkdir -p tests", tmp_path)


def test_el_bloqueo_sigue_diciendo_lo_permitido(tmp_path: Path):
    with pytest.raises(WorkspaceToolError, match="permitidos: git status"):
        _validar("curl http://x", tmp_path)


@pytest.mark.parametrize("comando", ["npx tsc --noEmit", "npx vitest run", "npm run typecheck"])
def test_comprobar_tipos_y_scripts_se_permite(comando: str, tmp_path: Path):
    assert _validar(comando, tmp_path)[0] in {"npx", "npm"}


# `python archivo.py` (8/11): reproducir un error con un guion propio es el patrón de SWE-agent y de
# los datos para entrenar a Gemma. Sólo un .py del workspace como primer argumento: nada de -c, -m
# ni rutas de afuera.


@pytest.mark.parametrize("comando", ["python repro.py", "python3 scripts/x.py --rapido", "python repro.py arg1"])
def test_correr_un_guion_del_workspace_se_permite(comando: str, tmp_path: Path):
    assert _validar(comando, tmp_path)[0] in {"python", "python3"}


@pytest.mark.parametrize(
    "comando",
    ["python -c 'import os'", "python -m pip install x", "python", "python3 -i repro.py", "python notas.txt"],
)
def test_python_sin_guion_sigue_bloqueado(comando: str, tmp_path: Path):
    with pytest.raises(WorkspaceToolError):
        _validar(comando, tmp_path)


def test_un_guion_de_afuera_no_se_corre(tmp_path: Path):
    def resolver(ruta: str) -> Path:
        destino = (tmp_path / ruta).resolve()
        if not destino.is_relative_to(tmp_path.resolve()):
            raise WorkspaceToolError("fuera de la raíz")
        return destino

    for comando in ("python ../fuera.py", "python /etc/x.py"):
        with pytest.raises(WorkspaceToolError):
            validate_command(comando, allowlist=DEFAULT_COMMAND_ALLOWLIST, resolve=resolver, allow_writes=True)
