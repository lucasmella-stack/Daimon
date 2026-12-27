"""Primitivas de sandbox para las tools locales: allowlists, cwd-lock y caps.

Vive separado de `tools_local` porque es la superficie de seguridad: lo que
decide si un comando corre o no, y hasta dónde puede leer/escribir el modelo.
Aislarlo lo hace auditable y testeable sin arrastrar el registry entero.
"""

from __future__ import annotations

import shlex
import shutil
import sys
from pathlib import Path

MAX_BYTES = 100_000
MAX_GREP_FILES = 2_000
DEFAULT_ALLOWLIST = "git status,git diff,git log,ls,pwd,cat,wc,head,tail"
DEFAULT_HTTP_ALLOWLIST = "localhost,127.0.0.1"
DEFAULT_TIMEOUT_S = 30.0
SKIP_DIRS = {
    ".git",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".venv",
    "__pycache__",
}

# Metacaracteres que encadenan/redirigen: `ls; rm -rf /` empieza con un prefijo
# permitido, así que la allowlist sola no alcanza. `\n`, `\r` y `&` también
# separan comandos, aunque `shlex.split` los trate como tokens.
_SHELL_CHAINING = (";", "&&", "||", "|", ">", "<", "`", "$(", "\n", "\r", "&")


def is_command_allowed(cmd: str, allowlist: tuple[str, ...]) -> bool:
    """Indica si `cmd` matchea algún prefijo de la allowlist.

    Compara por tokens (no por substring) para que `lsX` no pase como `ls`, y
    rechaza el comando si mete encadenamiento o redirección de shell.

    Args:
        cmd: Comando completo tal cual lo pidió el modelo.
        allowlist: Prefijos permitidos, ya parseados.

    Returns:
        True si el comando puede ejecutarse.
    """
    try:
        tokens = shlex.split(cmd)
    except ValueError:
        return False
    if not tokens:
        return False
    joined = " ".join(tokens)
    for prefix in allowlist:
        try:
            ptoks = shlex.split(prefix)
        except ValueError:
            continue
        if not ptoks:
            continue
        if tokens[: len(ptoks)] == ptoks:
            return not any(c in cmd for c in _SHELL_CHAINING)
        if joined == prefix:
            return True
    return False


def is_host_allowed(hostname: str, allowlist: tuple[str, ...]) -> bool:
    """Indica si `hostname` (o un subdominio suyo) está en la allowlist HTTP.

    Args:
        hostname: Host extraído de la URL pedida.
        allowlist: Hosts permitidos, en minúscula.

    Returns:
        True si se puede hacer el GET.
    """
    host = hostname.lower().rstrip(".")
    for allowed in allowlist:
        item = allowed.strip().lower().rstrip(".")
        if item and (host == item or host.endswith("." + item)):
            return True
    return False


def resolve_in_cwd(cwd: Path, raw_path: str) -> Path | str:
    """Resuelve `raw_path` dentro del cwd-lock.

    Args:
        cwd: Raíz del cwd-lock, ya resuelta.
        raw_path: Path relativo o absoluto pedido por el modelo.

    Returns:
        El `Path` resuelto, o un string `error: ...` si escapa del cwd-lock.
    """
    if not raw_path:
        return "error: path vacío"
    candidate = (cwd / raw_path).resolve()
    try:
        candidate.relative_to(cwd)
    except ValueError:
        return f"error: path fuera de cwd-lock ({cwd})"
    return candidate


def iter_search_files(target: Path) -> list[Path]:
    """Lista archivos grepeables bajo `target`, salteando dirs de build/VCS."""
    if target.is_file():
        return [target]
    if not target.is_dir():
        return []
    out: list[Path] = []
    for path in target.rglob("*"):
        if len(out) >= MAX_GREP_FILES:
            break
        if any(part in SKIP_DIRS for part in path.parts):
            continue
        if path.is_file():
            out.append(path)
    return out


def pytest_command(target: str) -> tuple[str, ...]:
    """Arma el comando pytest, prefiriendo `uv run` si está disponible."""
    if shutil.which("uv"):
        return ("uv", "run", "pytest", target, "-q")
    return (sys.executable, "-m", "pytest", target, "-q")


def format_process_output(returncode: int | None, stdout: bytes, stderr: bytes) -> str:
    """Rinde exit code + stdout + stderr, truncados a `MAX_BYTES`."""
    out = stdout.decode("utf-8", errors="replace")[:MAX_BYTES]
    err = stderr.decode("utf-8", errors="replace")[:MAX_BYTES]
    rc = returncode if returncode is not None else -1
    parts = [f"exit={rc}"]
    if out:
        parts.append(f"stdout:\n{out}")
    if err:
        parts.append(f"stderr:\n{err}")
    return "\n".join(parts)


def bounded_int(value: object, default: int, upper: int) -> int:
    """Castea `value` a int y lo recorta a [1, upper]; `default` si no parsea."""
    if isinstance(value, int):
        parsed = value
    elif isinstance(value, str | bytes | bytearray):
        try:
            parsed = int(value)
        except ValueError:
            parsed = default
    else:
        parsed = default
    return max(1, min(parsed, upper))
