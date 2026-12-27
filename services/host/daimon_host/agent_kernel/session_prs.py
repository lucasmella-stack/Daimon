"""La PR de cada sesión de Código, para el ícono de adelante de su título (7/11/2026).

Daimon no sube ramas ni abre PRs: las abre Lucas (o Claude) desde la rama de una corrida o desde
la carpeta de la sesión. Acá sólo se pregunta a GitHub, con ``gh``, si esa rama tiene una.

La lista de sesiones se pide seguido (cada pocos segundos), así que nunca espera a GitHub:
devuelve lo que hay en la caché y, si está vencido, lo refresca en segundo plano. Sin ``gh``, sin
remoto o sin red, simplemente no hay PR.
"""

from __future__ import annotations

import json
import logging
import shutil
import subprocess
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

# Las ramas de base nunca son "la PR de una sesión": `--head main` traería la de otro fork.
_BASE_BRANCHES = frozenset({"main", "master", "trunk", "develop"})
# Cuánto vale lo que se sabe. Una PR abierta cambia (se aprueba, se mergea); una mergeada ya no.
_TTL_OPEN = 120.0
_TTL_NONE = 300.0
_TTL_DONE = 1800.0
_GH_TIMEOUT = 15.0

PrInfo = dict[str, Any]
Runner = Callable[[list[str], Path], str | None]


def _run(cmd: list[str], cwd: Path) -> str | None:
    try:
        done = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=_GH_TIMEOUT, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return done.stdout if done.returncode == 0 else None


def parse_gh_pr(stdout: str) -> PrInfo | None:
    """De la salida de ``gh pr list --json number,state,isDraft,url`` a ``{number, state, url}``.

    ``state``: ``open``, ``draft`` o ``merged``. Una cerrada sin mergear no se muestra.
    """
    try:
        items = json.loads(stdout or "[]")
    except json.JSONDecodeError:
        return None
    if not isinstance(items, list) or not items or not isinstance(items[0], dict):
        return None
    item = items[0]
    raw = str(item.get("state", "")).upper()
    if raw == "MERGED":
        state = "merged"
    elif raw == "OPEN":
        state = "draft" if item.get("isDraft") else "open"
    else:
        return None
    number = item.get("number")
    if not isinstance(number, int):
        return None
    return {"number": number, "state": state, "url": str(item.get("url", ""))}


def session_branch(session: dict[str, Any], run_git: Runner = _run) -> tuple[Path, str] | None:
    """El repo y la rama de una sesión: la de su corrida (`metadata.git`) o la de su carpeta."""
    metadata = session.get("metadata") or {}
    git = metadata.get("git") if isinstance(metadata, dict) else None
    if isinstance(git, dict) and git.get("branch") and git.get("source_root"):
        repo, branch = Path(str(git["source_root"])), str(git["branch"])
    else:
        workspace = str(session.get("workspace") or "")
        if not workspace or not Path(workspace).is_dir():
            return None
        out = run_git(["git", "branch", "--show-current"], Path(workspace))
        repo, branch = Path(workspace), (out or "").strip()
    if not branch or branch in _BASE_BRANCHES or not repo.is_dir():
        return None
    return repo, branch


class SessionPrLookup:
    """Caché de ``(repo, rama) -> PR`` que se refresca de a una consulta por vez, afuera del pedido."""

    def __init__(self, runner: Runner = _run, *, clock: Callable[[], float] = time.monotonic) -> None:
        self._runner = runner
        self._clock = clock
        self._gh = shutil.which("gh") if runner is _run else "gh"
        self._cache: dict[tuple[str, str], tuple[PrInfo | None, float]] = {}
        # La rama de una carpeta también se cachea: es un proceso por sesión en cada sondeo.
        self._branches: dict[str, tuple[tuple[Path, str] | None, float]] = {}
        self._pending: set[tuple[str, str]] = set()
        self._lock = threading.Lock()
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="session-prs")

    def _branch_of(self, session: dict[str, Any]) -> tuple[Path, str] | None:
        key = f"{session.get('id')}"
        now = self._clock()
        with self._lock:
            hit = self._branches.get(key)
            if hit and hit[1] > now:
                return hit[0]
        found = session_branch(session, self._runner)
        with self._lock:
            self._branches[key] = (found, now + 60.0)
        return found

    def _refresh(self, key: tuple[str, str]) -> None:
        repo, branch = key
        cmd = [
            str(self._gh),
            "pr",
            "list",
            "--head",
            branch,
            "--state",
            "all",
            "--limit",
            "1",
            "--json",
            "number,state,isDraft,url",
        ]
        out = self._runner(cmd, Path(repo))
        pr = parse_gh_pr(out) if out is not None else None
        ttl = _TTL_NONE if pr is None else _TTL_OPEN if pr["state"] != "merged" else _TTL_DONE
        with self._lock:
            self._cache[key] = (pr, self._clock() + ttl)
            self._pending.discard(key)

    def lookup(self, session: dict[str, Any]) -> PrInfo | None:
        """Lo que se sabe ya; si está vencido o no se preguntó nunca, se pregunta para la próxima."""
        if not self._gh:
            return None
        found = self._branch_of(session)
        if found is None:
            return None
        key = (str(found[0]), found[1])
        with self._lock:
            pr, expires = self._cache.get(key, (None, 0.0))
            stale = expires <= self._clock()
            if stale and key not in self._pending:
                self._pending.add(key)
                submit = True
            else:
                submit = False
        if submit:
            try:
                self._pool.submit(self._refresh, key)
            except RuntimeError:  # el pool ya se cerró al apagar el host
                with self._lock:
                    self._pending.discard(key)
        return pr

    def annotate(self, sessions: list[dict[str, Any]]) -> list[dict[str, Any]]:
        for session in sessions:
            try:
                pr = self.lookup(session)
            except Exception:  # noqa: BLE001 — un ícono no puede romper la lista de sesiones
                logger.exception("no se pudo averiguar la PR de la sesión %s", session.get("id"))
                pr = None
            if pr is not None:
                session["pr"] = pr
        return sessions
