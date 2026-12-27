"""Un correo propuesto (corrida `bot_mail`) no se lee por la API del kernel.

El cuerpo del correo vive en la aprobación. Por HTTP, ni el detalle de la corrida, ni sus
eventos, ni su sesión, ni su artefacto, ni el pedido en sí se muestran o se mueven: todo da 404
o queda fuera de la lista. El que aprueba es el bot, por el store, no por estas rutas.
"""

from __future__ import annotations

import os
import sqlite3
import stat
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.agent_kernel import (
    AgentKernelStore,
    ApprovalCreate,
    ApprovalResolve,
    ArtifactCreate,
    RunCreate,
    SessionCreate,
    TaskCreate,
    build_agent_kernel_router,
)

CUERPO = "Texto que no debe salir por la API del kernel"
MAIL = {"account": "lucas@ejemplo.com", "to": "ana@ejemplo.com", "subject": "Hola", "body": CUERPO}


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
        ApprovalCreate(action_type="mail.send", rationale="Hola", payload=MAIL, external=True),
    )
    return run, aprobacion


@pytest.fixture
def rig(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    editor = store.create_session(SessionCreate(title="Charla"))
    visible = store.create_run(RunCreate(session_id=editor["id"], objective="Tarea normal"))
    run, aprobacion = _propuesta(store)
    runtime = tmp_path / "runtime" / "artifacts"
    runtime.mkdir(parents=True)
    app = FastAPI()
    app.include_router(build_agent_kernel_router(store, artifact_root=runtime))
    return {
        "store": store,
        "client": TestClient(app),
        "visible": visible,
        "run": run,
        "aprobacion": aprobacion,
        "runtime": runtime,
        "editor": editor,
    }


def test_el_detalle_de_una_corrida_bot_mail_es_404(rig):
    client, run, visible = rig["client"], rig["run"], rig["visible"]

    assert client.get(f"/v1/agent-kernel/runs/{run['id']}").status_code == 404
    assert client.get(f"/v1/agent-kernel/runs/{visible['id']}").status_code == 200


def test_los_eventos_no_revelan_las_corridas_bot_mail(rig):
    client, run, visible = rig["client"], rig["run"], rig["visible"]

    todos = client.get("/v1/agent-kernel/events", params={"limit": 2000})
    assert todos.status_code == 200
    eventos = todos.json()["events"]
    assert visible["id"] in {e["run_id"] for e in eventos}, "la prueba necesita eventos visibles"
    assert run["id"] not in {e["run_id"] for e in eventos}
    assert CUERPO not in todos.text

    por_corrida = client.get("/v1/agent-kernel/events", params={"run_id": run["id"]})
    assert por_corrida.json() == {"events": []}


def test_el_store_filtra_los_eventos_de_bot_mail(rig):
    store, run, visible = rig["store"], rig["run"], rig["visible"]

    assert store.events(0, run["id"]) == []
    assert run["id"] not in {e["run_id"] for e in store.events(0)}
    assert visible["id"] in {e["run_id"] for e in store.events(0)}


def test_los_pasos_de_una_tarea_de_bot_mail_son_404(rig):
    client, store, run, visible = rig["client"], rig["store"], rig["run"], rig["visible"]
    oculta = store.snapshot(run["id"])["tasks"][0]["id"]
    a_la_vista = store.snapshot(visible["id"])["tasks"][0]["id"]

    assert client.get(f"/v1/agent-kernel/tasks/{oculta}/steps").status_code == 404
    assert client.get(f"/v1/agent-kernel/tasks/{a_la_vista}/steps").json() == {"steps": []}


def test_la_aprobacion_de_un_correo_bot_mail_no_se_mueve_por_la_api(rig):
    client, store, aprobacion = rig["client"], rig["store"], rig["aprobacion"]
    ruta = f"/v1/agent-kernel/approvals/{aprobacion['id']}"

    rechazo = client.patch(ruta, json={"decision": "rejected", "resolved_by": "person"})
    assert rechazo.status_code == 404
    assert CUERPO not in rechazo.text
    claim = client.post(f"{ruta}/claim", json={"payload_hash": aprobacion["payload_hash"]})
    assert claim.status_code == 404
    assert CUERPO not in claim.text
    finish = client.post(f"{ruta}/finish", json={"outcome": "done"})
    assert finish.status_code == 404

    assert store.approval_status(aprobacion["id"]) == "pending"


def test_la_sesion_de_un_correo_bot_mail_no_se_abre_por_la_api(rig):
    client, store, run = rig["client"], rig["store"], rig["run"]
    sesion_id = store.snapshot(run["id"])["session_id"]

    assert client.get(f"/v1/agent-kernel/sessions/{sesion_id}").status_code == 404
    assert client.get(f"/v1/agent-kernel/sessions/{rig['editor']['id']}").status_code == 200


def test_el_contenido_de_un_artefacto_de_bot_mail_es_404(rig):
    client, store, run, runtime = rig["client"], rig["store"], rig["run"], rig["runtime"]
    archivo = runtime / "correo.txt"
    archivo.write_text(CUERPO, encoding="utf-8")
    artefacto = store.create_artifact(run["id"], ArtifactCreate(kind="text", uri=str(archivo)))

    respuesta = client.get(f"/v1/agent-kernel/artifacts/{artefacto['id']}/content")
    assert respuesta.status_code == 404
    assert CUERPO not in respuesta.text


def test_la_base_del_kernel_queda_privada_aunque_venga_de_antes(tmp_path):
    """La base, su WAL y su memoria compartida son 0600: el cuerpo del correo no queda legible
    para otros usuarios, y una base vieja (0644) se endurece al arrancar."""
    path = tmp_path / "kernel.db"
    vieja = sqlite3.connect(path)
    vieja.execute("CREATE TABLE restos(x)")
    vieja.commit()
    vieja.close()
    os.chmod(path, 0o644)

    store = AgentKernelStore(path)
    store.create_session(SessionCreate(title="Charla"))

    for archivo in (path, Path(f"{path}-wal"), Path(f"{path}-shm")):
        assert archivo.exists(), archivo
        assert stat.S_IMODE(archivo.stat().st_mode) == 0o600, archivo


def _envejecer(store: AgentKernelStore, aprobacion_id: str, dias: int) -> None:
    """Pone el pedido `dias` días atrás (creación y cierre), como si hubiera pasado el tiempo."""
    viejo = (datetime.now(UTC) - timedelta(days=dias)).isoformat()
    with sqlite3.connect(store.path) as conn:
        conn.execute(
            "UPDATE agent_approval SET created_at=?, resolved_at=? WHERE id=?",
            (viejo, viejo, aprobacion_id),
        )


def _cuerpo(store: AgentKernelStore, aprobacion_id: str) -> dict:
    return store.approval_with_session(aprobacion_id)["payload"]


def test_el_cuerpo_de_un_correo_cerrado_hace_mas_de_30_dias_sale_de_la_base(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    _run, descartado = _propuesta(store)
    store.resolve_approval(descartado["id"], ApprovalResolve(decision="rejected", resolved_by="person"))
    _run2, enviado = _propuesta(store)
    store.resolve_approval(
        enviado["id"], ApprovalResolve(decision="approved", resolved_by="person", payload_hash=enviado["payload_hash"])
    )
    store.claim_approval(enviado["id"], enviado["payload_hash"])
    store.finish_approval(enviado["id"], "done")
    _run3, reciente = _propuesta(store)
    store.resolve_approval(reciente["id"], ApprovalResolve(decision="rejected", resolved_by="person"))
    _run4, pendiente = _propuesta(store)
    for aprobacion in (descartado, enviado, pendiente):
        _envejecer(store, aprobacion["id"], 31)
    _envejecer(store, reciente["id"], 1)

    assert store.purge_closed_mail_bodies() == 2

    for aprobacion in (descartado, enviado):
        datos = _cuerpo(store, aprobacion["id"])
        assert datos["body"] == ""
        assert datos["to"] == MAIL["to"] and datos["subject"] == MAIL["subject"]
    assert _cuerpo(store, reciente["id"])["body"] == CUERPO
    assert _cuerpo(store, pendiente["id"])["body"] == CUERPO
    assert store.purge_closed_mail_bodies() == 0


def test_la_limpieza_no_toca_pedidos_que_no_son_de_correo(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    editor = store.create_session(SessionCreate(title="Charla"))
    corrida = store.create_run(
        RunCreate(session_id=editor["id"], objective="Tarea", tasks=[TaskCreate(title="t", instructions="")])
    )
    pedido = store.request_step_approval(
        corrida["tasks"][0]["id"],
        ApprovalCreate(action_type="workspace:write", rationale="Escribir", payload={"body": "NO-TOCAR"}),
    )
    store.resolve_approval(pedido["id"], ApprovalResolve(decision="rejected", resolved_by="person"))
    _envejecer(store, pedido["id"], 90)

    assert store.purge_closed_mail_bodies() == 0
    assert _cuerpo(store, pedido["id"])["body"] == "NO-TOCAR"


def _pedidos_de_la_tarea(store: AgentKernelStore, tarea_id: str) -> int:
    with sqlite3.connect(store.path) as conn:
        return conn.execute("SELECT COUNT(*) FROM agent_approval WHERE task_id=?", (tarea_id,)).fetchone()[0]


def test_pedir_aprobacion_sobre_una_tarea_bot_mail_es_404_y_no_escribe(rig):
    """Un proceso local no mete una tarjeta en la charla del bot: la tarea de un correo propuesto
    da 404, igual que una tarea inexistente, y no se agrega ningún pedido."""
    client, store, run = rig["client"], rig["store"], rig["run"]
    tarea_id = run["tasks"][0]["id"]
    antes = _pedidos_de_la_tarea(store, tarea_id)

    respuesta = client.post(
        f"/v1/agent-kernel/tasks/{tarea_id}/approvals",
        json={"action_type": "workspace:write", "rationale": "Otro pedido", "payload": {"body": "x"}},
    )

    assert respuesta.status_code == 404
    assert _pedidos_de_la_tarea(store, tarea_id) == antes


def test_pedir_aprobacion_sobre_una_tarea_normal_sigue_funcionando(rig):
    client, store, editor = rig["client"], rig["store"], rig["editor"]
    corrida = store.create_run(
        RunCreate(
            session_id=editor["id"],
            objective="Tarea normal",
            tasks=[TaskCreate(title="Escribir", instructions="")],
        )
    )
    tarea_id = corrida["tasks"][0]["id"]

    respuesta = client.post(
        f"/v1/agent-kernel/tasks/{tarea_id}/approvals",
        json={"action_type": "workspace:write", "rationale": "Escribir", "payload": {"path": "a.txt"}},
    )

    assert respuesta.status_code == 201
    assert _pedidos_de_la_tarea(store, tarea_id) == 1
