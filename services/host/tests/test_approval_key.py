"""La clave de aprobación: sólo la ventana de Daimon aprueba un pedido que sale de la máquina.

Un pedido externo (lleva huella) se aprueba, reclama o cierra sólo con la cabecera
`x-daimon-approval` igual al contenido de `approval.key`. Sin ella el pedido queda como estaba.
"""

from __future__ import annotations

import logging
import os
import re
import sqlite3
import stat

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from daimon_host.agent_kernel import (
    AgentKernelStore,
    ApprovalCreate,
    ApprovalResolve,
    RunCreate,
    SessionCreate,
    build_agent_kernel_router,
)
from daimon_host.agent_kernel.approvals import approval_fingerprint
from daimon_host.agents.sandbox import secret_paths
from daimon_host.approval_key import (
    APPROVAL_HEADER,
    approval_header_ok,
    approval_key_path,
    ensure_approval_key,
)
from daimon_host.backends import StubBackend
from daimon_host.server import create_app

CLAVE_DE_PRUEBA = "clave-de-prueba-no-real"
MAIL = {"account": "lucas@ejemplo.com", "to": "ana@ejemplo.com", "subject": "Hola", "body": "¿Nos vemos el jueves?"}
PUERTO = "9911"


def _clave() -> str:
    return approval_key_path().read_text(encoding="utf-8").strip()


def _externo(store: AgentKernelStore) -> dict:
    session = store.create_session(SessionCreate(title="Bots"))
    run = store.create_run(RunCreate(session_id=session["id"], objective="Mandar un correo"))
    return store.request_approval(
        run["tasks"][0]["id"],
        ApprovalCreate(action_type="mail:send", rationale="Contestarle a Ana", payload=MAIL, external=True),
    )


def _no_externo(store: AgentKernelStore) -> dict:
    session = store.create_session(SessionCreate(title="Equipo"))
    run = store.create_run(RunCreate(session_id=session["id"], objective="Tocar un archivo"))
    return store.request_approval(
        run["tasks"][0]["id"],
        ApprovalCreate(action_type="workspace:write", rationale="Aplicar el cambio", payload={"path": "a.py"}),
    )


def _crear_host(tmp_path, monkeypatch):
    """El host entero con todo aislado: ni ~/.config/daimon, ni red, ni el mismo kernel de otro test."""
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    monkeypatch.setenv("DAIMON_BOTS_DB", str(tmp_path / "bots.db"))
    monkeypatch.setenv("DAIMON_AGENT_KERNEL_DB", str(tmp_path / "agent-kernel.db"))
    monkeypatch.setenv("DAIMON_MISMEM_URL", "http://127.0.0.1:9")
    monkeypatch.setenv("DAIMON_BOTS_CLOCK", "0")
    monkeypatch.delenv("DAIMON_HOST_RS_URL", raising=False)
    monkeypatch.setenv("DAIMON_HOST_PORT", PUERTO)
    monkeypatch.setenv("DAIMON_API_KEY", CLAVE_DE_PRUEBA)
    return create_app(local_backend=StubBackend(), cloud_backend=None, config_path=tmp_path / "host.json")


@pytest.fixture
def host(tmp_path, monkeypatch):
    return _crear_host(tmp_path, monkeypatch)


def _estado_del_run(store, run_id: str) -> str:
    with sqlite3.connect(store.path) as conn:
        return conn.execute("SELECT status FROM agent_run WHERE id=?", (run_id,)).fetchone()[0]


def _poner_estado_del_run(store, run_id: str, estado: str) -> None:
    with sqlite3.connect(store.path) as conn:
        conn.execute("UPDATE agent_run SET status=? WHERE id=?", (estado, run_id))


def _cliente(app) -> TestClient:
    # Peer loopback, sin Origin: el camino de un proceso local, el que no debe aprobar nada externo.
    return TestClient(app, base_url=f"http://127.0.0.1:{PUERTO}", client=("127.0.0.1", 40000))


# --- el archivo ------------------------------------------------------------


def test_el_archivo_nace_privado_y_no_se_pisa(tmp_path, monkeypatch):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    ensure_approval_key()

    path = approval_key_path()
    assert path == tmp_path / "appdata" / "daimon" / "approval.key"
    assert re.fullmatch(r"[0-9a-f]{64}", _clave())
    if os.name == "posix":
        assert stat.S_IMODE(path.stat().st_mode) == 0o600

    primera = _clave()
    ensure_approval_key()
    assert _clave() == primera


def test_una_clave_vacia_o_rota_se_reemplaza_por_una_nueva(tmp_path, monkeypatch):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    approval_key_path().parent.mkdir(parents=True)
    approval_key_path().write_text("", encoding="utf-8")

    ensure_approval_key()

    assert re.fullmatch(r"[0-9a-f]{64}", _clave())


def test_la_clave_queda_donde_el_agente_no_llega(tmp_path, monkeypatch):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    assert any(approval_key_path().is_relative_to(secreto) for secreto in secret_paths())


# --- la comparación --------------------------------------------------------


def test_sin_archivo_ninguna_cabecera_vale(tmp_path, monkeypatch):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    assert approval_header_ok("cualquier-cosa") is False
    assert approval_header_ok("") is False
    assert approval_header_ok(None) is False


def test_con_archivo_vacio_la_cabecera_vacia_no_coincide(tmp_path, monkeypatch):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    approval_key_path().parent.mkdir(parents=True)
    approval_key_path().write_text("", encoding="utf-8")

    assert approval_header_ok("") is False
    assert approval_header_ok(None) is False


def test_solo_la_clave_exacta_vale_y_un_texto_raro_no_rompe(tmp_path, monkeypatch):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    ensure_approval_key()
    clave = _clave()

    assert approval_header_ok(clave) is True
    assert approval_header_ok(clave[:-1]) is False
    assert approval_header_ok("0" * 64) is False
    assert approval_header_ok(clave + " ") is False
    assert approval_header_ok("ñandú-" + clave) is False  # no debe lanzar TypeError


# --- las rutas ------------------------------------------------------------


def test_sin_la_cabecera_no_se_aprueba_un_externo_y_queda_como_estaba(host):
    store = host.state.agent_kernel
    aprobacion = _externo(store)
    base = f"/v1/agent-kernel/approvals/{aprobacion['id']}"
    cliente = _cliente(host)

    r = cliente.patch(base, json={"decision": "approved", "payload_hash": aprobacion["payload_hash"]})

    assert r.status_code == 403
    assert store.approval_status(aprobacion["id"]) == "pending"


def test_con_una_cabecera_equivocada_no_se_aprueba_y_no_la_repite(host):
    store = host.state.agent_kernel
    aprobacion = _externo(store)
    base = f"/v1/agent-kernel/approvals/{aprobacion['id']}"
    inventada = "secreto-inventado-xyz"

    r = _cliente(host).patch(
        base,
        json={"decision": "approved", "payload_hash": aprobacion["payload_hash"]},
        headers={APPROVAL_HEADER: inventada},
    )

    assert r.status_code == 403
    assert inventada not in r.text
    assert store.approval_status(aprobacion["id"]) == "pending"


def test_tampoco_sirve_la_clave_de_la_api_ni_el_loopback(host):
    """La X-Daimon-Key correcta y un proceso local no bastan: la aprobación pide su propia cabecera."""
    store = host.state.agent_kernel
    aprobacion = _externo(store)
    base = f"/v1/agent-kernel/approvals/{aprobacion['id']}"

    r = _cliente(host).patch(
        base,
        json={"decision": "approved", "payload_hash": aprobacion["payload_hash"]},
        headers={"X-Daimon-Key": CLAVE_DE_PRUEBA},
    )

    assert r.status_code == 403
    assert store.approval_status(aprobacion["id"]) == "pending"


def test_con_la_cabecera_correcta_se_aprueba(host):
    store = host.state.agent_kernel
    aprobacion = _externo(store)
    base = f"/v1/agent-kernel/approvals/{aprobacion['id']}"

    r = _cliente(host).patch(
        base,
        json={"decision": "approved", "resolved_by": "lucas", "payload_hash": aprobacion["payload_hash"]},
        headers={APPROVAL_HEADER: _clave()},
    )

    assert r.status_code == 200
    assert r.json()["status"] == "approved"


def test_claim_y_finish_de_un_externo_tambien_piden_la_cabecera(host):
    store = host.state.agent_kernel
    aprobacion = _externo(store)
    base = f"/v1/agent-kernel/approvals/{aprobacion['id']}"
    cliente = _cliente(host)
    cabecera = {APPROVAL_HEADER: _clave()}
    cliente.patch(
        base,
        json={"decision": "approved", "payload_hash": aprobacion["payload_hash"]},
        headers=cabecera,
    )

    sin = cliente.post(f"{base}/claim", json={"payload_hash": aprobacion["payload_hash"]})
    assert sin.status_code == 403
    assert store.approval_status(aprobacion["id"]) == "approved"

    assert (
        cliente.post(f"{base}/claim", json={"payload_hash": aprobacion["payload_hash"]}, headers=cabecera).status_code
        == 200
    )
    assert cliente.post(f"{base}/finish", json={"outcome": "done"}).status_code == 403
    assert store.approval_status(aprobacion["id"]) == "executing"

    assert cliente.post(f"{base}/finish", json={"outcome": "done"}, headers=cabecera).json()["status"] == "done"


def test_un_agente_no_se_aprueba_a_si_mismo_un_cambio_de_archivos(host):
    """Un paso del Equipo o un cambio de archivo no sale de la máquina, pero aprobarlo también pide la cabecera."""
    store = host.state.agent_kernel
    aprobacion = _no_externo(store)
    base = f"/v1/agent-kernel/approvals/{aprobacion['id']}"
    cliente = _cliente(host)

    sin = cliente.patch(base, json={"decision": "approved", "resolved_by": "agente"})
    assert sin.status_code == 403
    assert store.approval_status(aprobacion["id"]) == "pending"

    r = cliente.patch(base, json={"decision": "approved", "resolved_by": "lucas"}, headers={APPROVAL_HEADER: _clave()})
    assert r.status_code == 200
    assert r.json()["status"] == "approved"


def test_rechazar_un_cambio_de_archivos_no_pide_la_cabecera(host):
    store = host.state.agent_kernel
    aprobacion = _no_externo(store)

    r = _cliente(host).patch(f"/v1/agent-kernel/approvals/{aprobacion['id']}", json={"decision": "rejected"})

    assert r.status_code == 200
    assert store.approval_status(aprobacion["id"]) == "rejected"


@pytest.mark.parametrize("estado", ["approved", "executing", "done", "outcome_unknown"])
def test_una_sesion_con_un_correo_que_pudo_salir_no_se_borra(host, estado):
    store = host.state.agent_kernel
    aprobacion = _externo(store)
    with store._connect() as conn:
        conn.execute("UPDATE agent_approval SET status=? WHERE id=?", (estado, aprobacion["id"]))
        conn.execute("UPDATE agent_run SET status='completed' WHERE id=?", (aprobacion["run_id"],))
        sesion = conn.execute("SELECT session_id FROM agent_run WHERE id=?", (aprobacion["run_id"],)).fetchone()[0]

    r = _cliente(host).delete(f"/v1/agent-kernel/sessions/{sesion}")

    assert r.status_code == 409
    assert store.approval_status(aprobacion["id"]) == estado


def test_una_sesion_con_un_correo_rechazado_se_borra(host):
    store = host.state.agent_kernel
    aprobacion = _externo(store)
    with store._connect() as conn:
        conn.execute("UPDATE agent_approval SET status='rejected' WHERE id=?", (aprobacion["id"],))
        conn.execute("UPDATE agent_run SET status='completed' WHERE id=?", (aprobacion["run_id"],))
        sesion = conn.execute("SELECT session_id FROM agent_run WHERE id=?", (aprobacion["run_id"],)).fetchone()[0]

    assert _cliente(host).delete(f"/v1/agent-kernel/sessions/{sesion}").status_code == 204


def test_un_pedido_inexistente_sigue_en_404_con_o_sin_cabecera(host):
    cliente = _cliente(host)
    base = "/v1/agent-kernel/approvals/apr_no_existe"

    assert cliente.patch(base, json={"decision": "approved"}).status_code == 404
    assert cliente.patch(base, json={"decision": "approved"}, headers={APPROVAL_HEADER: _clave()}).status_code == 404
    assert cliente.post(f"{base}/claim", json={"payload_hash": "0" * 64}).status_code == 404
    assert cliente.post(f"{base}/finish", json={"outcome": "done"}).status_code == 404


def test_ninguna_ruta_del_kernel_devuelve_la_clave(tmp_path, monkeypatch):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    ensure_approval_key()
    clave = _clave()
    store = AgentKernelStore(tmp_path / "kernel.db")
    _externo(store)
    app = FastAPI()
    app.include_router(build_agent_kernel_router(store))
    cliente = TestClient(app)

    for ruta in app.routes:
        if isinstance(ruta, APIRoute) and "GET" in ruta.methods and "{" not in ruta.path:
            assert clave not in cliente.get(ruta.path).text, ruta.path


def test_la_huella_del_externo_no_cambia_con_la_cabecera(tmp_path, monkeypatch):
    """La cabecera autoriza; no reemplaza la huella: un contenido distinto sigue dando 409."""
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    ensure_approval_key()
    store = AgentKernelStore(tmp_path / "kernel.db")
    aprobacion = _externo(store)
    assert aprobacion["payload_hash"] == approval_fingerprint("mail:send", MAIL)
    app = FastAPI()
    app.include_router(build_agent_kernel_router(store))

    r = TestClient(app).patch(
        f"/v1/agent-kernel/approvals/{aprobacion['id']}",
        json={"decision": "approved", "payload_hash": "0" * 64},
        headers={APPROVAL_HEADER: _clave()},
    )

    assert r.status_code == 409


# --- lo que decide que un pedido es externo ----------------------------------


@pytest.mark.parametrize("action_type", ["mail.send", "mail:send"])
def test_un_mail_es_externo_aunque_el_pedido_diga_que_no(host, action_type):
    """Quien crea el pedido no decide: un correo siempre lleva huella y pide la clave."""
    store = host.state.agent_kernel
    session = store.create_session(SessionCreate(title="Bots"))
    run = store.create_run(RunCreate(session_id=session["id"], objective="Mandar un correo"))
    cliente = _cliente(host)

    creado = cliente.post(
        f"/v1/agent-kernel/tasks/{run['tasks'][0]['id']}/approvals",
        json={"action_type": action_type, "rationale": "Contestar", "payload": MAIL, "external": False},
    )
    assert creado.status_code == 201
    aprobacion = creado.json()
    assert aprobacion["payload_hash"] == approval_fingerprint(action_type, MAIL)

    base = f"/v1/agent-kernel/approvals/{aprobacion['id']}"
    sin_clave = cliente.patch(base, json={"decision": "approved", "payload_hash": aprobacion["payload_hash"]})
    assert sin_clave.status_code == 403
    assert store.approval_status(aprobacion["id"]) == "pending"


def test_un_pedido_comun_sin_externo_no_lleva_huella(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    aprobacion = _no_externo(store)
    assert aprobacion["payload_hash"] is None


# --- un run que ya terminó -----------------------------------------------------


@pytest.mark.parametrize("estado", ["completed", "failed", "cancelled"])
@pytest.mark.parametrize("externo", [True, False])
def test_aprobar_en_un_run_terminado_da_409_y_no_cambia_nada(host, estado, externo):
    store = host.state.agent_kernel
    aprobacion = _externo(store) if externo else _no_externo(store)
    _poner_estado_del_run(store, aprobacion["run_id"], estado)

    r = _cliente(host).patch(
        f"/v1/agent-kernel/approvals/{aprobacion['id']}",
        json={"decision": "approved", "payload_hash": aprobacion["payload_hash"]},
        headers={APPROVAL_HEADER: _clave()},
    )

    assert r.status_code == 409
    assert store.approval_status(aprobacion["id"]) == "pending"
    assert _estado_del_run(store, aprobacion["run_id"]) == estado


def test_cancelar_el_run_retira_sus_externos_pendientes(tmp_path):
    store = AgentKernelStore(tmp_path / "kernel.db")
    session = store.create_session(SessionCreate(title="Bots"))
    run = store.create_run(RunCreate(session_id=session["id"], objective="Mandar un correo"))
    tarea = run["tasks"][0]["id"]
    externo = store.request_approval(
        tarea, ApprovalCreate(action_type="mail:send", rationale="Contestar", payload=MAIL, external=True)
    )
    interno = store.request_approval(
        tarea, ApprovalCreate(action_type="workspace:write", rationale="Aplicar", payload={"path": "a.py"})
    )

    store.cancel_run(run["id"])

    assert store.approval_status(externo["id"]) == "withdrawn"
    with sqlite3.connect(store.path) as conn:
        quien = conn.execute("SELECT resolved_by FROM agent_approval WHERE id=?", (externo["id"],)).fetchone()[0]
    assert quien == "system"
    assert store.approval_status(interno["id"]) == "pending"
    with pytest.raises(ValueError, match="terminó"):
        store.resolve_approval(
            externo["id"],
            ApprovalResolve(decision="approved", resolved_by="lucas", payload_hash=externo["payload_hash"]),
        )
    assert store.approval_status(externo["id"]) == "withdrawn"


# --- rechazar no manda nada ----------------------------------------------------


def test_rechazar_un_externo_no_pide_la_clave_y_guarda_quien_lo_hizo(host):
    store = host.state.agent_kernel
    aprobacion = _externo(store)

    r = _cliente(host).patch(
        f"/v1/agent-kernel/approvals/{aprobacion['id']}",
        json={"decision": "rejected", "resolved_by": "lucas"},
    )

    assert r.status_code == 200
    assert r.json()["status"] == "rejected"
    assert r.json()["resolved_by"] == "lucas"


# --- la clave y su archivo cuando algo falla ----------------------------------


@pytest.mark.skipif(os.name != "posix", reason="los permisos POSIX no existen en Windows")
def test_una_clave_valida_con_permisos_flojos_vuelve_a_0600(tmp_path, monkeypatch):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    ensure_approval_key()
    path = approval_key_path()
    clave = _clave()
    path.chmod(0o644)

    ensure_approval_key()

    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert _clave() == clave


@pytest.mark.skipif(
    os.name != "posix" or (hasattr(os, "geteuid") and os.geteuid() == 0),
    reason="hace falta un usuario sin root para quitarle el permiso de escribir a una carpeta",
)
def test_si_no_se_puede_crear_la_clave_avisa_sin_la_clave_y_no_tira(tmp_path, monkeypatch, caplog):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    carpeta = tmp_path / "appdata" / "daimon"
    carpeta.mkdir(parents=True)
    carpeta.chmod(0o500)
    try:
        with caplog.at_level(logging.WARNING, logger="daimon_host.approval_key"):
            ensure_approval_key()  # no tira: el host tiene que poder arrancar

        assert approval_header_ok("cualquiera") is False
        assert "clave de aprobación" in caplog.text
        assert not re.search(r"[0-9a-f]{64}", caplog.text)
    finally:
        carpeta.chmod(0o700)


def test_si_la_ruta_de_la_clave_es_una_carpeta_el_host_arranca_con_los_externos_cerrados(tmp_path, monkeypatch, caplog):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    approval_key_path().mkdir(parents=True)

    with caplog.at_level(logging.WARNING, logger="daimon_host.approval_key"):
        app = _crear_host(tmp_path, monkeypatch)

    assert "clave de aprobación" in caplog.text
    store = app.state.agent_kernel
    aprobacion = _externo(store)
    r = _cliente(app).patch(
        f"/v1/agent-kernel/approvals/{aprobacion['id']}",
        json={"decision": "approved", "payload_hash": aprobacion["payload_hash"]},
        headers={APPROVAL_HEADER: "cualquiera"},
    )
    assert r.status_code == 403
    assert store.approval_status(aprobacion["id"]) == "pending"
