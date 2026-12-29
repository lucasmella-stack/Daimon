from __future__ import annotations

from pathlib import Path

import pytest

from daimon_core.skills import (
    SkillDef,
    format_for_prompt,
    load_skills,
    select_skills,
)


def _write_skill(
    root: Path, slug: str, frontmatter: str, body: str = "Cuerpo del skill."
) -> Path:
    d = root / slug
    d.mkdir(parents=True, exist_ok=True)
    f = d / "SKILL.md"
    f.write_text(f"---\n{frontmatter}\n---\n{body}\n", encoding="utf-8")
    return f


def test_load_skills_empty_dir(tmp_path: Path) -> None:
    assert load_skills(tmp_path / "nope") == []
    assert load_skills(tmp_path) == []


def test_load_skills_parses_valid(tmp_path: Path) -> None:
    _write_skill(
        tmp_path,
        "git-helper",
        "name: git-helper\ndescription: Ayuda con git.\n"
        "trigger_patterns:\n  - git\n  - commit",
        "Usá conventional commits.",
    )
    _write_skill(
        tmp_path,
        "always-on",
        "name: always-on\ndescription: Siempre activo.",
    )
    skills = load_skills(tmp_path)
    assert [s.name for s in skills] == ["always-on", "git-helper"]
    assert skills[1].trigger_patterns == ("git", "commit")
    assert "conventional" in skills[1].body


def test_load_skills_skips_invalid(tmp_path: Path) -> None:
    _write_skill(tmp_path, "ok", "name: ok\ndescription: ok")
    bad = tmp_path / "bad"
    bad.mkdir()
    (bad / "SKILL.md").write_text("no frontmatter aquí\n", encoding="utf-8")
    missing_desc = tmp_path / "missing"
    missing_desc.mkdir()
    (missing_desc / "SKILL.md").write_text(
        "---\nname: x\n---\nbody\n", encoding="utf-8"
    )
    skills = load_skills(tmp_path)
    assert [s.name for s in skills] == ["ok"]


def test_load_skills_ignores_non_dirs_and_missing_files(tmp_path: Path) -> None:
    (tmp_path / "loose.md").write_text("hola", encoding="utf-8")
    (tmp_path / "empty_dir").mkdir()
    _write_skill(tmp_path, "real", "name: real\ndescription: real")
    skills = load_skills(tmp_path)
    assert [s.name for s in skills] == ["real"]


@pytest.fixture()
def sample_skills() -> list[SkillDef]:
    return [
        SkillDef(
            name="git",
            description="git stuff",
            trigger_patterns=("git", r"commit\b"),
            body="git body",
            path=Path("/x/git/SKILL.md"),
        ),
        SkillDef(
            name="always",
            description="siempre",
            trigger_patterns=(),
            body="always body",
            path=Path("/x/always/SKILL.md"),
        ),
        SkillDef(
            name="docker",
            description="docker stuff",
            trigger_patterns=("docker",),
            body="docker body",
            path=Path("/x/docker/SKILL.md"),
        ),
    ]


def test_select_skills_matches_pattern(sample_skills: list[SkillDef]) -> None:
    sel = select_skills(sample_skills, "necesito hacer un commit")
    names = {s.name for s in sel}
    assert names == {"git", "always"}


def test_select_skills_empty_patterns_always_included(
    sample_skills: list[SkillDef],
) -> None:
    sel = select_skills(sample_skills, "hola mundo")
    assert [s.name for s in sel] == ["always"]


def test_select_skills_case_insensitive(sample_skills: list[SkillDef]) -> None:
    sel = select_skills(sample_skills, "DOCKER compose up")
    assert {s.name for s in sel} == {"docker", "always"}


def test_select_skills_invalid_regex_skipped(sample_skills: list[SkillDef]) -> None:
    sample_skills.append(
        SkillDef(
            name="bad",
            description="x",
            trigger_patterns=("[unclosed",),
            body="b",
            path=Path("/x/bad/SKILL.md"),
        )
    )
    sel = select_skills(sample_skills, "git")
    assert "bad" not in {s.name for s in sel}


def test_format_for_prompt_empty() -> None:
    assert format_for_prompt([]) == ""


def test_format_for_prompt_renders(sample_skills: list[SkillDef]) -> None:
    out = format_for_prompt(sample_skills[:2])
    assert "## git" in out
    assert "## always" in out
    assert "git body" in out
