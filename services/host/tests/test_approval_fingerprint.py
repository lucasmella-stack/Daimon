"""Aprobación con huella: lo que sale de la máquina se aprueba tal cual se vio, a tiempo y una vez."""

from __future__ import annotations

import socket
import sqlite3
import subprocess
import sys
import threading
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.agent_kernel import (
    AgentKernelStore,
    ApprovalCreate,
    ApprovalResolve,
    RunCreate,
    SessionCreate,
    build_agent_kernel_router,
)
from daimon_host.agent_kernel.approvals import EXTERNAL_APPROVAL_TTL, approval_fingerprint
from daimon_host.approval_key import (
    APPROVAL_HEADER,
    approval_key_path,
    ensure_approval_key,
)

MAIL = {"account": "lucas@ejemplo.com", "to": "ana@ejemplo.com", "subject": "Hola", "body": "¿Nos vemos el jueves?"}


def _external(store: AgentKernelStore, payload: dict | None = None) -> tuple[dict, dict]:
    session = store.create_session(SessionCreate(title="Bots"))
    run = store.create_run(RunCreate(session_id=session["id"], objective="Mandar un correo"))
    approval = store.request_approval(
        run["tasks"][0]["id"],
        ApprovalCreate(action_type="mail:send", rationale="Contestarle a Ana", payload=payload or MAIL, external=True),
    )
    return run, approval


def _approve(store: AgentKernelStore, approval: dict, fingerprint: str | None = None) -> dict:
    return store.resolve_approval(
        approval["id"],
        ApprovalResolve(decision="approved", resolved_by="lucas", payload_hash=fingerprint or approval["payload_hash"]),
    )


def _age(store: AgentKernelStore, approval_id: str, by: timedelta) -> None:
    """Corre el vencimiento hacia atrás, como si el pedido tuviera `by` de antigüedad."""
    with sqlite3.connect(store.path) as conn:
        expired = (datetime.now(UTC) + EXTERNAL_APPROVAL_TTL - by).isoformat()
        conn.execute("UPDATE agent_approval SET expires_at=? WHERE id=?", (expired, approval_id))


def test_un_pedido_externo_guarda_la_huella_de_lo_que_pide(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    _run, approval = _external(store)

    assert approval["payload_hash"] == approval_fingerprint("mail:send", MAIL)
    assert approval["expires_at"]
    # La huella no depende del orden de las claves: es la del contenido.
    assert approval_fingerprint("mail:send", dict(reversed(MAIL.items()))) == approval["payload_hash"]
    assert approval_fingerprint("mail:send", {**MAIL, "to": "otro@ejemplo.com"}) != approval["payload_hash"]


def test_aprobar_con_otra_huella_falla_y_no_cambia_nada(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    run, approval = _external(store)

    with pytest.raises(ValueError, match="no es lo que se pidió"):
        _approve(store, approval, approval_fingerprint("mail:send", {**MAIL, "to": "otro@ejemplo.com"}))
    with pytest.raises(ValueError, match="no es lo que se pidió"):
        store.resolve_approval(approval["id"], ApprovalResolve(decision="approved", resolved_by="lucas"))

    assert store.approval_status(approval["id"]) == "pending"
    assert _approve(store, approval)["status"] == "approved"
    assert store.snapshot(run["id"])["status"] == "running"


def test_rechazar_no_pide_huella(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    _run, approval = _external(store)

    rejected = store.resolve_approval(approval["id"], ApprovalResolve(decision="rejected", resolved_by="lucas"))

    assert rejected["status"] == "rejected"


def test_aprobar_un_pedido_vencido_falla_y_lo_deja_vencido(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    run, approval = _external(store)
    _age(store, approval["id"], EXTERNAL_APPROVAL_TTL + timedelta(seconds=1))

    with pytest.raises(ValueError, match="venció"):
        _approve(store, approval)

    assert store.approval_status(approval["id"]) == "expired"
    snapshot = store.snapshot(run["id"])
    assert snapshot["status"] == "failed"
    assert [e["type"] for e in store.events(run_id=run["id"]) if e["type"].startswith("approval.")][
        -1
    ] == "approval.expired"


def test_un_pedido_aprobado_se_ejecuta_una_sola_vez(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    _run, approval = _external(store)
    _approve(store, approval)

    claimed = store.claim_approval(approval["id"], approval["payload_hash"])
    assert claimed["status"] == "executing"
    with pytest.raises(ValueError, match="no se puede ejecutar"):
        store.claim_approval(approval["id"], approval["payload_hash"])

    done = store.finish_approval(approval["id"], "done")
    assert done["status"] == "done"
    with pytest.raises(ValueError):
        store.finish_approval(approval["id"], "failed")


def test_dos_reclamos_a_la_vez_sólo_uno_ejecuta(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    _run, approval = _external(store)
    _approve(store, approval)
    results: list[str] = []
    barrier = threading.Barrier(2)

    def claim() -> None:
        barrier.wait()
        try:
            store.claim_approval(approval["id"], approval["payload_hash"])
            results.append("ok")
        except ValueError:
            results.append("no")

    threads = [threading.Thread(target=claim) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(results) == ["no", "ok"]


def test_no_se_ejecuta_lo_que_no_se_aprobó_ni_con_otra_huella(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    _run, approval = _external(store)

    with pytest.raises(ValueError):
        store.claim_approval(approval["id"], approval["payload_hash"])
    _approve(store, approval)
    with pytest.raises(ValueError):
        store.claim_approval(approval["id"], approval_fingerprint("mail:send", {**MAIL, "body": "Otra cosa"}))
    assert store.approval_status(approval["id"]) == "approved"


def _dead_pid() -> int:
    """El pid de un proceso que ya terminó."""
    child = subprocess.Popen([sys.executable, "-c", "pass"])
    child.wait()
    return child.pid


def test_lo_que_quedó_ejecutando_al_caerse_queda_incierto_y_no_se_reintenta(tmp_path):
    path = tmp_path / "kernel.db"
    store = AgentKernelStore(path)
    run, approval = _external(store)
    _approve(store, approval)
    store.claim_approval(approval["id"], approval["payload_hash"])
    # Lo reclamó un host que se cayó.
    with sqlite3.connect(path) as conn:
        conn.execute(
            "UPDATE agent_approval SET claimed_by=? WHERE id=?",
            (f"{socket.gethostname()}:{_dead_pid()}", approval["id"]),
        )

    # El host arranca de nuevo con un envío a medias.
    restarted = AgentKernelStore(path)
    recovered = restarted.recover_interrupted_approvals()

    assert recovered == [approval["id"]]
    assert restarted.approval_status(approval["id"]) == "outcome_unknown"
    with pytest.raises(ValueError):
        restarted.claim_approval(approval["id"], approval["payload_hash"])
    assert "approval.outcome_unknown" in [e["type"] for e in restarted.events(run_id=run["id"])]


def test_una_base_anterior_gana_las_columnas_sin_perder_aprobaciones(tmp_path):
    path = tmp_path / "kernel.db"
    store = AgentKernelStore(path)
    session = store.create_session(SessionCreate(title="Editor"))
    run = store.create_run(RunCreate(session_id=session["id"], objective="Deploy"))
    old = store.request_approval(run["tasks"][0]["id"], ApprovalCreate(action_type="deploy"))
    with sqlite3.connect(path) as conn:
        for column in ("payload_hash", "expires_at", "outcome", "claimed_by"):
            conn.execute(f"ALTER TABLE agent_approval DROP COLUMN {column}")

    reopened = AgentKernelStore(path)

    assert reopened.approval_status(old["id"]) == "pending"
    resolved = reopened.resolve_approval(old["id"], ApprovalResolve(decision="approved", resolved_by="lucas"))
    assert resolved["status"] == "approved"
    assert resolved["payload_hash"] is None


def test_las_rutas_devuelven_409_ante_huella_ajena_y_ejecutan_una_vez(tmp_path, monkeypatch):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))  # la clave de aprobación va acá, aislada
    ensure_approval_key()
    clave = {APPROVAL_HEADER: approval_key_path().read_text(encoding="utf-8").strip()}
    store = AgentKernelStore(tmp_path / "kernel.db")
    app = FastAPI()
    app.include_router(build_agent_kernel_router(store))
    client = TestClient(app)
    _run, approval = _external(store)
    base = f"/v1/agent-kernel/approvals/{approval['id']}"

    # Con la cabecera correcta, la huella ajena sigue siendo 409: la clave no reemplaza la huella.
    wrong = client.patch(base, json={"decision": "approved", "payload_hash": "0" * 64}, headers=clave)
    assert wrong.status_code == 409
    assert (
        client.patch(
            base, json={"decision": "approved", "payload_hash": approval["payload_hash"]}, headers=clave
        ).status_code
        == 200
    )
    assert (
        client.post(f"{base}/claim", json={"payload_hash": approval["payload_hash"]}, headers=clave).json()["status"]
        == "executing"
    )
    assert (
        client.post(f"{base}/claim", json={"payload_hash": approval["payload_hash"]}, headers=clave).status_code == 409
    )
    assert client.post(f"{base}/finish", json={"outcome": "done"}, headers=clave).json()["status"] == "done"


def test_otro_host_vivo_sobre_la_misma_base_no_le_marca_incierto_un_envío_en_curso(tmp_path):
    """Un host de prueba que abre la misma base no puede pisar lo que el otro está mandando."""
    path = tmp_path / "kernel.db"
    store = AgentKernelStore(path)
    _run, approval = _external(store)
    _approve(store, approval)
    store.claim_approval(approval["id"], approval["payload_hash"])  # lo reclama este proceso, vivo

    assert AgentKernelStore(path).recover_interrupted_approvals() == []
    assert store.finish_approval(approval["id"], "done")["status"] == "done"


def test_un_sí_vencido_no_se_ejecuta(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    _run, approval = _external(store)
    _approve(store, approval)
    _age(store, approval["id"], EXTERNAL_APPROVAL_TTL + timedelta(days=1))

    with pytest.raises(ValueError, match="venció"):
        store.claim_approval(approval["id"], approval["payload_hash"])

    assert store.approval_status(approval["id"]) == "expired"
    assert not store.approved_for_task(approval["task_id"], "mail:send")


def test_un_run_cancelado_no_reclama_un_pedido_ya_aprobado(tmp_path):
    """Aprobado y después cancelado el run: el correo no sale, y el reclamo no deja nada `executing`."""
    store = AgentKernelStore(tmp_path / "kernel.db")
    run, approval = _external(store)
    _approve(store, approval)

    store.cancel_run(run["id"])

    with pytest.raises(ValueError, match="no se puede ejecutar"):
        store.claim_approval(approval["id"], approval["payload_hash"])
    assert store.approval_status(approval["id"]) == "approved"
