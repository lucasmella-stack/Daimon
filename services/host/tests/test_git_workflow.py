from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

from daimon_host import git_workflow
from daimon_host.git_workflow import (
    GitWorkflowError,
    apply_to_checkout,
    commit_worktree,
    create_worktree,
    ensure_repository,
    merge_ff_only,
    remove_worktree,
    snapshot_commit,
    worktree_diff,
)


def git(cwd: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(cwd), *args],
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stdout.strip()


def repository(tmp_path: Path) -> Path:
    repo = tmp_path / "source"
    repo.mkdir()
    git(repo, "init", "-b", "main")
    git(repo, "config", "user.name", "Daimon Test")
    git(repo, "config", "user.email", "daimon@example.test")
    (repo / "README.md").write_text("base\n")
    git(repo, "add", "README.md")
    git(repo, "commit", "-m", "base")
    return repo


def test_worktree_diff_commit_merge_and_cleanup(tmp_path: Path) -> None:
    source = repository(tmp_path)
    info = create_worktree(source, tmp_path / "runtime", "Agregar saludo")
    worktree = Path(info.worktree)
    (worktree / "README.md").write_text("base\nhola\n")
    assert "+hola" in worktree_diff(worktree, info.base_commit)
    commit = commit_worktree(worktree, "feat: saludo")
    assert commit != info.base_commit
    assert merge_ff_only(source, info.branch, info.base_branch) == commit
    assert (source / "README.md").read_text() == "base\nhola\n"
    remove_worktree(source, worktree, info.branch)
    assert not worktree.exists()


def test_dirty_source_is_rejected(tmp_path: Path) -> None:
    source = repository(tmp_path)
    (source / "local.txt").write_text("sin confirmar")
    with pytest.raises(GitWorkflowError, match="cambios locales"):
        create_worktree(source, tmp_path / "runtime", "No tocar")


def test_dirty_source_error_names_the_offending_files(tmp_path: Path) -> None:
    """Sin los nombres había que ir a una terminal a correr `git status` para
    saber qué frenaba al equipo — a veces un solo archivo suelto y olvidado."""
    source = repository(tmp_path)
    (source / "local.txt").write_text("sin confirmar")
    with pytest.raises(GitWorkflowError, match=r"local\.txt"):
        create_worktree(source, tmp_path / "runtime", "No tocar")


def test_worktree_diff_includes_untracked_content_and_bounds_output(
    tmp_path: Path,
) -> None:
    source = repository(tmp_path)
    info = create_worktree(source, tmp_path / "runtime", "Agregar archivos")
    worktree = Path(info.worktree)
    (worktree / "new.txt").write_text("contenido que debe revisarse\n", encoding="utf-8")
    (worktree / "image.bin").write_bytes(b"\x00\x01\x02\xff")

    diff = worktree_diff(worktree, info.base_commit)

    assert "new.txt" in diff
    assert "+contenido que debe revisarse" in diff
    assert "image.bin" in diff
    assert "GIT binary patch" in diff or "Binary files" in diff
    assert worktree_diff(worktree, info.base_commit, max_bytes=120).endswith("… diff truncado …")


# --- Modo instantánea (carpetas externas, "como Cowork") ---------------------


def test_ensure_repository_initializes_a_plain_folder_and_is_idempotent(
    tmp_path: Path,
) -> None:
    folder = tmp_path / "fotos"
    folder.mkdir()
    (folder / "notas.txt").write_text("hola\n")
    (folder / "node_modules").mkdir()
    (folder / "node_modules" / "x.js").write_text("x")

    assert ensure_repository(folder) is True

    assert (folder / ".git").is_dir()
    assert git(folder, "rev-parse", "--abbrev-ref", "HEAD") == "main"
    assert "daimon: estado inicial" in git(folder, "log", "-1", "--format=%s")
    assert "notas.txt" in git(folder, "ls-files")
    assert "node_modules" not in git(folder, "ls-files")
    assert "node_modules/" in (folder / ".git" / "info" / "exclude").read_text()
    assert not (folder / ".gitignore").exists()
    # No se toca la identidad de la persona: el commit lleva la de Daimon.
    assert git(folder, "log", "-1", "--format=%an") == "Daimon"

    # Idempotente sobre un repo existente con historia propia.
    head = git(folder, "rev-parse", "HEAD")
    assert ensure_repository(folder) is False
    assert git(folder, "rev-parse", "HEAD") == head
    existing = repository(tmp_path)
    existing_head = git(existing, "rev-parse", "HEAD")
    assert ensure_repository(existing) is False
    assert git(existing, "rev-parse", "HEAD") == existing_head


def test_ensure_repository_does_not_set_the_user_identity(tmp_path: Path) -> None:
    folder = tmp_path / "suelta"
    folder.mkdir()
    (folder / "a.txt").write_text("a\n")
    ensure_repository(folder)
    local = subprocess.run(
        ["git", "-C", str(folder), "config", "--local", "--get", "user.name"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert local.stdout.strip() == ""


def test_ensure_repository_adds_the_initial_commit_to_a_repo_without_commits(
    tmp_path: Path,
) -> None:
    folder = tmp_path / "vacio"
    folder.mkdir()
    git(folder, "init", "-b", "main")
    (folder / "a.txt").write_text("a\n")
    assert ensure_repository(folder) is False
    assert "daimon: estado inicial" in git(folder, "log", "-1", "--format=%s")


def test_snapshot_commit_captures_tracked_and_untracked_without_touching_the_checkout(
    tmp_path: Path,
) -> None:
    source = repository(tmp_path)
    (source / "README.md").write_text("base\neditado\n")
    (source / "nuevo.txt").write_text("nuevo\n")
    (source / ".git" / "info" / "exclude").write_text("secreto/\n")
    (source / "secreto").mkdir()
    (source / "secreto" / "clave.txt").write_text("no\n")
    status_before = git(source, "status", "--porcelain=v1", "--untracked-files=all")
    head = git(source, "rev-parse", "HEAD")

    snapshot = snapshot_commit(source)

    assert snapshot != head
    assert git(source, "rev-parse", "HEAD") == head
    assert git(source, "status", "--porcelain=v1", "--untracked-files=all") == status_before
    assert git(source, "diff", "--cached", "--name-only") == ""
    tree = git(source, "ls-tree", "-r", "--name-only", snapshot).splitlines()
    assert "nuevo.txt" in tree
    assert "secreto/clave.txt" not in tree
    assert git(source, "show", f"{snapshot}:README.md") == "base\neditado"
    assert git(source, "rev-parse", f"{snapshot}^") == head
    # Sin cambios, la instantánea es HEAD mismo.
    (tmp_path / "otro").mkdir()
    clean = repository(tmp_path / "otro")
    assert snapshot_commit(clean) == git(clean, "rev-parse", "HEAD")


def test_create_worktree_from_snapshot_accepts_dirty_and_detached_sources(
    tmp_path: Path,
) -> None:
    source = repository(tmp_path)
    (source / "local.txt").write_text("sin confirmar\n")
    git(source, "checkout", "--detach")

    info = create_worktree(source, tmp_path / "runtime", "Instantánea", from_snapshot=True)

    worktree = Path(info.worktree)
    assert (worktree / "local.txt").read_text() == "sin confirmar\n"
    assert info.base_commit == git(worktree, "rev-parse", "HEAD")
    assert info.base_branch == ""
    # La carpeta de la persona sigue tal cual: detached y con su archivo suelto.
    assert git(source, "status", "--porcelain=v1") == "?? local.txt"
    assert (source / "local.txt").read_text() == "sin confirmar\n"


def test_apply_to_checkout_leaves_changes_unstaged_and_keeps_the_users_own_edits(
    tmp_path: Path,
) -> None:
    source = repository(tmp_path)
    (source / "propio.txt").write_text("de la persona\n")
    info = create_worktree(source, tmp_path / "runtime", "Aplicar", from_snapshot=True)
    worktree = Path(info.worktree)
    (worktree / "README.md").write_text("base\nhola\n")
    (worktree / "nuevo.py").write_text("print(1)\n")
    commit = commit_worktree(worktree, "feat: hola")
    # Mientras el equipo trabajaba, la persona siguió editando lo suyo.
    (source / "propio.txt").write_text("de la persona, más\n")
    head_before = git(source, "rev-parse", "HEAD")

    assert apply_to_checkout(source, worktree, info.base_commit) == commit

    assert (source / "README.md").read_text() == "base\nhola\n"
    assert (source / "nuevo.py").read_text() == "print(1)\n"
    assert (source / "propio.txt").read_text() == "de la persona, más\n"
    assert git(source, "rev-parse", "HEAD") == head_before
    assert git(source, "diff", "--cached", "--name-only") == ""
    assert git(source, "diff", "--name-only").splitlines() == ["README.md"]
    assert git(source, "ls-files", "--others", "--exclude-standard").splitlines() == [
        "nuevo.py",
        "propio.txt",
    ]
    # Sin diff no hace nada y no falla.
    assert apply_to_checkout(source, worktree, commit) == commit


def test_apply_to_checkout_fails_clearly_when_the_folder_changed_conflictingly(
    tmp_path: Path,
) -> None:
    source = repository(tmp_path)
    info = create_worktree(source, tmp_path / "runtime", "Conflicto", from_snapshot=True)
    worktree = Path(info.worktree)
    (worktree / "README.md").write_text("base\nequipo\n")
    commit_worktree(worktree, "feat: equipo")
    (source / "README.md").write_text("otra cosa\n")

    with pytest.raises(GitWorkflowError, match=r"cambió desde la instantánea.*README\.md"):
        apply_to_checkout(source, worktree, info.base_commit)
    assert (source / "README.md").read_text() == "otra cosa\n"


def test_remove_worktree_can_force_branch_deletion_without_forcing_the_removal(
    tmp_path: Path,
) -> None:
    source = repository(tmp_path)
    info = create_worktree(source, tmp_path / "runtime", "Borrar", from_snapshot=True)
    worktree = Path(info.worktree)
    (worktree / "README.md").write_text("base\nhola\n")
    commit_worktree(worktree, "feat: hola")
    (worktree / "suelto.txt").write_text("sin confirmar\n")

    # La rama no está mergeada (-d fallaría) pero el worktree sucio sigue
    # protegido: -D para la rama no implica --force para el remove.
    with pytest.raises(GitWorkflowError, match="modified or untracked"):
        remove_worktree(source, worktree, info.branch, delete_branch_force=True)
    assert worktree.exists()

    (worktree / "suelto.txt").unlink()
    remove_worktree(source, worktree, info.branch, delete_branch_force=True)
    assert not worktree.exists()
    assert git(source, "branch", "--list", info.branch) == ""


def _plain_folder_with_empty_repo(tmp_path: Path) -> Path:
    # 30/10: adjuntar en Work una carpeta con un `git init` sin commits adentro
    # cortaba todo con "fatal: adding files failed", sin decir por qué.
    folder = tmp_path / "proyecto"
    (folder / "vacio").mkdir(parents=True)
    subprocess.run(["git", "-C", str(folder / "vacio"), "init", "--quiet"], check=True)
    (folder / "vacio" / "nota.txt").write_text("sin commits\n", encoding="utf-8")
    (folder / "app.py").write_text("print('hola')\n", encoding="utf-8")
    return folder


def _files_at(repo: Path, rev: str) -> set[str]:
    out = subprocess.run(
        ["git", "-C", str(repo), "ls-tree", "-r", "--name-only", rev],
        check=True,
        capture_output=True,
        text=True,
    )
    return set(out.stdout.splitlines())


def test_ensure_repository_skips_a_nested_repo_without_commits(tmp_path: Path) -> None:
    folder = _plain_folder_with_empty_repo(tmp_path)

    assert ensure_repository(folder) is True

    assert _files_at(folder, "HEAD") == {"app.py"}
    assert (folder / "vacio" / "nota.txt").exists()


def test_snapshot_commit_skips_a_nested_repo_without_commits(tmp_path: Path) -> None:
    folder = _plain_folder_with_empty_repo(tmp_path)
    ensure_repository(folder)
    (folder / "nuevo.py").write_text("x = 1\n", encoding="utf-8")

    assert _files_at(folder, snapshot_commit(folder)) == {"app.py", "nuevo.py"}


def test_two_nested_repos_without_commits_are_both_skipped(tmp_path: Path) -> None:
    folder = _plain_folder_with_empty_repo(tmp_path)
    (folder / "otro").mkdir()
    subprocess.run(["git", "-C", str(folder / "otro"), "init", "--quiet"], check=True)

    ensure_repository(folder)

    assert _files_at(folder, "HEAD") == {"app.py"}


@pytest.mark.skipif(getattr(os, "geteuid", lambda: 0)() == 0, reason="hace falta un usuario sin privilegios POSIX")
def test_an_unreadable_file_is_named_in_the_error(tmp_path: Path) -> None:
    folder = tmp_path / "proyecto"
    folder.mkdir()
    secreto = folder / "secreto.txt"
    secreto.write_text("x", encoding="utf-8")
    secreto.chmod(0)
    try:
        with pytest.raises(GitWorkflowError, match="secreto.txt"):
            ensure_repository(folder)
    finally:
        secreto.chmod(0o600)


def test_commit_worktree_skips_a_nested_repo_without_commits(tmp_path: Path) -> None:
    folder = _plain_folder_with_empty_repo(tmp_path)
    ensure_repository(folder)
    (folder / "app.py").write_text("print('chau')\n", encoding="utf-8")

    commit_worktree(folder, "cambio")

    assert _files_at(folder, "HEAD") == {"app.py"}
    assert git(folder, "log", "-1", "--format=%s") == "cambio"


def test_branch_name_drops_accents_instead_of_cutting_words(tmp_path: Path) -> None:
    info = create_worktree(repository(tmp_path), tmp_path / "runtime", "Agregá envío en Ñuñoa")
    assert "agrega-envio-en-nunoa-" in info.branch


def _messy(tmp_path: Path, case: str) -> Path:
    """Un repositorio en un estado de los que se ven en la calle."""
    source = repository(tmp_path)
    for name in ("igual.txt", "borrado.txt", "suelto.txt", "tapado.txt"):
        (source / name).write_text(f"{name}\n")
    git(source, "add", ".")
    git(source, "commit", "-m", "varios")
    # Mismo tamaño y mismo instante: si git se fía de la fecha, se pierde el cambio.
    (source / "igual.txt").write_text("IGUAL.txt\n")
    (source / "borrado.txt").unlink()
    git(source, "rm", "--cached", "--quiet", "suelto.txt")
    (source / ".git" / "info" / "exclude").write_text("tapado.txt\nsuelto.txt\nignorado.txt\n")
    (source / "tapado.txt").write_text("tapado y cambiado\n")
    (source / "ignorado.txt").write_text("no va\n")
    (source / "preparado.txt").write_text("preparado\n")
    git(source, "add", "preparado.txt")
    (source / "preparado.txt").write_text("y después cambiado\n")
    if case == "sin mirar":
        git(source, "update-index", "--assume-unchanged", "README.md")
        (source / "README.md").write_text("cambio callado\n")
    elif case == "salteado":
        git(source, "update-index", "--skip-worktree", "README.md")
        (source / "README.md").write_text("cambio salteado\n")
    elif case == "mismo instante":
        # Lo que git no distingue por la fecha: se guardó y se volvió a escribir sin que avance el reloj.
        git(source, "config", "core.trustctime", "false")
        git(source, "config", "core.checkStat", "minimal")
        git(source, "reset", "--quiet", "--hard")
        same = (source / "igual.txt").stat().st_mtime_ns - 10**10
        os.utime(source / "igual.txt", ns=(same, same))
        git(source, "update-index", "--refresh")
        (source / "igual.txt").write_text("IGUAL.txt\n")
        os.utime(source / "igual.txt", ns=(same, same))
        os.utime(source / ".git" / "index", ns=(same, same))
    elif case == "sin índice":
        (source / ".git" / "index").unlink()
    elif case == "conflicto":
        blob = git(source, "rev-parse", "HEAD:README.md")
        entries = "".join(f"100644 {blob} {stage}\tREADME.md\n" for stage in (1, 2, 3))
        git(source, "rm", "--cached", "--quiet", "README.md")
        subprocess.run(["git", "-C", str(source), "update-index", "--index-info"], input=entries, text=True, check=True)
    return source


@pytest.mark.parametrize("case", ["común", "sin mirar", "salteado", "mismo instante", "sin índice", "conflicto"])
def test_la_instantanea_rapida_es_igual_a_releer_todo(tmp_path: Path, monkeypatch, case: str) -> None:
    """28/12: cada mensaje del Editor releía el repositorio entero antes de mostrarse."""
    source = _messy(tmp_path, case)

    fast = git(source, "rev-parse", f"{snapshot_commit(source)}^{{tree}}")
    monkeypatch.setattr(git_workflow, "_seed_index", lambda *_: False)
    whole = git(source, "rev-parse", f"{snapshot_commit(source)}^{{tree}}")

    assert fast == whole


def test_la_instantanea_no_relee_lo_que_no_cambio(tmp_path: Path) -> None:
    source = repository(tmp_path)
    index = tmp_path / "indice"

    assert git_workflow._seed_index(source, index, {"GIT_INDEX_FILE": str(index)}) is True
    # Con la fecha guardada, git no tiene nada por revisar.
    done = subprocess.run(
        ["git", "-C", str(source), "diff-files", "--name-only"],
        env={**os.environ, "GIT_INDEX_FILE": str(index)}, capture_output=True, text=True, check=True,
    )  # fmt: skip
    assert done.stdout == ""


def test_commit_worktree_works_for_someone_who_never_told_git_their_name(tmp_path: Path, monkeypatch) -> None:
    """Una compu nueva: git se niega a hacer el commit y aceptar un cambio fallaba (Windows, 29/12)."""
    folder = tmp_path / "proyecto"
    folder.mkdir()
    git(folder, "init", "-q", "-b", "main")
    (folder / "a.txt").write_text("uno\n")
    nobody = tmp_path / "gitconfig"
    nobody.write_text("[user]\n\tuseConfigOnly = true\n")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(nobody))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    for name in ("GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL"):
        monkeypatch.delenv(name, raising=False)

    commit_worktree(folder, "feat: uno")
    assert git(folder, "log", "-1", "--format=%s|%an") == "feat: uno|Daimon"

    git(folder, "config", "user.name", "Ana")
    git(folder, "config", "user.email", "ana@example.test")
    (folder / "a.txt").write_text("dos\n")
    commit_worktree(folder, "feat: dos")
    assert git(folder, "log", "-1", "--format=%s|%an") == "feat: dos|Ana"
