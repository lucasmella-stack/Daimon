"""El panel Git de una sesión de Código desde el teléfono.

Como el `ScmView` del escritorio, en la copia de la sesión: la rama y lo que le falta subir o traer,
los cambios, el historial, confirmar (commit) y sincronizar (traer sin merge y subir). Siempre
comandos fijos de git con argumentos (`_git` de `git_workflow`, con el idioma fijado en C y tope de
tiempo): nada de lo que manda el teléfono pasa por una shell. Cambiar de rama no está: la copia de la
sesión tiene su rama, y moverla rompería la sesión.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from ..git_workflow import GitWorkflowError, _git, commit_worktree, discover_git_root

#: Lo que se muestra del historial.
LOG_LIMIT = 20
MAX_MESSAGE = 2000
# Sin terminal que pregunte: una clave pedida por git colgaría el pedido hasta el tope de tiempo.
_NO_PROMPT = {"GIT_TERMINAL_PROMPT": "0", "GIT_SSH_COMMAND": "ssh -o BatchMode=yes"}
_FIELD = "\x1f"


def _repo(root: Path) -> Path:
    """La copia, exigiendo que sea la raíz de su repo.

    Si no lo fuera, `git -C` subiría por las carpetas y operaría sobre el repo que la contiene (el de
    la instalación): el mismo error que tuvo `worktree_diff`.
    """
    top = discover_git_root(root)
    if top != root.resolve():
        raise GitWorkflowError("La copia de esta sesión no es un repositorio propio.")
    return top


def _upstream(repo: Path, branch: str) -> dict[str, Any] | None:
    name = _git(repo, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}", check=False)
    if name.returncode != 0:
        return None
    counts = _git(repo, "rev-list", "--left-right", "--count", "@{upstream}...HEAD").stdout.split()
    behind, ahead = (int(counts[0]), int(counts[1])) if len(counts) == 2 else (0, 0)
    return {"name": name.stdout.strip(), "ahead": ahead, "behind": behind}


def _changes(repo: Path) -> list[dict[str, str]]:
    """`git status` en una letra por archivo, como la lista del escritorio (M, A, D, R, ?)."""
    out = _git(repo, "status", "--porcelain=v1", "-z", "--untracked-files=all").stdout
    changes: list[dict[str, str]] = []
    parts = out.split("\0")
    index = 0
    while index < len(parts):
        entry = parts[index]
        index += 1
        if len(entry) < 4:
            continue
        code, path = entry[:2], entry[3:]
        # En un renombre, `-z` pone el nombre viejo en la entrada siguiente: se saltea.
        if "R" in code or "C" in code:
            index += 1
        letter = "?" if code == "??" else (code[0] if code[0] != " " else code[1])
        changes.append({"path": path, "status": letter})
    return changes


def _log(repo: Path) -> list[dict[str, str]]:
    has_head = _git(repo, "rev-parse", "--verify", "HEAD", check=False).returncode == 0
    if not has_head:
        return []
    fmt = _FIELD.join(["%H", "%h", "%s", "%an", "%cI"])
    out = _git(repo, "log", f"-n{LOG_LIMIT}", f"--format={fmt}").stdout
    log: list[dict[str, str]] = []
    for line in out.splitlines():
        fields = line.split(_FIELD)
        if len(fields) == 5:
            log.append(dict(zip(("hash", "short", "subject", "author", "date"), fields, strict=True)))
    return log


def _network(repo: Path, *args: str) -> None:
    """Un `git push`/`pull` con el motivo que sirve: git deja al final «…and the repository exists», que
    no dice nada; el motivo está en la primera línea `fatal:` o `error:`."""
    result = _git(repo, *args, env=_NO_PROMPT, check=False)
    if result.returncode == 0:
        return
    lines = [line.strip() for line in (result.stderr or result.stdout).splitlines() if line.strip()]
    reason = next((line for line in lines if line.startswith(("fatal:", "error:"))), lines[-1] if lines else "")
    raise GitWorkflowError(f"No se pudo {'subir' if args[0] == 'push' else 'traer'}: {reason.removeprefix('fatal: ')}")


def status(root: Path) -> dict[str, Any]:
    """La rama, lo que falta subir o traer, los cambios y los últimos commits de la copia."""
    repo = _repo(root)
    branch = _git(repo, "rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
    return {"branch": branch, "upstream": _upstream(repo, branch), "changes": _changes(repo), "log": _log(repo)}


def commit(root: Path, message: str) -> str:
    """Confirma todo lo de la copia con ese mensaje y devuelve el commit nuevo.

    Raises:
        GitWorkflowError: Mensaje vacío o de más de 2000 caracteres, o nada para confirmar.
    """
    clean = message.strip()
    if not clean:
        raise GitWorkflowError("Escribí un mensaje para el commit.")
    if len(clean) > MAX_MESSAGE:
        raise GitWorkflowError("El mensaje pasa de 2000 caracteres.")
    return commit_worktree(_repo(root), clean)


def sync(root: Path) -> dict[str, Any]:
    """Trae lo nuevo sin merge (`--ff-only`) y sube la rama; sin seguimiento todavía, la publica en
    `origin`. Devuelve el estado después.

    Raises:
        GitWorkflowError: Sin remoto, o la rama se separó del remoto (hay que resolverlo en la PC).
    """
    repo = _repo(root)
    branch = _git(repo, "rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
    if branch == "HEAD":
        raise GitWorkflowError("La copia no está en una rama.")
    if _upstream(repo, branch) is None:
        remotes = _git(repo, "remote").stdout.split()
        if "origin" not in remotes:
            raise GitWorkflowError("Esta copia no tiene remoto: se sube desde la PC.")
        _network(repo, "push", "-u", "origin", branch)
        return status(root)
    # Traer primero, sin merge: si la rama se separó del remoto no se arregla sola, se dice.
    pulled = _git(repo, "pull", "--ff-only", env=_NO_PROMPT, check=False)
    if pulled.returncode != 0:
        if "Not possible to fast-forward" in pulled.stderr or "diverg" in pulled.stderr:
            raise GitWorkflowError("La rama se separó del remoto: resolvelo en la PC.")
        _network(repo, "pull", "--ff-only")
    _network(repo, "push")
    return status(root)
