"""Con qué se verifica un worktree: el entorno de pruebas guarda sus comandos (los usa el relevo)."""

from __future__ import annotations

import asyncio
from pathlib import Path

from daimon_host.agents.verify_env import prepare_test_environment


def test_el_entorno_de_pruebas_dice_con_que_verificar(tmp_path: Path, monkeypatch):
    from daimon_host.agents import verify_env

    monkeypatch.setattr(verify_env, "_which", lambda name: f"/usr/bin/{name}")
    (tmp_path / "pyproject.toml").write_text('[project]\nname = "x"\nversion = "0"\n', encoding="utf-8")
    (tmp_path / "package.json").write_text('{"name": "x"}', encoding="utf-8")

    async def runner(argv, cwd, env, writable):
        return 0, ""

    entorno = asyncio.run(prepare_test_environment(tmp_path, runtime_dir=tmp_path / "rt", run=runner))
    assert entorno.verify_commands == ("python -m pytest -x -q", "npm test")


def test_el_entorno_guardado_recuerda_con_que_verificar(tmp_path: Path, monkeypatch):
    from daimon_host.agents import verify_env

    monkeypatch.setattr(verify_env, "_which", lambda name: f"/usr/bin/{name}")
    (tmp_path / "package.json").write_text('{"name": "x"}', encoding="utf-8")
    corridas: list[list[str]] = []

    async def runner(argv, cwd, env, writable):
        corridas.append(argv)
        return 0, ""

    asyncio.run(prepare_test_environment(tmp_path, runtime_dir=tmp_path / "rt", run=runner))
    verify_env._locks.clear()
    segundo = asyncio.run(prepare_test_environment(tmp_path, runtime_dir=tmp_path / "rt", run=runner))
    assert len(corridas) == 1  # el segundo salió del marcador, sin instalar
    assert segundo.verify_commands == ("npm test",)


def test_sin_entorno_listo_no_hay_con_que_verificar(tmp_path: Path):
    entorno = asyncio.run(prepare_test_environment(tmp_path, runtime_dir=tmp_path / "rt"))
    assert entorno.verify_commands == ()
