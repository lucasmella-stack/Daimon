"""Las reglas del proyecto (AGENTS.md y compañía) llegan al agente nativo, acotadas y sin escaparse del repo."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from daimon_host.agents.project_rules import MAX_RULES_CHARS, load_project_rules


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    root.mkdir()
    return root


def test_a_repo_without_rules_changes_nothing(repo: Path):
    assert load_project_rules(repo).text == ""
    assert load_project_rules(repo).files == []


def test_agents_md_is_read_and_framed(repo: Path):
    (repo / "AGENTS.md").write_text("Los tests se corren con `uv run pytest`.\n", encoding="utf-8")

    rules = load_project_rules(repo)

    # Que van antes de la tarea lo prueba test_native_coder_run (el agente las recibe así).
    assert "uv run pytest" in rules.text
    assert "no cambian" in rules.text, "se aclara que no amplían lo que el agente puede hacer"
    assert rules.files == ["AGENTS.md"]


def test_the_known_files_are_read_in_order(repo: Path):
    (repo / "CONVENTIONS.md").write_text("REGLA-CONV", encoding="utf-8")
    (repo / "CLAUDE.md").write_text("REGLA-CLAUDE", encoding="utf-8")
    (repo / "AGENTS.md").write_text("REGLA-AGENTS", encoding="utf-8")
    (repo / ".cursorrules").write_text("cursor", encoding="utf-8")

    rules = load_project_rules(repo)

    assert rules.files == ["AGENTS.md", "CLAUDE.md", ".cursorrules", "CONVENTIONS.md"]
    assert rules.text.index("REGLA-AGENTS") < rules.text.index("REGLA-CLAUDE") < rules.text.index("REGLA-CONV")


def test_a_clinerules_folder_is_read_file_by_file(repo: Path):
    (repo / ".clinerules").mkdir()
    (repo / ".clinerules" / "b-estilo.md").write_text("estilo", encoding="utf-8")
    (repo / ".clinerules" / "a-pruebas.md").write_text("pruebas", encoding="utf-8")
    (repo / ".clinerules" / "config.json").write_text('{"no": "es una regla"}', encoding="utf-8")

    rules = load_project_rules(repo)

    assert rules.files == [".clinerules/a-pruebas.md", ".clinerules/b-estilo.md"]


def test_a_symlink_that_points_outside_the_repo_is_not_read(repo: Path, tmp_path: Path):
    # El texto de las reglas viaja al modelo (y puede ser de nube): un enlace a ~/.ssh no puede colarse.
    secret = tmp_path / "secreto.txt"
    secret.write_text("CLAVE-PRIVADA", encoding="utf-8")
    os.symlink(secret, repo / "AGENTS.md")

    rules = load_project_rules(repo)

    assert "CLAVE-PRIVADA" not in rules.text and rules.files == []


def test_the_same_text_twice_goes_once(repo: Path):
    (repo / "AGENTS.md").write_text("una regla", encoding="utf-8")
    os.symlink(repo / "AGENTS.md", repo / "CLAUDE.md")

    assert load_project_rules(repo).files == ["AGENTS.md"]


def test_long_rules_are_cut_and_it_says_where_the_rest_is(repo: Path):
    (repo / "AGENTS.md").write_text("regla\n" * 5_000, encoding="utf-8")

    rules = load_project_rules(repo)

    assert len(rules.text) <= MAX_RULES_CHARS + 300
    assert "AGENTS.md" in rules.text.splitlines()[-1]


def test_a_file_that_is_not_text_is_skipped(repo: Path):
    (repo / "AGENTS.md").write_bytes(b"\xff\xfe\x00\x00basura")
    (repo / "CLAUDE.md").write_text("claude", encoding="utf-8")

    assert load_project_rules(repo).files == ["CLAUDE.md"]
