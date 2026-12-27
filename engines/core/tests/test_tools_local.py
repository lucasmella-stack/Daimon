"""Tests de tools_local: allowlist, cwd-lock, file ops, shell/http/pytest/grep."""

from __future__ import annotations

import asyncio
import contextlib
import os
import signal
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx

from daimon_core.tools_local import LocalToolRegistry
from daimon_core.tools_sandbox import is_command_allowed as _allowed


def _reg(
    tmp_path: Path,
    allow: str = "ls,echo,git status",
    http: str = "localhost,127.0.0.1",
) -> LocalToolRegistry:
    return LocalToolRegistry(
        cwd=tmp_path.resolve(),
        allowlist=tuple(p.strip() for p in allow.split(",")),
        http_allowlist=tuple(p.strip() for p in http.split(",")),
        _tools=tuple(),
    )


def _pids_con(marca: str) -> list[int]:
    """PIDs cuyo cmdline contiene `marca` (detecta hijos que sobreviven)."""
    pids: list[int] = []
    for entrada in Path("/proc").iterdir():
        if not entrada.name.isdigit():
            continue
        try:
            cmdline = (entrada / "cmdline").read_bytes().replace(b"\x00", b" ")
        except OSError:
            continue
        if marca.encode() in cmdline:
            pids.append(int(entrada.name))
    return pids


def _matar_si_viven(marca: str) -> None:
    """Limpia procesos del test que hayan quedado vivos al fallar."""
    for pid in _pids_con(marca):
        with contextlib.suppress(ProcessLookupError):
            os.kill(pid, signal.SIGKILL)


# ---------- allowlist ----------


def test_allowed_prefix_match() -> None:
    assert _allowed("git status", ("git status", "ls"))
    assert _allowed("git status -s", ("git status",))
    assert _allowed("ls -la", ("ls",))


def test_allowed_blocks_unknown() -> None:
    assert not _allowed("rm -rf /", ("ls", "git status"))
    assert not _allowed("lsX", ("ls",))


def test_allowed_blocks_chaining() -> None:
    assert not _allowed("ls; rm -rf /", ("ls",))
    assert not _allowed("ls && rm x", ("ls",))
    assert not _allowed("ls | cat", ("ls", "cat"))
    assert not _allowed("ls > /etc/passwd", ("ls",))


def test_allowed_blocks_newline_carriage_return_and_ampersand() -> None:
    assert not _allowed("ls\nid", ("ls",))
    assert not _allowed("ls\rid", ("ls",))
    assert not _allowed("ls & id", ("ls",))


def test_allowed_empty_or_invalid() -> None:
    assert not _allowed("", ("ls",))
    assert not _allowed("'unterminated", ("ls",))


# ---------- shell_exec ----------


@pytest.mark.asyncio
async def test_shell_exec_runs_allowed(tmp_path: Path) -> None:
    r = _reg(tmp_path, allow="echo")
    out = await r._shell_exec("echo hola")
    assert "exit=0" in out
    assert "hola" in out


@pytest.mark.asyncio
async def test_shell_exec_blocks_disallowed(tmp_path: Path) -> None:
    r = _reg(tmp_path, allow="ls")
    out = await r._shell_exec("rm -rf /")
    assert "bloqueado por allowlist" in out


@pytest.mark.asyncio
async def test_shell_exec_does_not_run_second_command(tmp_path: Path) -> None:
    r = _reg(tmp_path, allow="echo")
    out = await r._shell_exec("echo SAFE\nprintf INJECTED")
    assert "INJECTED" not in out


@pytest.mark.asyncio
async def test_shell_exec_empty(tmp_path: Path) -> None:
    r = _reg(tmp_path)
    out = await r._shell_exec("   ")
    assert "command vacío" in out


@pytest.mark.asyncio
async def test_shell_timeout_kills_child(tmp_path: Path) -> None:
    marca = "sleep 30.213"
    r = LocalToolRegistry(
        cwd=tmp_path.resolve(),
        allowlist=("sleep",),
        timeout_s=0.2,
        _tools=tuple(),
    )
    try:
        inicio = time.monotonic()
        out = await r.call("shell_exec", {"command": marca})
        transcurrido = time.monotonic() - inicio
        assert "timeout tras 0.2s" in out
        assert transcurrido < 2
        assert _pids_con(marca) == []
    finally:
        _matar_si_viven(marca)


# ---------- file ops ----------


def test_file_write_and_read_roundtrip(tmp_path: Path) -> None:
    r = _reg(tmp_path)
    res = r._file_write("sub/nota.txt", "hola mundo")
    assert res.startswith("ok:")
    assert (tmp_path / "sub" / "nota.txt").read_text() == "hola mundo"
    text = r._file_read("sub/nota.txt")
    assert text == "hola mundo"


def test_file_read_outside_cwd_blocked(tmp_path: Path) -> None:
    r = _reg(tmp_path)
    res = r._file_read("../../../etc/passwd")
    assert "fuera de cwd-lock" in res


def test_file_write_outside_cwd_blocked(tmp_path: Path) -> None:
    r = _reg(tmp_path)
    res = r._file_write("../escape.txt", "x")
    assert "fuera de cwd-lock" in res


def test_file_read_missing(tmp_path: Path) -> None:
    r = _reg(tmp_path)
    out = r._file_read("noexiste.txt")
    assert out.startswith("error:")


# ---------- grep_search ----------


def test_grep_search_finds_matches(tmp_path: Path) -> None:
    (tmp_path / "a.txt").write_text("needle\notra\n", encoding="utf-8")
    (tmp_path / "b.txt").write_text("sin match\nNEEDLE dos\n", encoding="utf-8")
    r = _reg(tmp_path)

    out = r._grep_search("needle", ".", max_matches=10)

    assert "a.txt:1: needle" in out
    assert "b.txt:2: NEEDLE dos" in out


def test_grep_search_rejects_bad_regex(tmp_path: Path) -> None:
    r = _reg(tmp_path)

    out = r._grep_search("[", ".", max_matches=10)

    assert "regex inválida" in out


def test_grep_search_blocks_outside_cwd(tmp_path: Path) -> None:
    r = _reg(tmp_path)

    out = r._grep_search("root", "../../../etc", max_matches=10)

    assert "fuera de cwd-lock" in out


# ---------- pytest_run ----------


@pytest.mark.asyncio
async def test_pytest_run_uses_locked_target(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tests_dir = tmp_path / "tests"
    tests_dir.mkdir()
    (tests_dir / "test_ok.py").write_text(
        "def test_ok():\n    assert True\n", encoding="utf-8"
    )
    seen: dict[str, tuple[str, ...]] = {}

    class FakeProc:
        returncode = 0

        async def communicate(self) -> tuple[bytes, bytes]:
            return b"1 passed", b""

    async def fake_exec(*args: str, **_kwargs: Any) -> FakeProc:
        seen["args"] = args
        return FakeProc()

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
    r = _reg(tmp_path)

    out = await r._pytest_run("tests/test_ok.py")

    assert "exit=0" in out
    assert "1 passed" in out
    assert "tests/test_ok.py" in seen["args"]


@pytest.mark.asyncio
async def test_pytest_timeout_kills_child(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    marca = "sleep 30.214"
    tests_dir = tmp_path / "tests"
    tests_dir.mkdir()
    (tests_dir / "test_lento.py").write_text(
        "def test_ok():\n    assert True\n", encoding="utf-8"
    )
    monkeypatch.setattr(
        "daimon_core.tools_local.pytest_command",
        lambda _target: ("sleep", "30.214"),
    )
    r = LocalToolRegistry(
        cwd=tmp_path.resolve(),
        allowlist=("sleep",),
        timeout_s=0.2,
        _tools=tuple(),
    )
    try:
        inicio = time.monotonic()
        out = await r.call("pytest_run", {"target": "tests/test_lento.py"})
        transcurrido = time.monotonic() - inicio
        assert "timeout tras 0.2s" in out
        assert transcurrido < 2
        assert _pids_con(marca) == []
    finally:
        _matar_si_viven(marca)


@pytest.mark.asyncio
async def test_pytest_run_blocks_outside_cwd(tmp_path: Path) -> None:
    r = _reg(tmp_path)

    out = await r._pytest_run("../../../etc/passwd")

    assert "fuera de cwd-lock" in out


# ---------- http_get ----------


@pytest.mark.asyncio
async def test_http_get_allowed_host(tmp_path: Path) -> None:
    r = _reg(tmp_path, http="example.com")
    with respx.mock:
        respx.get("https://example.com/ok").mock(
            return_value=httpx.Response(
                200, text="hola", headers={"content-type": "text/plain"}
            )
        )
        out = await r._http_get("https://example.com/ok")

    assert "status=200" in out
    assert "content-type: text/plain" in out
    assert "hola" in out


@pytest.mark.asyncio
async def test_http_get_blocks_host(tmp_path: Path) -> None:
    r = _reg(tmp_path, http="localhost")

    out = await r._http_get("https://example.com/ok")

    assert "host bloqueado" in out


# ---------- registry shape ----------


def test_from_env_uses_defaults(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DAIMON_TOOLS_CWD", str(tmp_path))
    monkeypatch.delenv("DAIMON_TOOLS_ALLOWLIST", raising=False)
    monkeypatch.delenv("DAIMON_HTTP_ALLOWLIST", raising=False)
    r = LocalToolRegistry.from_env()
    assert r.cwd == tmp_path.resolve()
    assert "git status" in r.allowlist
    assert "localhost" in r.http_allowlist
    tools = r.discover()
    names = {t.name for t in tools}
    assert names == {
        "shell_exec",
        "file_read",
        "file_write",
        "grep_search",
        "pytest_run",
        "http_get",
    }
    assert r.has("shell_exec")
    assert r.has("grep_search")
    assert not r.has("nope")


@pytest.mark.asyncio
async def test_call_dispatches(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_TOOLS_CWD", str(tmp_path))
    monkeypatch.setenv("DAIMON_TOOLS_ALLOWLIST", "echo")
    r = LocalToolRegistry.from_env()
    res = await r.call("shell_exec", {"command": "echo test"})
    assert "test" in res
    res = await r.call("file_write", {"path": "x.txt", "content": "abc"})
    assert res.startswith("ok:")
    res = await r.call("file_read", {"path": "x.txt"})
    assert res == "abc"
    res = await r.call("grep_search", {"pattern": "abc", "path": "x.txt"})
    assert "x.txt:1: abc" in res
    res = await r.call("unknown_tool", {})
    assert "desconocido" in res


def test_max_bytes_truncates_write(tmp_path: Path) -> None:
    from daimon_core.tools_local import MAX_BYTES

    r = _reg(tmp_path)
    big = "a" * (MAX_BYTES + 1000)
    res = r._file_write("big.txt", big)
    assert res.startswith("ok:")
    assert (tmp_path / "big.txt").stat().st_size == MAX_BYTES
