"""Security tests for the editor/terminal HTTP surface.

Security contract per endpoint (as implemented in
`daimon_host/routes/editor_routes.py`):

- GET  /v1/editor/read  — file access is jailed to `DAIMON_ROOT`. Any path that
  resolves outside the root is rejected with 403 and NEVER returns outside
  content. Non-existent in-root paths are 404.
- POST /v1/editor/write — same jail. A rejected write must create no file.
- POST /v1/editor/terminal — this is an intentional local-first arbitrary-command
  runner (the editor's terminal). It does NOT sanitize shell metacharacters by
  design; the security contract is instead the 30s timeout ceiling (a request
  may shorten it but never extend it) so no single command can hang the host.
- Encoding — read must never 500 on a BOM or invalid UTF-8; it returns content
  with replacement chars.
"""

from __future__ import annotations

import sys

import pytest
from fastapi.testclient import TestClient

from daimon_host import paths
from daimon_host.routes import editor_routes
from daimon_host.schemas import TerminalRequest


@pytest.fixture
def rooted_client(tmp_path, monkeypatch):
    """A client whose editor routes are jailed to an isolated tmp root.

    The real endpoints anchor on the module-level `DAIMON_ROOT`; repointing it
    at `tmp_path` (in both the paths module and the already-imported route
    module) lets a traversal test prove it cannot escape a known-empty root,
    with a planted secret file just outside it.
    """
    from fastapi import FastAPI

    from daimon_host.app_state import AppState

    monkeypatch.setattr(paths, "DAIMON_ROOT", tmp_path)
    monkeypatch.setattr(editor_routes, "DAIMON_ROOT", tmp_path)

    app = FastAPI()
    # A minimal AppState is enough: the editor routes only touch `state.tools`
    # for the /v1/tools endpoints, which the security tests don't exercise.
    state = AppState.__new__(AppState)
    app.include_router(editor_routes.build_editor_router(state))
    return TestClient(app)


@pytest.fixture
def secret_outside_root(tmp_path):
    """Plant a secret file one level above the jailed root and return its name."""
    secret = tmp_path.parent / "outside_secret.env"
    secret.write_text("SECRET_TOKEN=leaked", encoding="utf-8")
    yield secret
    secret.unlink(missing_ok=True)


# ── Path traversal on read ───────────────────────────────────────────────────


@pytest.mark.parametrize(
    "evil_path",
    [
        "../outside_secret.env",
        "../../.env",
        "..%5c..%5c.env",  # backslash-encoded (server does not URL-decode this)
        "../..\\.env",  # mixed separators
        "foo/../../outside_secret.env",  # `..` that climbs past root after a join
    ],
)
def test_read_rejects_traversal(rooted_client, secret_outside_root, evil_path):
    """Traversal attempts never return outside-root content."""
    resp = rooted_client.get("/v1/editor/read", params={"path": evil_path})
    assert resp.status_code in (403, 404), resp.text
    assert "leaked" not in resp.text


@pytest.mark.skipif(
    __import__("platform").system() != "Windows",
    reason="Windows-style absolute path",
)
def test_read_rejects_windows_absolute_path(rooted_client):
    """An absolute Windows path outside the root is rejected, not served."""
    resp = rooted_client.get("/v1/editor/read", params={"path": "C:\\Windows\\win.ini"})
    assert resp.status_code in (403, 404), resp.text
    assert "[extensions]" not in resp.text.lower()


def test_read_rejects_posix_absolute_path(rooted_client, secret_outside_root):
    """A POSIX absolute path outside the root is rejected, not served."""
    resp = rooted_client.get("/v1/editor/read", params={"path": str(secret_outside_root)})
    assert resp.status_code in (403, 404), resp.text
    assert "leaked" not in resp.text


def test_read_serves_legit_in_root_file(rooted_client, tmp_path):
    """A normal in-root file is still readable (guard didn't over-reject)."""
    (tmp_path / "hello.txt").write_text("hi", encoding="utf-8")
    resp = rooted_client.get("/v1/editor/read", params={"path": "hello.txt"})
    assert resp.status_code == 200
    assert resp.json()["content"] == "hi"


def test_read_symlink_escape_is_contained(rooted_client, tmp_path, secret_outside_root):
    """A symlink pointing outside the root does not leak its target.

    `resolve()` follows the link, so the jail check sees the real outside path
    and rejects it. Skipped where symlink creation is not permitted.
    """
    link = tmp_path / "escape_link"
    try:
        link.symlink_to(secret_outside_root)
    except (OSError, NotImplementedError):
        pytest.skip("symlink creation not permitted on this platform")

    resp = rooted_client.get("/v1/editor/read", params={"path": "escape_link"})
    assert resp.status_code in (403, 404), resp.text
    assert "leaked" not in resp.text


# ── Path traversal on write ──────────────────────────────────────────────────


@pytest.mark.parametrize(
    "evil_path",
    ["../pwned.txt", "../../pwned.txt", "foo/../../pwned.txt"],
)
def test_write_rejects_traversal_and_creates_no_file(rooted_client, tmp_path, evil_path):
    """A rejected write must create no file anywhere on disk."""
    target = (tmp_path / evil_path).resolve()
    assert not target.exists()  # precondition

    resp = rooted_client.post("/v1/editor/write", json={"path": evil_path, "content": "pwned"})
    assert resp.status_code == 403, resp.text
    assert not target.exists(), "rejected write must not touch the filesystem"


def test_write_serves_legit_in_root_file(rooted_client, tmp_path):
    """A normal in-root write succeeds and lands inside the root."""
    resp = rooted_client.post("/v1/editor/write", json={"path": "sub/dir/note.txt", "content": "ok"})
    assert resp.status_code == 200
    assert (tmp_path / "sub" / "dir" / "note.txt").read_text() == "ok"


# ── Terminal contract: bounded, capped timeout ───────────────────────────────


def test_terminal_request_timeout_is_capped_at_30s():
    """The schema clamps timeout_secs to [1, 30] — a request cannot extend it."""
    from pydantic import ValidationError

    assert TerminalRequest(command="x", timeout_secs=5).timeout_secs == 5
    with pytest.raises(ValidationError):
        TerminalRequest(command="x", timeout_secs=999)
    with pytest.raises(ValidationError):
        TerminalRequest(command="x", timeout_secs=0)


def test_terminal_honors_short_timeout(rooted_client):
    """A long-running command is bounded: it returns within the requested window.

    Uses a 1s cap against a 60s sleep so the timeout path is what returns,
    proving no command can hang the host past its (capped) window.
    """
    import platform
    import time

    cmd = "Start-Sleep -Seconds 60" if platform.system() == "Windows" else "sleep 60"

    start = time.monotonic()
    resp = rooted_client.post("/v1/editor/terminal", json={"command": cmd, "timeout_secs": 1})
    elapsed = time.monotonic() - start

    assert resp.status_code == 200
    body = resp.json()
    assert body["exit_code"] == -1
    assert "tiempo límite" in body["stderr"]
    # Generous ceiling to absorb process-spawn latency, still far under 60s.
    assert elapsed < 30, f"timeout not enforced, took {elapsed:.1f}s"


# ── Encoding robustness ──────────────────────────────────────────────────────


def test_read_utf8_bom_does_not_500(rooted_client, tmp_path):
    """A UTF-8 file with a BOM reads cleanly (no 500)."""
    (tmp_path / "bom.txt").write_bytes(b"\xef\xbb\xbfhola")
    resp = rooted_client.get("/v1/editor/read", params={"path": "bom.txt"})
    assert resp.status_code == 200
    assert "hola" in resp.json()["content"]


def test_read_invalid_utf8_does_not_500(rooted_client, tmp_path):
    """Invalid UTF-8 bytes yield replacement chars, never a 500."""
    (tmp_path / "binary.bin").write_bytes(b"\xff\xfe\x00\x01valid_tail")
    resp = rooted_client.get("/v1/editor/read", params={"path": "binary.bin"})
    assert resp.status_code == 200
    assert "valid_tail" in resp.json()["content"]


@pytest.mark.skipif(sys.platform == "win32", reason="usa pwd/touch")
def test_terminal_runs_in_the_session_folder_and_a_missing_one_fails(rooted_client, tmp_path):
    """Como el host-rs: el panel Git manda la carpeta de la sesión; una que no existe no cae en la raíz."""
    (tmp_path / "proyecto").mkdir()
    for cwd in ("proyecto", str(tmp_path / "proyecto")):
        body = rooted_client.post("/v1/editor/terminal", json={"command": "pwd", "cwd": cwd}).json()
        assert body["exit_code"] == 0, body
        assert body["stdout"].strip() == str((tmp_path / "proyecto").resolve())

    body = rooted_client.post("/v1/editor/terminal", json={"command": "touch corrio.txt", "cwd": "no-existe"}).json()
    assert body["exit_code"] == -1
    assert "no-existe" in body["stderr"]
    assert not (tmp_path / "corrio.txt").exists()


def test_terminal_with_an_unreadable_folder_name_answers_instead_of_500(rooted_client):
    body = rooted_client.post("/v1/editor/terminal", json={"command": "pwd", "cwd": "a\u0000b"}).json()
    assert body["exit_code"] == -1


def test_a_command_does_not_see_the_host_keys(rooted_client, monkeypatch):
    monkeypatch.setenv("DAIMON_API_KEY", "clave-del-host")
    body = rooted_client.post(
        "/v1/editor/terminal", json={"command": "env"}, headers={"X-Daimon-Key": "clave-del-host"}
    ).json()
    assert "PATH=" in body["stdout"]
    assert "clave-del-host" not in body["stdout"]
