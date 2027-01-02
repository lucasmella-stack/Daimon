"""Real system scans that turn into actionable proposals.

Unlike the old proactive flow (the model imagined a task), these inspect the
actual machine: temp/junk on disk, git repos with pending work, low disk, and
stale drivers. Each scanner is best-effort and never raises — a failed scan
just yields no proposals. Whether a proposal may be *executed* (vs only shown)
is decided by the client from the user's per-type settings; the backend just
reports whether an action exists.

Scanners are intentionally read-only here; execution is a separate, explicit
endpoint so nothing touches the system without the user opting in per type.
"""

from __future__ import annotations

import logging
import os
import shutil
import stat
import subprocess
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger(__name__)

PROPOSAL_TYPES = ("cleanup", "repos", "system", "drivers")

_IS_WINDOWS = os.name == "nt"
_JUNK_MIN_AGE_DAYS = 7
_LOW_DISK_FREE_GB = 15.0


@dataclass
class Proposal:
    """One actionable suggestion grounded in a real scan."""

    type: str
    title: str
    description: str
    evidence: str
    # A shell command that would carry it out, or None if it's only advisory.
    action: str | None = None

    def to_dict(self) -> dict:
        return {
            "type": self.type,
            "title": self.title,
            "description": self.description,
            "evidence": self.evidence,
            "executable": self.action is not None,
            "action": self.action,
        }


def _human_size(num_bytes: int) -> str:
    size = float(num_bytes)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if size < 1024 or unit == "TB":
            return f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} TB"


@dataclass(frozen=True)
class _CleanupRoot:
    """Una carpeta que se puede limpiar, y desde cuántos días un archivo ahí es basura."""

    path: Path
    min_age_days: int


#: Cachés que se rearman solas y cuyos archivos no dependen unos de otros: borrar uno viejo sólo
#: cuesta volver a bajarlo o a dibujarlo. Las cachés con índice propio (uv, npm, pnpm), los modelos
#: (huggingface, torch) y el navegador de Daimon (ms-playwright) quedan afuera a propósito: borrar
#: archivos sueltos ahí las deja inconsistentes o cuesta gigas de descarga.
_SAFE_CACHE_DIRS = ("thumbnails", "pip")
_CACHE_MIN_AGE_DAYS = 30


def _cleanup_roots() -> list[_CleanupRoot]:
    """Las carpetas de temporales del sistema y, fuera de Windows, las cachés seguras.

    Nunca sale de esta lista fija: el cliente no manda rutas. En Windows son `%TEMP%` y `%TMP%`;
    en Linux y macOS esas variables casi nunca existen (el escaneo no encontraba nada, 22/11), así
    que se miran `$TMPDIR`, `/tmp`, `/var/tmp` y las cachés de `_SAFE_CACHE_DIRS`.
    """
    candidates: list[_CleanupRoot] = []
    for env in ("TEMP", "TMP", "TMPDIR"):
        value = os.environ.get(env)
        if value:
            candidates.append(_CleanupRoot(Path(value), _JUNK_MIN_AGE_DAYS))
    if not _IS_WINDOWS:
        candidates += [_CleanupRoot(Path(name), _JUNK_MIN_AGE_DAYS) for name in ("/tmp", "/var/tmp")]
        cache_home = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
        candidates += [_CleanupRoot(cache_home / name, _CACHE_MIN_AGE_DAYS) for name in _SAFE_CACHE_DIRS]

    found: list[_CleanupRoot] = []
    seen: set[Path] = set()
    for root in candidates:
        try:
            directory = root.path.resolve()
        except OSError:
            logger.warning("propuestas: no se pudo mirar la carpeta %s", root.path, exc_info=True)
            continue
        if directory in seen or not directory.is_dir():
            continue
        seen.add(directory)
        found.append(_CleanupRoot(directory, root.min_age_days))
    return found


def _stale_files(root: _CleanupRoot, now: float) -> Iterator[tuple[Path, int]]:
    """Los archivos de `root` que son basura, con su tamaño. Lo cuenta el escaneo y lo borra la limpieza.

    Sólo archivos comunes, propios y más viejos que el umbral de la carpeta: ni enlaces, ni
    carpetas, ni sockets, ni lo de otro usuario (en `/tmp` conviven todos). No sigue enlaces.
    """
    cutoff = now - root.min_age_days * 86400
    own_uid = os.getuid() if hasattr(os, "getuid") else None
    try:
        walker = os.walk(root.path, followlinks=False)
        for dirpath, _dirs, files in walker:
            for name in files:
                file_path = Path(dirpath) / name
                try:
                    info = file_path.lstat()
                except OSError:
                    continue  # en una carpeta temporal los archivos se van solos entre que se listan y se miran
                if not stat.S_ISREG(info.st_mode) or info.st_mtime > cutoff:
                    continue
                if own_uid is not None and info.st_uid != own_uid:
                    continue
                yield file_path, info.st_size
    except OSError:
        return


# ── scanners ─────────────────────────────────────────────────────────────────
def scan_cleanup() -> list[Proposal]:
    """Stale files in the OS temp dirs (and safe caches) that can be cleared."""
    now = time.time()
    total = 0
    count = 0
    touched: list[str] = []
    for root in _cleanup_roots():
        size = 0
        files = 0
        for _path, file_size in _stale_files(root, now):
            size += file_size
            files += 1
        if files:
            touched.append(str(root.path))
        total += size
        count += files
    if total < 50 * 1024 * 1024:  # under 50 MB isn't worth a proposal
        return []
    where = ", ".join(touched)
    return [
        Proposal(
            type="cleanup",
            title=f"Liberar {_human_size(total)} de archivos temporales",
            description=(
                f"Hay {count} archivos viejos ({_human_size(total)}) en {where}: temporales de más de "
                f"{_JUNK_MIN_AGE_DAYS} días y caché de más de {_CACHE_MIN_AGE_DAYS}. Borrarlos es seguro."
            ),
            evidence=f"{count} archivos · {_human_size(total)} en {where}",
            # Lo que se ejecuta es `execute_cleanup`, nunca un comando: esto sólo marca que hay acción.
            action="execute_cleanup",
        )
    ]


def execute_cleanup() -> dict[str, int | str]:
    """Delete only the stale regular files `scan_cleanup` counted.

    Never receives a path or command from the client: the folders are the fixed
    list of `_cleanup_roots`. Newer files, symlinks, directories, other users'
    files and locked files are left untouched. It is the sole proposal action
    that can run locally.
    """
    now = time.time()
    deleted_files = 0
    freed_bytes = 0

    for root in _cleanup_roots():
        for file_path, size in _stale_files(root, now):
            try:
                file_path.unlink()
            except OSError:
                # Active files and files claimed by another app are normal
                # in temp directories; leave them in place without failing
                # the whole user-confirmed cleanup.
                continue
            deleted_files += 1
            freed_bytes += size

    return {
        "type": "cleanup",
        "deleted_files": deleted_files,
        "freed_bytes": freed_bytes,
        "summary": f"Se eliminaron {deleted_files} archivos temporales y se liberaron {_human_size(freed_bytes)}.",
    }


def _run_git(repo: Path, args: list[str]) -> str | None:
    try:
        out = subprocess.run(
            ["git", *args],
            cwd=repo,
            capture_output=True,
            timeout=10,
        )
        return out.stdout.decode("utf-8", "replace") if out.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired):
        logger.warning("propuestas: no corrió git en %s", repo, exc_info=True)
        return None


def _git_repos(base: Path, max_depth: int = 2) -> list[Path]:
    """Find git repos under base up to max_depth, skipping heavy dirs."""
    repos: list[Path] = []
    skip = {"node_modules", ".venv", "dist", "build", "__pycache__", ".git"}
    base = base.resolve()

    def walk(d: Path, depth: int) -> None:
        if depth > max_depth:
            return
        try:
            entries = list(d.iterdir())
        except OSError:
            return
        if any(e.name == ".git" for e in entries):
            repos.append(d)
            return  # don't descend into a repo
        for e in entries:
            if e.is_dir() and e.name not in skip and not e.name.startswith("."):
                walk(e, depth + 1)

    walk(base, 0)
    return repos


def scan_repos(repo_bases: list[Path]) -> list[Proposal]:
    """Repos with uncommitted work — concrete, local, safe to surface."""
    proposals: list[Proposal] = []
    seen: set[Path] = set()
    for base in repo_bases:
        for repo in _git_repos(base):
            if repo in seen:
                continue
            seen.add(repo)
            status = _run_git(repo, ["status", "--porcelain"])
            if not status:
                continue
            changed = [ln for ln in status.splitlines() if ln.strip()]
            if len(changed) < 1:
                continue
            name = repo.name
            uno = len(changed) == 1
            proposals.append(
                Proposal(
                    type="repos",
                    title=f"{name}: {len(changed)} {'cambio' if uno else 'cambios'} sin commitear",
                    description=(
                        f"El repo {name} tiene "
                        f"{'1 archivo modificado' if uno else f'{len(changed)} archivos modificados'} o sin "
                        "seguimiento. ¿Querés que revisemos los cambios y armemos un commit?"
                    ),
                    evidence=f"{repo} · {len(changed)} {'archivo' if uno else 'archivos'} en git status",
                    action=None,  # advisory: opening a commit flow is a chat action
                )
            )
    return proposals[:5]


def scan_system() -> list[Proposal]:
    """Low free disk on the system drive."""
    proposals: list[Proposal] = []
    drive = Path(os.environ.get("SYSTEMDRIVE", "C:") + "\\") if _IS_WINDOWS else Path("/")
    try:
        usage = shutil.disk_usage(drive)
        free_gb = usage.free / (1024**3)
        if free_gb < _LOW_DISK_FREE_GB:
            proposals.append(
                Proposal(
                    type="system",
                    title=f"Poco espacio libre: {free_gb:.1f} GB",
                    description=(
                        f"Al disco {drive} le quedan {free_gb:.1f} GB libres de "
                        f"{usage.total / (1024**3):.0f} GB. Conviene liberar espacio."
                    ),
                    evidence=f"{free_gb:.1f} GB libres en {drive}",
                    action=None,
                )
            )
    except OSError:
        logger.warning("propuestas: no se pudo mirar cuánto queda libre en el disco", exc_info=True)
    return proposals


def scan_drivers() -> list[Proposal]:
    """Third-party drivers present (Windows). Advisory only — driver updates
    are risky, so we never auto-execute; we just point at what to review."""
    if not _IS_WINDOWS:
        return []
    try:
        out = subprocess.run(
            ["pnputil", "/enum-drivers"],
            capture_output=True,
            timeout=20,
        )
        text = out.stdout.decode("utf-8", "replace") if out.returncode == 0 else ""
    except (OSError, subprocess.TimeoutExpired):
        logger.warning("propuestas: no se pudo leer la lista de controladores", exc_info=True)
        return []
    # Count third-party (oemNN.inf) published drivers as a rough signal.
    oem = sum(1 for ln in text.splitlines() if ln.strip().lower().startswith("published name"))
    if oem < 1:
        return []
    return [
        Proposal(
            type="drivers",
            title=f"Revisar {oem} drivers de terceros",
            description=(
                f"El sistema tiene {oem} drivers de terceros instalados. Puedo listártelos "
                "para que revises si alguno conviene actualizar (la actualización la hacés vos)."
            ),
            evidence=f"{oem} drivers OEM vía pnputil /enum-drivers",
            action=None,
        )
    ]


_SCANNERS: dict[str, Callable[[], list[Proposal]]] = {
    "cleanup": scan_cleanup,
    "system": scan_system,
    "drivers": scan_drivers,
}


def scan_proposals(types: list[str], repo_bases: list[Path] | None = None) -> list[Proposal]:
    """Run the enabled scanners and return grounded proposals."""
    out: list[Proposal] = []
    for t in types:
        if t == "repos":
            out.extend(scan_repos(repo_bases or []))
        elif t in _SCANNERS:
            out.extend(_SCANNERS[t]())
    return out
