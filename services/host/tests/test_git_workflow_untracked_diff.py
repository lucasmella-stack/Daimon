"""Un archivo sin trackear se reporta con su ruta relativa al repo.

`git diff --no-index` usa el argumento TAL CUAL como nombre en la cabecera: si se
le pasa una ruta absoluta, el diff dice `+++ b/home/ana/.../src/nuevo.txt`. La
ventana de Cambios del editor mezclaría entonces rutas absolutas (archivos
nuevos) con relativas (archivos ya trackeados) en la misma lista.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from daimon_host.git_workflow import snapshot_commit, worktree_diff


def _git(repo: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    (root / "src").mkdir(parents=True)
    (root / "src" / "viejo.txt").write_text("uno\n", encoding="utf-8")
    _git(root, "init", "-q", ".")
    _git(root, "config", "user.email", "test@daimon")
    _git(root, "config", "user.name", "test")
    # La config global de la máquina puede traer diff.mnemonicPrefix=true. Se
    # fija en el repo temporal para que estos tests reproduzcan el fallo en
    # cualquier entorno y no dependan de la config del usuario.
    _git(root, "config", "diff.mnemonicPrefix", "true")
    _git(root, "add", "-A")
    _git(root, "commit", "-qm", "inicial")
    return root


def test_untracked_file_is_reported_with_its_relative_path(repo: Path):
    base = snapshot_commit(repo)
    (repo / "src" / "nuevo.txt").write_text("dos\n", encoding="utf-8")

    diff = worktree_diff(repo, base)

    assert "+++ b/src/nuevo.txt" in diff
    assert str(repo) not in diff


def test_a_tracked_change_still_uses_its_relative_path(repo: Path):
    base = snapshot_commit(repo)
    (repo / "src" / "viejo.txt").write_text("uno\ndos\n", encoding="utf-8")

    diff = worktree_diff(repo, base)

    assert "b/src/viejo.txt" in diff
    assert str(repo) not in diff


def test_los_prefijos_no_dependen_de_diff_mnemonicprefix(repo: Path):
    """El fixture activa diff.mnemonicPrefix: sin fijar los prefijos, git emite
    `+++ w/...` para lo trackeado y `+++ 2/...` para el archivo nuevo, y la
    ventana de Cambios deja de poder emparejar las rutas con el resto del diff.
    """
    base = snapshot_commit(repo)
    (repo / "src" / "viejo.txt").write_text("uno\ndos\n", encoding="utf-8")
    (repo / "src" / "nuevo.txt").write_text("tres\n", encoding="utf-8")

    diff = worktree_diff(repo, base)

    assert "--- a/src/viejo.txt" in diff
    assert "+++ b/src/viejo.txt" in diff
    assert "+++ b/src/nuevo.txt" in diff
    for prefijo in ("--- i/", "+++ i/", "--- w/", "+++ w/", "+++ c/", "+++ 1/", "+++ 2/"):
        assert prefijo not in diff
