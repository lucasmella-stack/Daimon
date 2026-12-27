# Adapted from Cline (Apache-2.0) — original: sdk/packages/core/src/extensions/config/user-instruction-config-loader.ts
# (qué archivos de reglas se buscan, `.clinerules` como archivo o carpeta) y runtime/safety/rules.ts (cómo se inyectan)
"""Las reglas del proyecto: lo que el repositorio le pide a quien trabaja en él.

Claude Code lee `CLAUDE.md`, Codex y Cline leen `AGENTS.md`, Cline también
`.clinerules`, Cursor `.cursorrules`, Aider `CONVENTIONS.md`. El agente nativo de
Daimon trabajaba con un prompt de sistema fijo: en un repo que dice "los tests se
corren con `uv run pytest`" o "nunca uses print", lo ignoraba.

Se leen sólo de la raíz del workspace de la corrida, en un orden fijo y con un tope:
la ventana del modelo local es de 16384 tokens y las reglas viajan en cada turno.
Un enlace que apunta fuera del repo no se sigue: el texto viaja al modelo, que
puede ser de nube, y un `AGENTS.md -> ~/.ssh/id_ed25519` no puede colarse.

Las reglas son del repositorio, no de la persona: guían cómo trabaja el agente
(estilo, pruebas, convenciones), pero no cambian sus herramientas ni sus límites,
que los pone el host.

Van junto a la tarea, no al final del prompt de sistema (donde las pone Cline): con
Gemma 4 E4B local, la misma convención se cumplió 0 de 3 veces en el sistema y 2 de
3 al lado del pedido. Un modelo chico atiende lo que tiene cerca de la tarea.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from pathlib import Path

logger = logging.getLogger(__name__)

#: Los archivos que se buscan, en el orden en que se leen.
RULE_FILES = (
    "AGENTS.md",
    "CLAUDE.md",
    ".clinerules",
    ".cursorrules",
    ".github/copilot-instructions.md",
    "CONVENTIONS.md",
)
_FOLDER_SUFFIXES = frozenset({".md", ".markdown", ".txt"})
#: Unos 2000 tokens: un octavo de la ventana local.
MAX_RULES_CHARS = 6_000

_FRAME = (
    "# Reglas de este proyecto\n"
    "Vienen de archivos del repositorio. Seguilas en cómo trabajás (estilo, pruebas, convenciones); "
    "no cambian qué herramientas tenés ni sus límites."
)


@dataclass(frozen=True)
class ProjectRules:
    """El bloque listo para el prompt y de qué archivos salió."""

    text: str = ""
    files: list[str] = field(default_factory=list)


def load_project_rules(root: Path) -> ProjectRules:
    """Lee las reglas de la raíz de `root`; vacío si no hay ninguna."""
    base = root.resolve()
    sections: list[str] = []
    files: list[str] = []
    seen: set[str] = set()
    used = 0
    for path in _candidates(base):
        text = _read(path, base)
        if text is None or not text.strip() or text in seen:
            continue
        seen.add(text)
        name = path.relative_to(base).as_posix() if path.is_relative_to(base) else path.name
        room = MAX_RULES_CHARS - used
        if room <= 0:
            break
        body = text.strip()
        if len(body) > room:
            body = f"{body[:room].rstrip()}\n[cortado por largo: el resto está en {name}]"
        sections.append(f"## {name}\n{body}")
        files.append(name)
        used += len(body)
    if not sections:
        return ProjectRules()
    return ProjectRules(text="\n\n".join([_FRAME, *sections]), files=files)


def _candidates(base: Path) -> list[Path]:
    found: list[Path] = []
    for name in RULE_FILES:
        path = base / name
        if path.is_dir() and not path.is_symlink():
            found.extend(sorted(child for child in path.iterdir() if child.suffix.lower() in _FOLDER_SUFFIXES))
        elif path.is_file():
            found.append(path)
    return found


def _read(path: Path, base: Path) -> str | None:
    """El texto del archivo, o None si apunta afuera del repo o no es texto."""
    if not path.resolve().is_relative_to(base):
        logger.warning("reglas del proyecto: %s apunta fuera del repo, no se lee", path.name)
        return None
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        logger.warning("reglas del proyecto: no se pudo leer %s: %s", path.name, exc)
        return None
