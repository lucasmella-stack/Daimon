"""Safe Git worktree lifecycle for coding-agent runs.

Agents never write into the user's checkout.  A workflow starts from a clean
Git repository, creates a dedicated branch/worktree under Daimon's runtime
directory, and only reaches the source checkout through an explicit ff-only
merge.  The module is deliberately stdlib-only so the terminal CLI can reuse it.

External folders (chat "Work" mode) use a second, snapshot-based path: the
folder is turned into a repository if it is not one (``ensure_repository``),
the team works on a worktree cut from a snapshot commit of the *current* tree
including uncommitted and untracked files (``snapshot_commit``), and at the end
the team's diff is applied to the person's working tree without committing
(``apply_to_checkout``).  Their branch, index and history are never touched.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
import time
import unicodedata
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path


class GitWorkflowError(RuntimeError):
    """A safe, user-actionable Git workflow failure."""


@dataclass(frozen=True)
class WorktreeInfo:
    source_root: str
    worktree: str
    branch: str
    base_branch: str
    base_commit: str

    def as_dict(self) -> dict[str, str]:
        return asdict(self)


# Git traduce sus mensajes al idioma del sistema. Cualquier lógica o test que
# los mire se vuelve dependiente del locale de la máquina (medido: el mensaje de
# worktree sucio sale en español acá y en inglés en CI). Se fija C para que la
# salida sea la misma en todas partes.
_C_LOCALE = {"LC_ALL": "C", "LANG": "C", "LANGUAGE": "C"}

# Identidad para los commits que Daimon hace en la carpeta de una persona
# (commit inicial e instantáneas). Va por `-c` en cada invocación: nunca se
# escribe en la config del usuario, y así funciona aunque no tenga identidad.
# Se apaga la firma GPG porque una config global con `commit.gpgsign=true`
# haría fallar un commit que la persona nunca pidió firmar.
_DAIMON_IDENTITY = (
    "-c",
    "user.name=Daimon",
    "-c",
    "user.email=daimon@localhost",
    "-c",
    "commit.gpgsign=false",
)
#: Toda rama de trabajo que corta Daimon empieza así: es lo que distingue las suyas de las de la persona.
WORKTREE_BRANCH_PREFIX = "daimon/"
INITIAL_COMMIT_MESSAGE = "daimon: estado inicial de la carpeta"
SNAPSHOT_COMMIT_MESSAGE = "daimon: instantánea de la carpeta antes del equipo"

# Los diffs que Daimon devuelve o aplica se leen por sus prefijos `a/` y `b/`.
# Se fijan en cada invocación para no depender de `diff.mnemonicPrefix` del
# usuario, que haría que git emitiera `i/`, `w/`, `c/` o `1/`, `2/`.
_DIFF_PREFIXES = ("--src-prefix=a/", "--dst-prefix=b/")

# Set conservador que va a `.git/info/exclude` (privado del repo) al
# inicializar una carpeta suelta. No se toca el `.gitignore` de la persona.
DEFAULT_EXCLUDES = (
    "node_modules/",
    ".venv/",
    "venv/",
    "__pycache__/",
    ".DS_Store",
    "dist/",
    "build/",
    ".daimon/",
)


def _git(
    cwd: Path,
    *args: str,
    check: bool = True,
    env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(
        ["git", "-C", str(cwd), *args],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
        env={**os.environ, **_C_LOCALE, **(env or {})},
    )
    if check and result.returncode != 0:
        detail = (result.stderr or result.stdout).strip().splitlines()
        raise GitWorkflowError(detail[-1] if detail else f"git {' '.join(args)} falló")
    return result


_EMPTY_NESTED_REPO = re.compile(r"error: '(.+?)/?' does not have a commit checked out")


def _stage_all(
    repo: Path,
    *git_options: str,
    env: dict[str, str] | None = None,
) -> None:
    """``git add -A`` que no se corta por un repositorio anidado sin commits.

    Git no puede registrar un ``git init`` vacío dentro de la carpeta y aborta todo con
    "adding files failed". Esa carpeta no tiene historia que preservar: queda en disco y
    afuera del commit. Cualquier otro fallo (un archivo sin permiso) se informa completo:
    la última línea de Git no dice cuál archivo fue.
    """
    skipped: list[str] = []
    while True:
        pathspec = ["--", ".", *(f":(exclude){path}" for path in skipped)] if skipped else []
        result = _git(repo, *git_options, "add", "-A", *pathspec, check=False, env=env)
        if result.returncode == 0:
            return
        found = [p for p in _EMPTY_NESTED_REPO.findall(result.stderr) if p not in skipped]
        if not found:
            errors = [line for line in result.stderr.splitlines() if line.startswith("error:")]
            detail = " · ".join(errors) or result.stderr.strip() or "git add falló"
            raise GitWorkflowError(f"No se pudieron agregar los archivos: {detail}")
        skipped.extend(found)


def _git_bytes(
    cwd: Path, *args: str, stdin: bytes | None = None, check: bool = True
) -> subprocess.CompletedProcess[bytes]:
    """Como ``_git`` pero en bytes: los parches pueden traer contenido no UTF-8."""
    result = subprocess.run(
        ["git", "-C", str(cwd), *args],
        capture_output=True,
        input=stdin,
        timeout=120,
        check=False,
        env={**os.environ, **_C_LOCALE},
    )
    if check and result.returncode != 0:
        detail = (result.stderr or result.stdout).decode("utf-8", "replace").strip()
        lines = detail.splitlines()
        raise GitWorkflowError(lines[-1] if lines else f"git {' '.join(args)} falló")
    return result


def discover_git_root(workspace: Path) -> Path:
    """Resolve the repository owning ``workspace`` or fail explicitly."""
    resolved = workspace.resolve()
    if not resolved.is_dir():
        raise GitWorkflowError(f"El workspace no existe: {resolved}")
    result = _git(resolved, "rev-parse", "--show-toplevel", check=False)
    if result.returncode != 0:
        raise GitWorkflowError("El workspace no es un repositorio Git; no es seguro ejecutar agentes que escriben.")
    return Path(result.stdout.strip()).resolve()


def _has_head(repo: Path) -> bool:
    return _git(repo, "rev-parse", "--verify", "--quiet", "HEAD", check=False).returncode == 0


def ensure_repository(folder: Path) -> bool:
    """Make ``folder`` usable by the snapshot workflow; return True if it was initialized.

    A folder without a repository gets ``git init -b main``, a conservative
    ``.git/info/exclude`` and an initial commit of its current content.  A
    repository without commits only gets the initial commit.  An existing
    repository with history is left exactly as it is (idempotent).
    """
    resolved = folder.resolve()
    if not resolved.is_dir():
        raise GitWorkflowError(f"La carpeta no existe: {resolved}")
    initialized = False
    top = _git(resolved, "rev-parse", "--show-toplevel", check=False)
    if top.returncode != 0:
        _git(resolved, "init", "--quiet", "-b", "main")
        repo = resolved
        initialized = True
        exclude = repo / ".git" / "info" / "exclude"
        exclude.parent.mkdir(parents=True, exist_ok=True)
        existing = exclude.read_text(encoding="utf-8") if exclude.exists() else ""
        missing = [rule for rule in DEFAULT_EXCLUDES if rule not in existing.splitlines()]
        if missing:
            prefix = "" if not existing or existing.endswith("\n") else "\n"
            exclude.write_text(
                existing + prefix + "# daimon: excluidos por default\n" + "".join(f"{rule}\n" for rule in missing),
                encoding="utf-8",
            )
    else:
        repo = Path(top.stdout.strip()).resolve()
    if not _has_head(repo):
        _stage_all(repo, *_DAIMON_IDENTITY)
        _git(
            repo,
            *_DAIMON_IDENTITY,
            "commit",
            "--quiet",
            "--allow-empty",
            "--no-verify",
            "-m",
            INITIAL_COMMIT_MESSAGE,
        )
    return initialized


def _seed_index(root: Path, index: Path, env: dict[str, str]) -> bool:
    """El árbol de HEAD con las fechas que la persona ya tiene en su índice: git relee sólo lo que cambió.

    Desde un índice vacío releía el repositorio entero en cada mensaje del Editor (28/12: 1,1 s con 3500
    archivos). `False` si hay que hacerlo así: sin índice, o con un conflicto a medio resolver.
    """
    own = Path(_git(root, "rev-parse", "--path-format=absolute", "--git-path", "index").stdout.strip())
    if not own.is_file():
        return False
    # Con su fecha (`copy2`): git la usa para desconfiar de lo que cambió en el mismo instante.
    shutil.copy2(own, index)
    if _git(root, "read-tree", "-m", "HEAD", env=env, check=False).returncode == 0:
        return True
    index.unlink(missing_ok=True)
    return False


def snapshot_commit(repo: Path) -> str:
    """Commit object of the current working tree (untracked included), touching nothing.

    Uses a throwaway index via ``GIT_INDEX_FILE`` so neither the person's index
    nor their working tree nor their branch move.  Excludes (``.gitignore`` and
    ``.git/info/exclude``) are honoured.  If the tree equals HEAD's tree, HEAD
    itself is returned and no object is written.
    """
    root = discover_git_root(repo)
    if not _has_head(root):
        raise GitWorkflowError("La carpeta es un repositorio sin commits; inicializalo primero.")
    head = _git(root, "rev-parse", "HEAD").stdout.strip()
    head_tree = _git(root, "rev-parse", "HEAD^{tree}").stdout.strip()
    with tempfile.TemporaryDirectory(prefix="daimon-index-") as tmp:
        env = {"GIT_INDEX_FILE": str(Path(tmp) / "index")}
        # Se parte del árbol de HEAD (y no de un índice vacío) para que los
        # archivos rastreados sigan rastreados aunque un exclude los tape, y
        # para que un borrado en el árbol quede reflejado en la instantánea.
        if not _seed_index(root, Path(env["GIT_INDEX_FILE"]), env):
            _git(root, "read-tree", "HEAD", env=env)
        _stage_all(root, env=env)
        tree = _git(root, "write-tree", env=env).stdout.strip()
    if tree == head_tree:
        return head
    return _git(
        root,
        *_DAIMON_IDENTITY,
        "commit-tree",
        tree,
        "-p",
        head,
        "-m",
        SNAPSHOT_COMMIT_MESSAGE,
    ).stdout.strip()


def require_clean_checkout(repo: Path) -> None:
    status = _git(repo, "status", "--porcelain=v1", "--untracked-files=all").stdout
    if status.strip():
        # Nombrar los archivos, no solo el síntoma: con el mensaje genérico
        # había que ir a una terminal a correr `git status` para saber qué
        # frenaba al equipo — y a veces era un solo archivo suelto y olvidado.
        entries = [line[3:].strip() for line in status.splitlines() if line.strip()]
        listed = ", ".join(entries[:5])
        if len(entries) > 5:
            listed += f" y {len(entries) - 5} más"
        raise GitWorkflowError(
            f"El repositorio tiene cambios locales sin confirmar ({listed}). "
            "Confirmalos, guardalos o descartalos antes de crear el equipo."
        )


def _slug(value: str) -> str:
    # «envío» → «envio»: sin sacar la tilde, la rama quedaba «env-o».
    plain = unicodedata.normalize("NFKD", value.lower()).encode("ascii", "ignore").decode()
    clean = re.sub(r"[^a-z0-9]+", "-", plain).strip("-")
    return (clean or "task")[:36].strip("-")


def create_worktree(source: Path, runtime_root: Path, objective: str, *, from_snapshot: bool = False) -> WorktreeInfo:
    """Create an isolated worktree and return durable metadata.

    Default: the source must be a clean checkout on a branch, and the worktree
    starts at HEAD (the branch is later merged ff-only).  ``from_snapshot``:
    the source may be dirty or detached; the worktree starts at a snapshot of
    its current working tree and ``base_branch`` may be empty.
    """
    repo = discover_git_root(source)
    if not from_snapshot:
        require_clean_checkout(repo)
    runtime = runtime_root.resolve()
    runtime.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime())
    suffix = uuid.uuid4().hex[:8]
    branch = f"{WORKTREE_BRANCH_PREFIX}{_slug(objective)}-{stamp}-{suffix}"
    target = runtime / branch.replace("/", "-")
    if target.exists():
        raise GitWorkflowError(f"El worktree ya existe: {target}")
    base_commit = snapshot_commit(repo) if from_snapshot else _git(repo, "rev-parse", "HEAD").stdout.strip()
    base_branch = _git(repo, "symbolic-ref", "--quiet", "--short", "HEAD", check=False).stdout.strip()
    if not base_branch and not from_snapshot:
        raise GitWorkflowError("El checkout fuente está en detached HEAD; elegí una rama antes de continuar.")
    # Con varios hilos escribe la copia en la mitad del tiempo.
    _git(repo, "-c", "checkout.workers=4", "worktree", "add", "-b", branch, str(target), base_commit)
    return WorktreeInfo(
        source_root=str(repo),
        worktree=str(target),
        branch=branch,
        base_branch=base_branch,
        base_commit=base_commit,
    )


#: Dónde queda, dentro de la copia, el hilo entero de la sesión (`write_thread_file`).
THREAD_FILE = ".daimon/hilo.md"


def write_thread_file(worktree: Path, text: str) -> str:
    """Deja el hilo de la sesión dentro de la copia, donde cualquier modelo lo lee con sus herramientas.

    Para git no existe: la carpeta `.daimon/` va a `info/exclude` del repositorio (privado, compartido
    por todas sus copias; el `.gitignore` de la persona no se toca), así que no es un cambio sin
    guardar, no entra al diff ni al commit y no impide soltar la copia.

    Returns:
        La ruta del archivo, relativa a la copia.
    """
    common = Path(_git(worktree, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip())
    exclude = common / "info" / "exclude"
    rule = f"/{THREAD_FILE.split('/', 1)[0]}/"
    current = exclude.read_text(encoding="utf-8") if exclude.exists() else ""
    if rule not in current.splitlines():
        exclude.parent.mkdir(parents=True, exist_ok=True)
        exclude.write_text(
            current + ("" if not current or current.endswith("\n") else "\n") + rule + "\n", encoding="utf-8"
        )
    target = worktree / THREAD_FILE
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")
    return THREAD_FILE


def worktree_status(worktree: Path) -> str:
    return _git(worktree, "status", "--short", "--branch").stdout.rstrip()


def worktree_untouched(worktree: Path, base_commit: str) -> bool:
    """¿La copia está igual que cuando se cortó? Sin commits propios ni cambios sin commitear.

    Lo ignorado (cachés, `node_modules`) no cuenta: no es trabajo de nadie.
    """
    if _git(worktree, "status", "--porcelain").stdout.strip():
        return False
    return _git(worktree, "rev-parse", "HEAD").stdout.strip() == base_commit


def is_dead_copy(path: Path) -> bool:
    """¿Es el resto de una copia que git ya no conoce? Sin `.git`, o con un `.git` que apunta a nada."""
    marker = path / ".git"
    if not marker.exists():
        return True
    if marker.is_dir():
        return False
    try:
        target = marker.read_text(encoding="utf-8").strip().removeprefix("gitdir:").strip()
    except OSError:
        return False
    return not Path(target).exists()


def release_unowned_worktree(worktree: Path) -> bool:
    """Quita una copia que ninguna sesión reclama, sólo si no guarda trabajo propio.

    Sin cambios sin commitear y con su último commit también en otra rama: no hay nada que perder.
    """
    if _git(worktree, "status", "--porcelain").stdout.strip():
        return False
    branch = _git(worktree, "rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
    # Sólo las ramas que cortó Daimon: en una carpeta de la persona el repo es el suyo, y una
    # copia parada en otra rama no es nuestra para borrar.
    if not branch.startswith(WORKTREE_BRANCH_PREFIX):
        return False
    holders = _git(
        worktree, "for-each-ref", "--contains", "HEAD", "--format=%(refname:short)", "refs/heads", "refs/remotes"
    ).stdout.split()
    if not [name for name in holders if name != branch]:
        return False
    common = Path(_git(worktree, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip())
    repo = common.parent
    _git(repo, "worktree", "remove", str(worktree.resolve()))
    if branch and branch != "HEAD":
        _git(repo, "branch", "-D", branch, check=False)
    if worktree.exists():
        shutil.rmtree(worktree)
    return True


def worktree_diff(worktree: Path, base_commit: str, *, max_bytes: int = 2_000_000) -> str:
    """Return committed + working changes, including a readable untracked summary."""
    repo = discover_git_root(worktree)
    committed = _git(repo, "diff", *_DIFF_PREFIXES, "--no-ext-diff", "--binary", f"{base_commit}..HEAD").stdout
    working = _git(repo, "diff", *_DIFF_PREFIXES, "--no-ext-diff", "--binary", "HEAD").stdout
    untracked = _git(repo, "ls-files", "--others", "--exclude-standard").stdout.splitlines()
    sections = [part for part in (committed, working) if part.strip()]
    for name in untracked:
        candidate = (repo / name).resolve()
        if not candidate.is_relative_to(repo) or not candidate.is_file():
            continue
        # `--no-index` usa el argumento tal cual como nombre en la cabecera del
        # diff: si le pasamos la ruta absoluta de `candidate`, el resultado dice
        # "+++ b/<ruta absoluta>" en vez de "+++ b/<name>". Le pasamos `name`
        # (la ruta relativa que ya nos dio `git ls-files --others`) para que las
        # secciones de archivos nuevos usen el mismo formato que las trackeadas;
        # `candidate` sigue existiendo solo para la guarda de seguridad de arriba.
        untracked_diff = _git(
            repo,
            "diff",
            *_DIFF_PREFIXES,
            "--no-index",
            "--binary",
            "--",
            "/dev/null",
            name,
            check=False,
        )
        if untracked_diff.returncode not in {0, 1}:
            raise GitWorkflowError(f"No se pudo inspeccionar el archivo nuevo {name}.")
        if untracked_diff.stdout.strip():
            sections.append(untracked_diff.stdout)
    output = "\n".join(sections) or "Sin cambios."
    encoded = output.encode("utf-8", errors="replace")
    if len(encoded) > max_bytes:
        output = encoded[:max_bytes].decode("utf-8", errors="replace") + "\n… diff truncado …"
    return output


def commit_worktree(worktree: Path, message: str) -> str:
    repo = discover_git_root(worktree)
    _stage_all(repo)
    staged = _git(repo, "diff", "--cached", "--quiet", check=False)
    if staged.returncode == 0:
        raise GitWorkflowError("No hay cambios para confirmar.")
    if staged.returncode not in {0, 1}:
        raise GitWorkflowError("No se pudo inspeccionar el staging de Git.")
    # El commit es de la persona; si nunca le dijo a git quién es, git se niega y va con la de Daimon.
    known = _git(repo, "var", "GIT_COMMITTER_IDENT", check=False).returncode == 0
    _git(repo, *(() if known else _DAIMON_IDENTITY), "commit", "-m", message)
    return _git(repo, "rev-parse", "HEAD").stdout.strip()


def commit_or_reuse_worktree(worktree: Path, base_commit: str, message: str) -> str:
    """Commit current changes or reuse a prior workflow commit after a partial retry."""
    repo = discover_git_root(worktree)
    dirty = bool(_git(repo, "status", "--porcelain=v1", "--untracked-files=all").stdout)
    if dirty:
        return commit_worktree(repo, message)
    head = _git(repo, "rev-parse", "HEAD").stdout.strip()
    if head == base_commit:
        raise GitWorkflowError("No hay cambios para confirmar.")
    return head


def merge_ff_only(source: Path, branch: str, base_branch: str) -> str:
    repo = discover_git_root(source)
    require_clean_checkout(repo)
    current = _git(repo, "symbolic-ref", "--quiet", "--short", "HEAD", check=False).stdout.strip()
    if current != base_branch:
        raise GitWorkflowError(f"El checkout fuente está en {current or 'detached HEAD'}, no en {base_branch}.")
    _git(repo, "merge", "--ff-only", branch)
    return _git(repo, "rev-parse", "HEAD").stdout.strip()


def apply_to_checkout(source: Path, worktree: Path, base_commit: str) -> str:
    """Apply the worktree's committed changes since ``base_commit`` to the source tree.

    The patch lands in the person's working tree only (no ``--index``, no
    commit): they review and commit it themselves.  ``git apply --check`` runs
    first so a folder that drifted since the snapshot fails cleanly instead of
    half-applied.  Returns the worktree HEAD that was applied.
    """
    repo = discover_git_root(source)
    tree = discover_git_root(worktree)
    head = _git(tree, "rev-parse", "HEAD").stdout.strip()
    patch = _git_bytes(tree, "diff", *_DIFF_PREFIXES, "--no-ext-diff", "--binary", base_commit, "HEAD").stdout
    if not patch.strip():
        return head
    check = _git_bytes(repo, "apply", "--check", "-", stdin=patch, check=False)
    if check.returncode != 0:
        stderr = check.stderr.decode("utf-8", "replace")
        files = sorted(
            {name.strip() for name in re.findall(r"^error: (?:patch failed: )?(.+?):", stderr, flags=re.MULTILINE)}
        )
        listed = ", ".join(files[:5]) + (f" y {len(files) - 5} más" if len(files) > 5 else "")
        raise GitWorkflowError(
            "La carpeta cambió desde la instantánea y los cambios del equipo no "
            f"aplican limpio ({listed or 'ver detalle de git'}). "
            "Revisá el diff y aplicalo a mano."
        )
    _git_bytes(repo, "apply", "-", stdin=patch)
    return head


def remove_worktree(
    source: Path,
    worktree: Path,
    branch: str,
    *,
    force: bool = False,
    delete_branch_force: bool | None = None,
) -> None:
    """Remove the worktree and its branch.

    ``force`` also discards uncommitted changes in the worktree.  In snapshot
    mode the branch is never merged, so ``branch -d`` would refuse: pass
    ``delete_branch_force=True`` to use ``-D`` without forcing the removal.
    """
    repo = discover_git_root(source)
    args = ["worktree", "remove"]
    if force:
        args.append("--force")
    args.append(str(worktree.resolve()))
    _git(repo, *args)
    branch_force = force if delete_branch_force is None else delete_branch_force
    _git(repo, "branch", "-D" if branch_force else "-d", branch)
    if worktree.exists():
        shutil.rmtree(worktree)
