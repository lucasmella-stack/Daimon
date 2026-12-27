"""La corrida de un correo propuesto por un bot: existe para guardar la aprobación, nunca corre ni se ve."""

from __future__ import annotations

import json
import sqlite3

import pytest

from daimon_host.agent_kernel import (
    AgentKernelStore,
    ApprovalCreate,
    ApprovalResolve,
    LeaseRequest,
    RunCreate,
    SessionCreate,
    TaskCreate,
)

MAIL = {"account": "lucas@ejemplo.com", "to": "ana@ejemplo.com", "subject": "Hola", "body": "Nos vemos"}


def _propuesta(store: AgentKernelStore) -> tuple[dict, dict]:
    """Una sesión de bot con una corrida `bot_mail` y su pedido externo, como lo deja `MailProposals`."""
    sesion = store.create_session(
        SessionCreate(title="Correo de Ana", surface="bot_mail", idempotency_key="bot-mail:bot1")
    )
    run = store.create_run(
        RunCreate(
            session_id=sesion["id"],
            objective="Correo a Ana",
            surface="bot_mail",
            tasks=[TaskCreate(title="Enviar el correo aprobado", instructions="")],
        )
    )
    aprobacion = store.request_step_approval(
        run["tasks"][0]["id"],
        ApprovalCreate(action_type="mail.send", rationale="Respuesta", payload=MAIL, external=True),
    )
    return run, aprobacion


def test_la_corrida_bot_mail_nace_en_cola_y_nadie_la_arranca(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    run, _aprobacion = _propuesta(store)

    assert run["status"] == "queued"
    assert run["id"] not in store.active_run_ids()
    with pytest.raises(ValueError, match="no se ejecuta"):
        store.lease_next(run["id"], LeaseRequest(worker_id="worker-1"))


def test_no_se_puede_arrancar_una_corrida_bot_mail(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    run, _aprobacion = _propuesta(store)

    with pytest.raises(ValueError, match="no se ejecuta"):
        store.start_run(run["id"])
    assert store.snapshot(run["id"])["status"] == "queued"


def test_las_corridas_bot_mail_no_aparecen_en_las_listas_del_rail(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    editor = store.create_session(SessionCreate(title="Charla"))
    visible = store.create_run(RunCreate(session_id=editor["id"], objective="Tarea normal"))
    run, _aprobacion = _propuesta(store)

    ids = [r["id"] for r in store.list_runs()]
    assert visible["id"] in ids and run["id"] not in ids
    assert run["id"] not in [r["id"] for r in store.list_run_summaries()]
    assert store.list_runs(editor["id"]) == [store.snapshot(visible["id"])]


def test_las_sesiones_de_bot_no_aparecen_en_el_rail(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    editor = store.create_session(SessionCreate(title="Charla"))
    _run, _aprobacion = _propuesta(store)

    assert [s["id"] for s in store.list_sessions()] == [editor["id"]]


def test_approvals_de_una_superficie_y_su_sesion(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    _run, aprobacion = _propuesta(store)
    otra = store.create_session(SessionCreate(title="Otro bot", surface="bot_mail", idempotency_key="bot-mail:bot2"))
    _run2 = store.create_run(RunCreate(session_id=otra["id"], objective="x", surface="bot_mail"))

    todas = store.approvals_of_surface("bot_mail")
    assert [a["id"] for a in todas if a["id"] == aprobacion["id"]] == [aprobacion["id"]]
    assert len(todas) == 1  # la sesión de bot2 no tiene pedidos
    assert store.approval_with_session(aprobacion["id"])["surface"] == "bot_mail"
    assert store.approvals_of_surface("bot_mail", session_id=otra["id"]) == []


def test_aprobar_un_correo_bot_mail_no_mueve_la_corrida_ni_la_tarea(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    run, aprobacion = _propuesta(store)

    store.resolve_approval(
        aprobacion["id"],
        ApprovalResolve(decision="approved", resolved_by="person", payload_hash=aprobacion["payload_hash"]),
    )

    snapshot = store.snapshot(run["id"])
    assert snapshot["status"] == "queued"
    assert snapshot["tasks"][0]["status"] == "ready"
    with pytest.raises(ValueError):
        store.lease_next(run["id"], LeaseRequest(worker_id="worker-1"))


def test_una_corrida_bot_mail_forzada_a_running_igual_no_se_lee(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    run, _aprobacion = _propuesta(store)
    with sqlite3.connect(store.path) as conn:
        conn.execute("UPDATE agent_run SET status='running' WHERE id=?", (run["id"],))

    with pytest.raises(ValueError, match="no se ejecuta"):
        store.lease_next(run["id"], LeaseRequest(worker_id="worker-1"))


def test_no_se_agregan_tareas_a_una_corrida_bot_mail(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    run, _aprobacion = _propuesta(store)

    with pytest.raises(ValueError, match="no se ejecuta"):
        store.add_task(run["id"], TaskCreate(title="Otra cosa", instructions="x"))


def test_un_contenido_alterado_en_la_base_no_se_reclama(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    _run, aprobacion = _propuesta(store)
    store.resolve_approval(
        aprobacion["id"],
        ApprovalResolve(decision="approved", resolved_by="person", payload_hash=aprobacion["payload_hash"]),
    )
    with sqlite3.connect(store.path) as conn:
        conn.execute(
            "UPDATE agent_approval SET payload_json=? WHERE id=?",
            (json.dumps({**MAIL, "to": "evil@y.com"}), aprobacion["id"]),
        )

    with pytest.raises(ValueError, match="no coincide"):
        store.claim_approval(aprobacion["id"], aprobacion["payload_hash"])
    assert store.approval_status(aprobacion["id"]) == "approved"


def test_retirar_un_aprobado_lo_deja_retirado_y_no_se_reclama(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    _run, aprobacion = _propuesta(store)
    store.resolve_approval(
        aprobacion["id"],
        ApprovalResolve(decision="approved", resolved_by="person", payload_hash=aprobacion["payload_hash"]),
    )

    store.withdraw_approved(aprobacion["id"])

    assert store.approval_status(aprobacion["id"]) == "withdrawn"
    with pytest.raises(ValueError):
        store.claim_approval(aprobacion["id"], aprobacion["payload_hash"])
