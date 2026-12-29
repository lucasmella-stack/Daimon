"""El traductor de comandos del Peón: lo que el modelo pide de memoria, hecho por el camino permitido.

En 314 corridas del banco (10–11/11/2026), 106 comandos se bloquearon y casi todos tenían un
equivalente seguro: `grep -rn` y `find -name` (lo hace la búsqueda propia), `vitest run` y `tsc`
(van con `npx`), `pnpm build` (es `pnpm run build`), `sed -n '40,60p'` (es `file_read`) y
`rm` del archivo de prueba que el mismo agente creó. Cada bloqueo era un paso perdido y otro turno
de pensamiento. Acá se traduce sin modelo: una regla por patrón, y lo que no entra en ninguna sigue
bloqueado como antes (con una pista si se sabe cuál).

Una traducción siempre le dice al modelo qué se corrió en vez de lo que pidió, para que la próxima
lo pida así.
"""

from __future__ import annotations

import re
import shlex
from dataclasses import dataclass, field
from typing import Any

from .workspace_policy import split_command


@dataclass(frozen=True)
class Rewrite:
    """Correr otro comando, que igual pasa por la allowlist y el encierro."""

    tokens: list[str]
    note: str


@dataclass(frozen=True)
class Internal:
    """Resolverlo con una herramienta propia (`grep_search`, `find_files`, `file_read`, `delete_created`)."""

    tool: str
    args: dict[str, Any] = field(default_factory=dict)
    note: str = ""


@dataclass(frozen=True)
class Hint:
    """Sigue bloqueado, pero con qué hacer en vez."""

    text: str


Translation = Rewrite | Internal | Hint

#: Lo que `pnpm` hace solo; todo lo demás es un script del package.json (`pnpm build` = `pnpm run build`).
_PNPM_BUILTINS = {
    "install", "i", "add", "remove", "rm", "uninstall", "update", "up", "dlx", "exec", "x", "run",
    "test", "t", "typecheck", "create", "link", "unlink", "publish", "store", "patch", "env", "config",
}  # fmt: skip
_GREP_FLAGS = {"-n", "-r", "-R", "-i", "-E", "-F", "-w", "-l", "-H", "-s", "-I"}
_SED_RANGE = re.compile(r"^(\d+)(?:,(\d+))?p$")
_INLINE_CODE = {("python", "-c"), ("python3", "-c"), ("node", "-e"), ("node", "--eval"), ("node", "-p")}


def _grep(tokens: list[str]) -> Translation | None:
    flags: set[str] = set()
    rest: list[str] = []
    for token in tokens[1:]:
        if token.startswith("--include=") or token.startswith("--exclude"):
            continue  # la búsqueda propia ya saltea node_modules, .git y compañía
        if (
            token.startswith("-")
            and len(token) > 2
            and not token.startswith("--")
            and set(token[1:]) <= {f[1] for f in _GREP_FLAGS}
        ):
            flags |= {f"-{c}" for c in token[1:]}
        elif token in _GREP_FLAGS:
            flags.add(token)
        elif token.startswith("-"):
            return None  # contexto (-A 3), conteos (-c)…: no se adivina
        else:
            rest.append(token)
    if not rest or len(rest) > 2:
        return None
    pattern = re.escape(rest[0]) if "-F" in flags else rest[0]
    if "-w" in flags:
        pattern = rf"\b(?:{pattern})\b"
    if "-i" in flags:
        pattern = f"(?i){pattern}"
    path = rest[1] if len(rest) == 2 else "."
    return Internal(
        "grep_search", {"pattern": pattern, "path": path}, f"corrí grep_search({rest[0]!r}, {path!r}) en vez de grep"
    )


def _find(tokens: list[str]) -> Translation | None:
    args = tokens[1:]
    path = "."
    if args and not args[0].startswith("-"):
        path, args = args[0], args[1:]
    glob, insensitive = None, False
    i = 0
    while i < len(args):
        if args[i] in ("-name", "-iname") and i + 1 < len(args):
            glob, insensitive = args[i + 1], args[i] == "-iname"
            i += 2
        elif args[i] == "-type" and i + 1 < len(args) and args[i + 1] == "f":
            i += 2
        else:
            return None
    if glob is None:
        return None
    return Internal(
        "find_files",
        {"path": path, "glob": glob, "insensitive": insensitive},
        f"busqué {glob!r} en {path!r} en vez de find",
    )


def translate(command: str) -> Translation | None:
    """La traducción de `command`, o None si no hay ninguna regla para él."""
    try:
        tokens = split_command(command.strip())
    except ValueError:
        return None
    if not tokens:
        return None
    head = tokens[0]
    if head in ("vitest", "tsc", "tsgo"):
        return Rewrite(["npx", *tokens], f"corrí `npx {shlex.join(tokens)}`")
    if tokens[:2] == ["npx", "tsgo"]:
        return None  # está permitido tal cual
    if head == "pnpm" and len(tokens) > 1 and not tokens[1].startswith("-") and tokens[1] not in _PNPM_BUILTINS:
        return Rewrite(["pnpm", "run", *tokens[1:]], f"corrí `pnpm run {shlex.join(tokens[1:])}`")
    if head in ("grep", "rg"):
        return _grep(tokens) or Hint("usá la herramienta grep_search (pattern y path)")
    if head == "find":
        return _find(tokens) or Hint("usá list_dir para ver una carpeta o grep_search para buscar texto")
    if head == "sed" and len(tokens) == 4 and tokens[1] == "-n":
        match = _SED_RANGE.match(tokens[2])
        if match:
            start = int(match.group(1))
            end = int(match.group(2) or start)
            return Internal(
                "file_read",
                {"path": tokens[3], "start_line": start, "end_line": end},
                f"leí las líneas {start}–{end} con file_read en vez de sed",
            )
    if head in ("sed", "awk", "perl"):
        return Hint("para leer un tramo usá file_read con start_line y end_line; para cambiar, file_edit")
    if head == "rm":
        files = [t for t in tokens[1:] if t not in ("-f", "--")]
        if files and not any(t.startswith("-") for t in files):
            return Internal("delete_created", {"paths": files}, "")
        return Hint("sólo se borran, de a uno, archivos que creaste en esta corrida: rm <archivo>")
    if tuple(tokens[:2]) in _INLINE_CODE:
        return Hint(
            "el código suelto en la línea no se corre: escribilo en un archivo del workspace con file_write "
            "y corrélo (python archivo.py, o con el runner de pruebas)"
        )
    if head == "git" and len(tokens) > 1 and tokens[1] in ("stash", "branch", "checkout", "reset", "commit", "fsck"):
        return Hint("la historia de git no se toca: mirá con git status, git diff, git log o git show")
    return None
