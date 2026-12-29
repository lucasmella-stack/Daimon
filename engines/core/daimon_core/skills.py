"""Sistema de skills estilo agentskills.io.

Discovery de SKILL.md, selección por triggers, inyección al system prompt.
"""

# Adapted from hermes-agent (MIT) — original: agent/skills.py (concepto agentskills.io)

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from pathlib import Path

import yaml
from pydantic import BaseModel, Field, ValidationError

log = logging.getLogger("daimon.skills")


class SkillFrontmatter(BaseModel):
    """Frontmatter YAML válido de un SKILL.md."""

    name: str = Field(..., min_length=1, max_length=80)
    description: str = Field(..., min_length=1, max_length=500)
    trigger_patterns: list[str] = Field(default_factory=list)


@dataclass(frozen=True)
class SkillDef:
    name: str
    description: str
    trigger_patterns: tuple[str, ...]
    body: str
    path: Path


_FRONTMATTER_RE = re.compile(r"^---\s*\n(.*?)\n---\s*\n(.*)$", re.DOTALL)


def _parse_skill_file(path: Path) -> SkillDef | None:
    """Parsea un SKILL.md. Devuelve None si el frontmatter es inválido."""
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as e:
        log.warning("no se pudo leer %s: %s", path, e)
        return None

    m = _FRONTMATTER_RE.match(raw)
    if not m:
        log.warning("skill sin frontmatter YAML: %s", path)
        return None

    try:
        meta_raw = yaml.safe_load(m.group(1)) or {}
        fm = SkillFrontmatter.model_validate(meta_raw)
    except (yaml.YAMLError, ValidationError) as e:
        log.warning("frontmatter inválido en %s: %s", path, e)
        return None

    return SkillDef(
        name=fm.name,
        description=fm.description,
        trigger_patterns=tuple(fm.trigger_patterns),
        body=m.group(2).strip(),
        path=path,
    )


def load_skills(skills_dir: Path) -> list[SkillDef]:
    """Escanea `skills_dir/*/SKILL.md`.

    Devuelve los skills válidos ordenados por nombre.
    """
    if not skills_dir.is_dir():
        return []
    found: list[SkillDef] = []
    for entry in sorted(skills_dir.iterdir()):
        if not entry.is_dir():
            continue
        skill_file = entry / "SKILL.md"
        if not skill_file.is_file():
            continue
        parsed = _parse_skill_file(skill_file)
        if parsed is not None:
            found.append(parsed)
    return sorted(found, key=lambda s: s.name.lower())


def select_skills(skills: list[SkillDef], query: str) -> list[SkillDef]:
    """Filtra skills cuyos `trigger_patterns` matcheen `query`.

    Un skill sin patterns se incluye siempre.
    """
    if not skills:
        return []
    selected: list[SkillDef] = []
    for s in skills:
        if not s.trigger_patterns:
            selected.append(s)
            continue
        for pat in s.trigger_patterns:
            try:
                if re.search(pat, query, re.IGNORECASE):
                    selected.append(s)
                    break
            except re.error as e:
                log.warning("trigger pattern inválido en %s: %r (%s)", s.name, pat, e)
    return selected


def format_for_prompt(skills: list[SkillDef]) -> str:
    """Renderiza skills seleccionados como bloque para inyectar al system prompt."""
    if not skills:
        return ""
    parts = ["Tenés disponibles los siguientes skills (úsalos cuando apliquen):\n"]
    for s in skills:
        parts.append(f"## {s.name}\n{s.description}\n\n{s.body}\n")
    return "\n".join(parts).strip()
