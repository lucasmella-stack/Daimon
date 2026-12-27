"""El traductor de comandos: lo bloqueado que tiene un camino permitido, se toma (12/11/2026)."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from daimon_host.agents.command_translator import Hint, Internal, Rewrite, translate
from daimon_host.agents.workspace_tools import WorkspaceTools


@pytest.mark.parametrize(
    ("command", "tokens"),
    [
        ("vitest run src/a.test.ts", ["npx", "vitest", "run", "src/a.test.ts"]),
        ("tsc --noEmit", ["npx", "tsc", "--noEmit"]),
        ("tsgo --noEmit", ["npx", "tsgo", "--noEmit"]),
        ("pnpm build", ["pnpm", "run", "build"]),
        ("pnpm typecheck:tsc", ["pnpm", "run", "typecheck:tsc"]),
    ],
)
def test_runners_called_from_memory_go_the_allowed_way(command, tokens):
    translation = translate(command)
    assert isinstance(translation, Rewrite) and translation.tokens == tokens


@pytest.mark.parametrize(
    ("command", "args"),
    [
        ("grep -rn send_mail daimon_host", {"pattern": "send_mail", "path": "daimon_host"}),
        ("grep -n TODO", {"pattern": "TODO", "path": "."}),
        ("grep -rni 'error' src", {"pattern": "(?i)error", "path": "src"}),
        ("grep -rF 'a.b' .", {"pattern": r"a\.b", "path": "."}),
        ("grep -rnw id src --include=*.py", {"pattern": r"\b(?:id)\b", "path": "src"}),
    ],
)
def test_grep_becomes_the_own_search(command, args):
    translation = translate(command)
    assert isinstance(translation, Internal) and translation.tool == "grep_search" and translation.args == args


def test_find_by_name_becomes_a_file_search():
    translation = translate("find src -type f -name '*.test.ts'")
    assert isinstance(translation, Internal) and translation.args == {
        "path": "src",
        "glob": "*.test.ts",
        "insensitive": False,
    }


def test_sed_ranges_become_file_reads():
    translation = translate("sed -n '40,60p' daimon_host/server.py")
    assert isinstance(translation, Internal)
    assert translation.args == {"path": "daimon_host/server.py", "start_line": 40, "end_line": 60}


@pytest.mark.parametrize(
    ("command", "words"),
    [
        ("python -c 'print(1)'", "file_write"),
        ("node -e 'console.log(1)'", "file_write"),
        ("grep -A 3 foo src", "grep_search"),
        ("find . -mtime -1", "list_dir"),
        ("awk 'length > 120' a.py", "file_read"),
        ("git stash", "historia de git"),
        ("rm -rf build", "creaste"),
    ],
)
def test_what_has_no_safe_equivalent_stays_blocked_but_says_what_to_do(command, words):
    translation = translate(command)
    assert isinstance(translation, Hint) and words in translation.text


@pytest.mark.parametrize("command", ["curl https://x", "make all", "pnpm install", "npx tsgo --noEmit", ""])
def test_unknown_or_already_allowed_commands_are_not_translated(command):
    assert translate(command) is None


# -- dentro de las herramientas del agente --------------------------------------------------


def _tools(tmp_path: Path, **kw) -> WorkspaceTools:
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "mail.py").write_text("def send_mail():\n    pass\n", encoding="utf-8")
    (tmp_path / "src" / "mail_test.py").write_text("from mail import send_mail\n", encoding="utf-8")
    return WorkspaceTools(root=tmp_path, **kw)


def _run(tools: WorkspaceTools, command: str, cwd: str = "") -> str:
    return asyncio.run(tools.call("run_command", {"command": command, "cwd": cwd}))


def test_a_blocked_grep_answers_with_the_search_and_says_so(tmp_path):
    out = _run(_tools(tmp_path), "grep -rn send_mail src")
    assert out.startswith("[corrí grep_search('send_mail', 'src') en vez de grep]")
    assert "src/mail.py:1: def send_mail():" in out and "src/mail_test.py:1:" in out


def test_a_grep_from_a_subfolder_searches_from_there(tmp_path):
    out = _run(_tools(tmp_path), "grep -n send_mail mail.py", cwd="src")
    assert "src/mail.py:1:" in out and "mail_test" not in out


def test_find_lists_the_matching_files(tmp_path):
    out = _run(_tools(tmp_path), "find . -name '*_test.py'")
    assert out.splitlines()[1:] == ["src/mail_test.py"]


def test_sed_reads_the_range(tmp_path):
    out = _run(_tools(tmp_path), "sed -n '2,2p' src/mail.py")
    assert "líneas 2–2 de 2" in out and "pass" in out


def test_a_search_cannot_leave_the_workspace(tmp_path):
    assert _run(_tools(tmp_path), "grep -rn root /etc").startswith("error:")


def test_only_files_created_in_this_run_can_be_deleted(tmp_path):
    tools = _tools(tmp_path)
    asyncio.run(tools.call("file_write", {"path": "tests/zz_scratch_test.py", "content": "x = 1\n"}))
    assert tools.created == ["tests/zz_scratch_test.py"]
    refused = _run(tools, "rm src/mail.py")
    assert refused.startswith("error:") and "src/mail.py no es uno" in refused
    assert (tmp_path / "src" / "mail.py").exists()
    assert _run(tools, "rm tests/zz_scratch_test.py") == "ok: borrado tests/zz_scratch_test.py"
    assert not (tmp_path / "tests" / "zz_scratch_test.py").exists()
    assert tools.created == [] and "tests/zz_scratch_test.py" not in tools.touched


def test_overwriting_an_existing_file_does_not_make_it_deletable(tmp_path):
    tools = _tools(tmp_path)
    asyncio.run(tools.call("file_write", {"path": "src/mail.py", "content": "def send_mail():\n    return 1\n"}))
    assert tools.created == []
    assert _run(tools, "rm src/mail.py").startswith("error:")


def test_the_reviewer_cannot_delete_anything(tmp_path):
    tools = _tools(tmp_path, allow_writes=False)
    assert _run(tools, "rm src/mail.py").startswith("error:")
    assert (tmp_path / "src" / "mail.py").exists()


def test_a_hint_is_added_to_the_blocked_message(tmp_path):
    out = _run(_tools(tmp_path), "python -c 'print(1)'")
    assert out.startswith("error: comando bloqueado por la allowlist") and "En vez: el código suelto" in out


def test_an_allowed_command_is_never_translated(tmp_path):
    tools = _tools(tmp_path, command_allowlist=("grep",))
    out = _run(tools, "grep -rn send_mail src")
    assert not out.startswith("[corrí"), "si la lista lo permite, corre tal cual"


def test_a_shell_trick_keeps_its_own_refusal(tmp_path):
    tools = _tools(tmp_path, command_allowlist=("grep",))
    out = _run(tools, "grep -rn send_mail src > fuera.txt")
    assert out.startswith("error: el comando no puede encadenar ni redirigir") and "En vez" not in out


def test_the_reviewer_cannot_delete_even_a_file_marked_as_created(tmp_path):
    tools = _tools(tmp_path, allow_writes=False, created=["src/mail.py"])
    assert _run(tools, "rm src/mail.py").startswith("error:")
    assert (tmp_path / "src" / "mail.py").exists()


def test_a_grep_that_counts_is_not_turned_into_a_search():
    assert isinstance(translate("grep -c foo src"), Hint)
