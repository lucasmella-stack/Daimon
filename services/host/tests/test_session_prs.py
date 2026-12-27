"""La PR de cada sesión de Código: qué rama se busca, cómo se lee `gh` y que nunca bloquee."""

from __future__ import annotations

import json
import threading
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.agent_kernel import AgentKernelStore, build_agent_kernel_router
from daimon_host.agent_kernel.schemas import SessionCreate
from daimon_host.agent_kernel.session_prs import SessionPrLookup, parse_gh_pr, session_branch


def _gh(state: str, *, draft: bool = False, number: int = 7) -> str:
    return json.dumps([{"number": number, "state": state, "isDraft": draft, "url": f"https://x/pull/{number}"}])


def test_parse_gh_pr_states() -> None:
    assert parse_gh_pr(_gh("OPEN")) == {"number": 7, "state": "open", "url": "https://x/pull/7"}
    assert parse_gh_pr(_gh("OPEN", draft=True))["state"] == "draft"  # type: ignore[index]
    assert parse_gh_pr(_gh("MERGED"))["state"] == "merged"  # type: ignore[index]
    # Cerrada sin mergear, vacía o rota: no hay ícono.
    assert parse_gh_pr(_gh("CLOSED")) is None
    assert parse_gh_pr("[]") is None
    assert parse_gh_pr("no es json") is None


def test_session_branch_prefers_run_branch_and_skips_base(tmp_path: Path) -> None:
    run_session = {"metadata": {"git": {"branch": "daimon/hola-1", "source_root": str(tmp_path)}}}
    assert session_branch(run_session) == (tmp_path, "daimon/hola-1")

    folder = {"workspace": str(tmp_path), "metadata": {}}
    assert session_branch(folder, lambda cmd, cwd: "feat/barra\n") == (tmp_path, "feat/barra")
    assert session_branch(folder, lambda cmd, cwd: "main\n") is None
    assert session_branch({"workspace": "", "metadata": None}) is None
    assert session_branch({"workspace": str(tmp_path / "no-existe")}) is None


class _FakeGh:
    """`gh` de mentira: cuenta las llamadas y puede quedar trabado hasta que se lo suelte."""

    def __init__(self, out: str) -> None:
        self.out = out
        self.calls: list[list[str]] = []
        self.release = threading.Event()
        self.release.set()
        self.done = threading.Event()

    def __call__(self, cmd: list[str], cwd: Path) -> str | None:
        if cmd[:2] == ["git", "branch"]:
            return "feat/x\n"
        self.calls.append(cmd)
        self.release.wait(5)
        self.done.set()
        return self.out


def test_lookup_answers_from_cache_and_refreshes_in_background(tmp_path: Path) -> None:
    gh = _FakeGh(_gh("OPEN", number=398))
    gh.release.clear()  # GitHub tarda: la primera respuesta no puede esperarlo
    lookup = SessionPrLookup(gh)
    session = {"id": "s1", "workspace": str(tmp_path), "metadata": {}}

    assert lookup.lookup(session) is None
    assert lookup.lookup(session) is None  # mientras pregunta, no pregunta dos veces
    gh.release.set()
    assert gh.done.wait(5)
    lookup._pool.shutdown(wait=True)
    assert lookup.lookup(session) == {"number": 398, "state": "open", "url": "https://x/pull/398"}
    assert len(gh.calls) == 1
    assert gh.calls[0][:4] == ["gh", "pr", "list", "--head"] and gh.calls[0][4] == "feat/x"


def test_route_adds_pr_to_listed_sessions(tmp_path: Path) -> None:
    store = AgentKernelStore(tmp_path / "kernel.db")
    store.create_session(SessionCreate(title="Barra", workspace=str(tmp_path), surface="editor"))
    store.create_session(SessionCreate(title="Sin carpeta", workspace="", surface="editor"))

    class Fixed(SessionPrLookup):
        def lookup(self, session):  # type: ignore[override]
            return {"number": 1, "state": "draft", "url": "u"} if session["workspace"] else None

    app = FastAPI()
    app.include_router(build_agent_kernel_router(store, artifact_root=tmp_path, pr_lookup=Fixed()))
    sessions = TestClient(app).get("/v1/agent-kernel/sessions").json()["sessions"]
    by_title = {s["title"]: s for s in sessions}
    assert by_title["Barra"]["pr"] == {"number": 1, "state": "draft", "url": "u"}
    assert "pr" not in by_title["Sin carpeta"]
