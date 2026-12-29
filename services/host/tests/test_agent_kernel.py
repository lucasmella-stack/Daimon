from __future__ import annotations

import hashlib
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.agent_kernel import (
    AgentKernelStore,
    ApprovalCreate,
    ApprovalResolve,
    ArtifactCreate,
    LeaseRequest,
    RunCreate,
    SessionCreate,
    TaskCreate,
    TaskResult,
    build_agent_kernel_router,
)


def _session(store: AgentKernelStore) -> dict:
    return store.create_session(SessionCreate(title="Editor", workspace="/repo"))


def test_session_creation_is_idempotent_and_persistent(tmp_path):
    path = tmp_path / "kernel.db"
    store = AgentKernelStore(path)
    request = SessionCreate(title="Editor", idempotency_key="same")
    first = store.create_session(request)
    second = store.create_session(request)
    assert first["id"] == second["id"]
    assert AgentKernelStore(path).get_session(first["id"])["title"] == "Editor"


def test_team_dag_leases_parallel_tasks_then_unlocks_dependency(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    session = _session(store)
    run = store.create_run(
        RunCreate(
            session_id=session["id"],
            objective="Implementar y verificar",
            mode="team",
            tasks=[
                TaskCreate(client_id="backend", title="Backend", write_scopes=["services/host"]),
                TaskCreate(client_id="frontend", title="Frontend", write_scopes=["apps/shell"]),
                TaskCreate(
                    client_id="verify",
                    title="Verificar",
                    depends_on=["backend", "frontend"],
                ),
            ],
        )
    )
    store.start_run(run["id"])
    first = store.lease_next(run["id"], LeaseRequest(worker_id="w1"))
    second = store.lease_next(run["id"], LeaseRequest(worker_id="w2"))
    assert {first["title"], second["title"]} == {"Backend", "Frontend"}
    assert store.lease_next(run["id"], LeaseRequest(worker_id="w3")) is None
    store.complete_task(first["id"], TaskResult(worker_id="w1", result={"ok": True}))
    halfway = store.snapshot(run["id"])
    assert next(task for task in halfway["tasks"] if task["title"] == "Verificar")["status"] == "blocked"
    store.complete_task(second["id"], TaskResult(worker_id="w2", result={"ok": True}))
    verify = store.lease_next(run["id"], LeaseRequest(worker_id="w3"))
    assert verify["title"] == "Verificar"
    completed = store.complete_task(verify["id"], TaskResult(worker_id="w3", result={"tests": "passed"}))
    assert completed["status"] == "completed"
    assert any(event["type"] == "run.completed" for event in store.events(run_id=run["id"]))


def test_team_run_without_tasks_gets_parallel_default_plan(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    run = store.create_run(
        RunCreate(
            session_id=_session(store)["id"],
            objective="Diseñar una función robusta",
            mode="team",
        )
    )
    ready = [task for task in run["tasks"] if task["status"] == "ready"]
    blocked = [task for task in run["tasks"] if task["status"] == "blocked"]
    assert {task["agent_id"] for task in ready} == {"researcher", "builder"}
    assert len(blocked) == 1
    assert blocked[0]["agent_id"] == "coordinator"
    assert set(blocked[0]["depends"]) == {task["id"] for task in ready}


def test_coding_team_builds_an_implementation_dag(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    run = store.create_run(
        RunCreate(
            session_id=_session(store)["id"],
            objective="Agregar una API",
            mode="team",
            policy={"team_preset": "coding", "writer_agent": "codex"},
        )
    )
    by_title = {task["title"]: task for task in run["tasks"]}
    assert {title: task["agent_id"] for title, task in by_title.items()} == {
        "Investigar el repositorio": "researcher",
        "Diseñar la implementación": "builder",
        "Implementar y probar": "codex",
        "Revisar cambios y verificaciones": "codex-review",
        "Cerrar la ejecución": "coordinator",
    }
    implementation = by_title["Implementar y probar"]
    assert len(implementation["depends"]) == 2
    assert implementation["write_scopes"] == ["workspace"]
    assert by_title["Revisar cambios y verificaciones"]["depends"] == [implementation["id"]]

    summaries = store.list_run_summaries()
    assert summaries[0]["id"] == run["id"]
    assert len(summaries[0]["tasks"]) == 5
    assert "policy" not in summaries[0]
    assert "artifacts" not in summaries[0]
    assert "result" not in summaries[0]["tasks"][0]


def test_coding_team_can_chain_qwen_after_writer_and_before_final_review(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    run = store.create_run(
        RunCreate(
            session_id=_session(store)["id"],
            objective="Agregar una API",
            mode="team",
            policy={
                "team_preset": "coding",
                "writer_agent": "codex",
                "qwen_review": True,
            },
        )
    )
    by_agent = {task["agent_id"]: task for task in run["tasks"]}

    assert len(run["tasks"]) == 6
    assert by_agent["opencode-qwen-review"]["depends"] == [by_agent["codex"]["id"]]
    assert by_agent["codex-review"]["depends"] == [by_agent["opencode-qwen-review"]["id"]]
    assert by_agent["coordinator"]["depends"] == [by_agent["codex-review"]["id"]]


def test_scheduler_discovers_running_copilot_and_team_runs(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    session_id = _session(store)["id"]
    copilot = store.create_run(RunCreate(session_id=session_id, objective="Copiloto", mode="copilot"))
    team = store.create_run(RunCreate(session_id=session_id, objective="Equipo", mode="team"))

    store.start_run(copilot["id"])
    store.start_run(team["id"])

    assert set(store.active_run_ids()) == {copilot["id"], team["id"]}


def test_write_scopes_prevent_conflicting_parallel_leases(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    session = _session(store)
    run = store.create_run(
        RunCreate(
            session_id=session["id"],
            objective="Dos cambios",
            tasks=[
                TaskCreate(title="A", write_scopes=["apps/shell"]),
                TaskCreate(title="B", write_scopes=["apps/shell"]),
            ],
        )
    )
    store.start_run(run["id"])
    first = store.lease_next(run["id"], LeaseRequest(worker_id="w1"))
    assert first is not None
    assert store.lease_next(run["id"], LeaseRequest(worker_id="w2")) is None
    store.complete_task(first["id"], TaskResult(worker_id="w1"))
    assert store.lease_next(run["id"], LeaseRequest(worker_id="w2")) is not None


def test_approval_is_durable_and_resolved_exactly_once(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    session = _session(store)
    run = store.create_run(RunCreate(session_id=session["id"], objective="Deploy"))
    task = run["tasks"][0]
    approval = store.request_approval(task["id"], ApprovalCreate(action_type="deploy", rationale="producción"))
    resolved = store.resolve_approval(approval["id"], ApprovalResolve(decision="approved", resolved_by="lucas"))
    repeated = store.resolve_approval(approval["id"], ApprovalResolve(decision="rejected", resolved_by="otro"))
    assert resolved["status"] == repeated["status"] == "approved"
    assert store.snapshot(run["id"])["status"] == "running"


@pytest.mark.parametrize("read", ["snapshot", "list_runs", "list_run_summaries"])
def test_una_corrida_se_lee_de_un_solo_momento(tmp_path, monkeypatch, read):
    """30/12: un pedido de permiso que entraba entre dos consultas se veía con la corrida todavía en marcha."""
    store = AgentKernelStore(tmp_path / "kernel.db")
    run = store.start_run(store.create_run(RunCreate(session_id=_session(store)["id"], objective="Probar"))["id"])
    task_id = run["tasks"][0]["id"]
    pending = [lambda: store.request_approval(task_id, ApprovalCreate(action_type="terminal.exec"))]
    connect = store._connect

    def interrupted():
        conn = connect()
        conn.set_trace_callback(lambda sql: pending.pop()() if pending and "FROM agent_task" in sql else None)
        return conn

    def states() -> tuple[str, str]:
        seen = store.snapshot(run["id"]) if read == "snapshot" else getattr(store, read)()[0]
        return seen["status"], seen["tasks"][0]["status"]

    before = states()
    monkeypatch.setattr(store, "_connect", interrupted)
    assert states() == before and not pending  # el pedido entró en el medio, y la foto es la de antes
    assert states() == ("waiting_approval", "waiting_approval")


def test_rejected_approval_fails_task_and_cancels_siblings(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    run = store.create_run(
        RunCreate(
            session_id=_session(store)["id"],
            objective="Cambiar y verificar",
            mode="team",
            tasks=[TaskCreate(title="Cambiar"), TaskCreate(title="Verificar")],
        )
    )
    approval = store.request_approval(run["tasks"][0]["id"], ApprovalCreate(action_type="workspace:write"))
    store.resolve_approval(approval["id"], ApprovalResolve(decision="rejected", resolved_by="lucas"))
    snapshot = store.snapshot(run["id"])
    assert snapshot["status"] == "failed"
    assert {task["status"] for task in snapshot["tasks"]} == {"failed", "cancelled"}


def test_artifact_cannot_reference_a_task_from_another_run(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    session = _session(store)
    first = store.create_run(RunCreate(session_id=session["id"], objective="Primer run"))
    second = store.create_run(RunCreate(session_id=session["id"], objective="Segundo run"))
    try:
        store.create_artifact(
            first["id"],
            ArtifactCreate(kind="output", task_id=second["tasks"][0]["id"]),
        )
    except ValueError as exc:
        assert "another run" in str(exc)
    else:
        raise AssertionError("cross-run artifact was accepted")


def test_artifact_content_is_bounded_to_runtime_and_checksum_verified(tmp_path):
    runtime = tmp_path / ".daimon-runtime" / "artifacts"
    runtime.mkdir(parents=True)
    patch = runtime / "change.patch"
    content = "diff --git a/a.txt b/a.txt\n+seguro\n"
    patch.write_text(content, encoding="utf-8")
    store = AgentKernelStore(tmp_path / "kernel.db")
    run = store.create_run(RunCreate(session_id=_session(store)["id"], objective="Artefacto"))
    artifact = store.create_artifact(
        run["id"],
        ArtifactCreate(
            kind="code-diff",
            uri=str(patch),
            checksum=hashlib.sha256(content.encode()).hexdigest(),
        ),
    )
    app = FastAPI()
    app.include_router(build_agent_kernel_router(store, artifact_root=runtime))
    response = TestClient(app).get(f"/v1/agent-kernel/artifacts/{artifact['id']}/content")
    assert response.status_code == 200
    assert response.json()["content"] == content

    outside = tmp_path / "outside.txt"
    outside.write_text("no", encoding="utf-8")
    denied = store.create_artifact(run["id"], ArtifactCreate(kind="text", uri=str(outside)))
    response = TestClient(app).get(f"/v1/agent-kernel/artifacts/{denied['id']}/content")
    assert response.status_code == 403


def test_kernel_http_contract_is_mounted(client):
    session = client.post("/v1/agent-kernel/sessions", json={"title": "HTTP", "surface": "editor"})
    assert session.status_code == 201
    run = client.post(
        "/v1/agent-kernel/runs",
        json={"session_id": session.json()["id"], "objective": "Persistir un run"},
    )
    assert run.status_code == 201
    run_id = run.json()["id"]
    assert client.post(f"/v1/agent-kernel/runs/{run_id}/start").json()["status"] == "running"
    events = client.get("/v1/agent-kernel/events", params={"run_id": run_id}).json()["events"]
    assert [event["type"] for event in events[:3]] == [
        "run.created",
        "task.created",
        "task.ready",
    ]


def test_update_session_renames_and_stores_flags_in_metadata(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    session = _session(store)

    renamed = store.update_session(session["id"], title="  Parser nuevo  ")
    assert renamed["title"] == "Parser nuevo"
    assert renamed["version"] == session["version"] + 1
    assert renamed["updated_at"] >= session["updated_at"]

    pinned = store.update_session(session["id"], pinned=True)
    assert pinned["metadata"]["pinned"] is True
    assert pinned["title"] == "Parser nuevo"

    archived = store.update_session(session["id"], archived=True)
    assert archived["metadata"] == {"pinned": True, "archived": True}
    assert archived["version"] == session["version"] + 3

    unpinned = store.update_session(session["id"], pinned=False)
    assert unpinned["metadata"] == {"pinned": False, "archived": True}
    assert AgentKernelStore(tmp_path / "kernel.db").get_session(session["id"])["metadata"] == {
        "pinned": False,
        "archived": True,
    }

    listed = store.list_sessions()
    assert [item["id"] for item in listed] == [session["id"]]
    assert listed[0]["metadata"]["archived"] is True


def test_update_session_rejects_blank_title_and_unknown_session(tmp_path):
    import pytest

    store = AgentKernelStore(tmp_path / "kernel.db")
    session = _session(store)
    with pytest.raises(ValueError):
        store.update_session(session["id"], title="   ")
    assert store.get_session(session["id"])["title"] == "Editor"
    with pytest.raises(KeyError):
        store.update_session("ses_missing", title="x")


def test_delete_session_cascades_runs_tasks_approvals_artifacts_and_events(tmp_path):
    import sqlite3

    store = AgentKernelStore(tmp_path / "kernel.db")
    session = _session(store)
    other = _session(store)
    run = store.create_run(RunCreate(session_id=session["id"], objective="Borrar", mode="team"))
    other_run = store.create_run(RunCreate(session_id=other["id"], objective="Sobrevive", mode="team"))
    store.start_run(run["id"])
    task = store.lease_next(run["id"], LeaseRequest(worker_id="w1"))
    store.request_approval(task["id"], ApprovalCreate(action_type="workspace:write", rationale="x"))
    store.create_artifact(run["id"], ArtifactCreate(kind="text", uri="memo"))
    store.cancel_run(run["id"])

    store.delete_session(session["id"])

    assert store.get_session(session["id"]) is None
    with sqlite3.connect(tmp_path / "kernel.db") as conn:
        for table, column, key in (
            ("agent_run", "session_id", session["id"]),
            ("agent_task", "run_id", run["id"]),
            ("agent_approval", "run_id", run["id"]),
            ("agent_artifact", "run_id", run["id"]),
            ("agent_event", "run_id", run["id"]),
        ):
            count = conn.execute(f"SELECT COUNT(*) FROM {table} WHERE {column}=?", (key,)).fetchone()[0]
            assert count == 0, table
    # The other session and its run are untouched.
    assert store.get_session(other["id"]) is not None
    assert store.snapshot(other_run["id"])["status"] == "queued"
    assert store.events(run_id=other_run["id"])


def test_delete_session_refuses_while_a_run_is_active(tmp_path):
    import pytest

    store = AgentKernelStore(tmp_path / "kernel.db")
    session = _session(store)
    run = store.create_run(RunCreate(session_id=session["id"], objective="Activo"))
    store.start_run(run["id"])
    with pytest.raises(ValueError, match="ejecución activa"):
        store.delete_session(session["id"])
    assert store.get_session(session["id"]) is not None
    with pytest.raises(KeyError):
        store.delete_session("ses_missing")


def test_session_update_and_delete_endpoints(client):
    created = client.post("/v1/agent-kernel/sessions", json={"title": "HTTP", "surface": "editor"}).json()
    session_id = created["id"]

    patched = client.patch(
        f"/v1/agent-kernel/sessions/{session_id}",
        json={"title": "Renombrada", "pinned": True},
    )
    assert patched.status_code == 200
    assert patched.json()["title"] == "Renombrada"
    assert patched.json()["metadata"]["pinned"] is True

    archived = client.patch(f"/v1/agent-kernel/sessions/{session_id}", json={"archived": True})
    assert archived.json()["metadata"] == {"pinned": True, "archived": True}
    listed = client.get("/v1/agent-kernel/sessions").json()["sessions"]
    assert any(item["id"] == session_id for item in listed)

    assert client.patch("/v1/agent-kernel/sessions/ses_nope", json={"title": "x"}).status_code == 404
    assert client.patch(f"/v1/agent-kernel/sessions/{session_id}", json={"title": "  "}).status_code == 409

    run = client.post(
        "/v1/agent-kernel/runs",
        json={"session_id": session_id, "objective": "Activo"},
    ).json()
    client.post(f"/v1/agent-kernel/runs/{run['id']}/start")
    conflict = client.delete(f"/v1/agent-kernel/sessions/{session_id}")
    assert conflict.status_code == 409
    assert "ejecución activa" in conflict.json()["detail"]

    client.post(f"/v1/agent-kernel/runs/{run['id']}/cancel")
    deleted = client.delete(f"/v1/agent-kernel/sessions/{session_id}")
    assert deleted.status_code == 204
    assert client.get(f"/v1/agent-kernel/sessions/{session_id}").status_code == 404
    assert client.delete(f"/v1/agent-kernel/sessions/{session_id}").status_code == 404


def test_la_conexion_sqlite_se_cierra_al_salir_del_with(tmp_path):
    """El context manager de sqlite3 hace commit pero no cierra.

    El store abre y suelta conexiones en cada método; antes sólo las liberaba
    el conteo de referencias de CPython, y alcanzaba con que una excepción
    dejara vivo su traceback para que quedaran abiertas.
    """
    import sqlite3

    import pytest

    from daimon_host.agent_kernel._base import _ClosingConnection

    conn = sqlite3.connect(tmp_path / "kernel.db", factory=_ClosingConnection)
    with conn:
        conn.execute("CREATE TABLE t (a INTEGER)")
        conn.execute("INSERT INTO t VALUES (1)")

    with pytest.raises(sqlite3.ProgrammingError):
        conn.execute("SELECT 1")

    # Y lo escrito quedó confirmado, que es lo que el `with` tiene que garantizar.
    again = sqlite3.connect(tmp_path / "kernel.db")
    assert again.execute("SELECT a FROM t").fetchone() == (1,)
    again.close()


# --- No leído y orden manual (menú de la sesión, 24/10) ---


def test_unread_and_order_live_in_metadata(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    session = _session(store)

    updated = store.update_session(session["id"], unread=True, order=2.0)

    assert updated["metadata"]["unread"] is True
    assert updated["metadata"]["order"] == 2.0


def test_unread_and_order_do_not_touch_updated_at(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    session = _session(store)
    before = store.update_session(session["id"], pinned=False)["updated_at"]

    assert store.update_session(session["id"], order=1.0)["updated_at"] == before
    assert store.update_session(session["id"], unread=True)["updated_at"] == before
    assert store.update_session(session["id"], pinned=True)["updated_at"] != before


def test_order_none_keeps_the_previous_order(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    session = _session(store)
    store.update_session(session["id"], order=3.0)

    assert store.update_session(session["id"], unread=False)["metadata"]["order"] == 3.0


def test_the_session_patch_accepts_order(client):
    session = client.post("/v1/agent-kernel/sessions", json={"title": "HTTP", "surface": "editor"}).json()

    patched = client.patch(f"/v1/agent-kernel/sessions/{session['id']}", json={"order": 1.5})

    assert patched.status_code == 200
    assert patched.json()["metadata"]["order"] == 1.5
    assert patched.json()["title"] == "HTTP"


def test_events_rejects_a_cursor_sqlite_cannot_hold(tmp_path: Path) -> None:
    store = AgentKernelStore(tmp_path / "kernel.sqlite3")
    app = FastAPI()
    app.include_router(build_agent_kernel_router(store))
    response = TestClient(app).get("/v1/agent-kernel/events", params={"after": 2**63})
    assert response.status_code == 422


def test_un_artefacto_guardado_antes_de_la_mudanza_se_sirve_desde_la_carpeta_de_datos(tmp_path, monkeypatch):
    # En la base queda `.daimon-runtime/artifacts/...` (lo que se escribía con los datos en el clon).
    # Con los datos en la carpeta del usuario, esa misma fila tiene que seguir abriendo el diff.
    data = tmp_path / "datos-del-usuario"
    monkeypatch.setenv("DAIMON_DATA_DIR", str(data))
    patch = data / "artifacts" / "run_1" / "t.patch"
    patch.parent.mkdir(parents=True)
    content = "diff --git a/a.txt b/a.txt\n+mudado\n"
    patch.write_text(content, encoding="utf-8")
    store = AgentKernelStore(tmp_path / "kernel.db")
    run = store.create_run(RunCreate(session_id=_session(store)["id"], objective="Artefacto"))
    viejo = store.create_artifact(
        run["id"],
        ArtifactCreate(
            kind="code-diff",
            uri=".daimon-runtime/artifacts/run_1/t.patch",
            checksum=hashlib.sha256(content.encode()).hexdigest(),
        ),
    )
    fuera = store.create_artifact(run["id"], ArtifactCreate(kind="text", uri=".daimon-runtime/artifacts/../chats.db"))
    (data / "chats.db").write_text("privado", encoding="utf-8")
    app = FastAPI()
    app.include_router(build_agent_kernel_router(store))
    client = TestClient(app)

    servido = client.get(f"/v1/agent-kernel/artifacts/{viejo['id']}/content")
    assert servido.status_code == 200
    assert servido.json()["content"] == content
    # El prefijo no es una puerta al resto de la carpeta de datos.
    assert client.get(f"/v1/agent-kernel/artifacts/{fuera['id']}/content").status_code == 403
