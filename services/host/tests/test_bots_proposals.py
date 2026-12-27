"""Propuestas de correo de un bot: se proponen, la persona aprueba con la huella y sale una sola vez.
Todo corre contra un buzón falso: ni Gmail ni ~/.config/daimon.
"""

from __future__ import annotations

import asyncio
import json
import socket
import sqlite3
import threading
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import daimon_host.approval_key as approval_key
from daimon_host.agent_kernel import AgentKernelStore, ApprovalResolve
from daimon_host.agent_kernel.approvals import EXTERNAL_APPROVAL_TTL, approval_fingerprint
from daimon_host.approval_key import APPROVAL_HEADER
from daimon_host.bots.proposals import MailProposals
from daimon_host.bots.routes import build_bots_router
from daimon_host.bots.store import BotStore
from daimon_host.bots.tools import BotTools
from daimon_host.mail.mailbox import MailError, SendOutcomeUnknown

CUENTA = "lucas@ejemplo.com"
CLAVE = "a" * 64


class BuzonFalso:
    """Hace de `MailBox` para los envíos: guarda lo que salió y puede fallar a propósito."""

    def __init__(self) -> None:
        self.enviados: list[dict] = []
        self.intentos = 0
        self.error: Exception | None = None
        self.borradores: dict[str, dict] = {
            "d1": {"to": "ana@ejemplo.com", "cc": [], "subject": "Borrador", "body": "Hola", "thread_id": "g1"}
        }
        self.adjuntos_en: set[str] = set()
        self._lock = threading.Lock()

    def check_recipients(self, to: str, cc=()):
        from email.utils import getaddresses

        if "@" not in to or not to.rsplit("@", 1)[1]:
            raise MailError("Esa dirección no parece un correo.")
        return ", ".join(a for _, a in getaddresses([to])), [a for c in cc for _, a in getaddresses([c])]

    def reply_context(self, message_id: str) -> dict:
        return {"thread_id": "g1", "in_reply_to": "<orig@x>", "references": "<raiz@x>", "subject": "Hola"}

    def read_draft(self, draft_id: str) -> dict:
        if draft_id in self.adjuntos_en:
            raise MailError("Este borrador tiene adjuntos: editalo en Gmail.")
        return dict(self.borradores[draft_id])

    def send_message(self, to, subject, body, cc=(), thread_id=None, in_reply_to=None, references=None) -> str:
        with self._lock:
            self.intentos += 1
            if self.error is not None:
                raise self.error
            self.enviados.append(
                {
                    "to": to,
                    "subject": subject,
                    "body": body,
                    "cc": list(cc),
                    "thread_id": thread_id,
                    "in_reply_to": in_reply_to,
                }
            )
            return f"msg-{len(self.enviados)}"

    def send_draft(self, draft_id: str, expected: dict) -> str:
        with self._lock:
            self.intentos += 1
            actual = self.borradores[draft_id]
            if any(actual[k] != expected[k] for k in ("to", "cc", "subject", "body")):
                raise MailError("El borrador cambió en Gmail desde que lo propusiste.")
            if self.error is not None:
                raise self.error
            self.enviados.append(
                {"to": actual["to"], "subject": actual["subject"], "body": actual["body"], "draft": draft_id}
            )
            return f"msg-{len(self.enviados)}"


class MemoriaFalsa:
    def recall_hits(self, query, limit=5, *, private=False):
        return []

    def remember_async(self, title, content, *, scope=None):
        pass


@pytest.fixture
def kernel(tmp_path) -> AgentKernelStore:
    return AgentKernelStore(tmp_path / "kernel.db")


@pytest.fixture
def store(tmp_path) -> BotStore:
    return BotStore(tmp_path / "bots.db")


@pytest.fixture
def bot(store) -> dict:
    return store.create_bot(name="Ana", mission="Contesta a Ana", personality="", mail_account=CUENTA)


@pytest.fixture
def buzon() -> BuzonFalso:
    return BuzonFalso()


@pytest.fixture
def propuestas(kernel, store, buzon) -> MailProposals:
    return MailProposals(kernel, store, mailbox_for=lambda _thread, _cuenta=None: buzon)


def _nuevo(propuestas, bot, **extra) -> dict:
    datos = {"kind": "new", "to": "ana@ejemplo.com", "subject": "Hola", "body": "¿Nos vemos el jueves?"}
    datos.update(extra)
    return propuestas.propose(
        bot["id"], CUENTA, datos.pop("kind"), datos.pop("to"), datos.pop("subject"), datos.pop("body"), **datos
    )


def _notas(store, bot) -> list[str]:
    return [m["content"] for m in store.list_messages(bot["id"], limit=100) if m["role"] == "event"]


def _envejecer(kernel: AgentKernelStore, approval_id: str, by: timedelta) -> None:
    with sqlite3.connect(kernel.path) as conn:
        vence = (datetime.now(UTC) + EXTERNAL_APPROVAL_TTL - by).isoformat()
        conn.execute("UPDATE agent_approval SET expires_at=? WHERE id=?", (vence, approval_id))


# --- proponer -----------------------------------------------------------------


def test_proponer_no_manda_nada_y_guarda_lo_que_se_muestra(propuestas, bot, buzon):
    propuesta = _nuevo(propuestas, bot, cc=["copia@ejemplo.com"])

    assert propuesta["status"] == "pending"
    assert propuesta["to"] == "ana@ejemplo.com"
    assert propuesta["cc"] == ["copia@ejemplo.com"]
    assert propuesta["account"] == CUENTA
    assert len(propuesta["payload_hash"]) == 64
    assert propuesta["expires_at"]
    assert buzon.intentos == 0


def test_la_huella_es_la_del_contenido_que_sale(propuestas, bot):
    propuesta = _nuevo(propuestas, bot)

    esperada = approval_fingerprint(
        "mail.send",
        {
            "kind": "new",
            "account": CUENTA,
            "to": "ana@ejemplo.com",
            "cc": [],
            "subject": "Hola",
            "body": "¿Nos vemos el jueves?",
            "gmail_thread": None,
            "in_reply_to": None,
            "references": None,
            "draft_id": None,
            "responder_a": None,
        },
    )
    assert propuesta["payload_hash"] == esperada


def test_destinatario_invalido_no_se_propone(propuestas, bot):
    with pytest.raises(MailError, match="no parece un correo"):
        _nuevo(propuestas, bot, to="ana@")
    assert propuestas.pending(bot["id"]) == []


def test_respuesta_toma_hilo_y_cabeceras_al_proponer(propuestas, bot, buzon):
    propuesta = _nuevo(propuestas, bot, kind="reply", reply_to_message_id="m1")

    propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert buzon.enviados[0]["thread_id"] == "g1"
    assert buzon.enviados[0]["in_reply_to"] == "<orig@x>"


def test_borrador_con_adjuntos_no_se_propone(propuestas, bot, buzon):
    buzon.adjuntos_en.add("d1")

    with pytest.raises(MailError, match="adjuntos"):
        _nuevo(propuestas, bot, kind="draft", to="", subject="", body="", draft_id="d1")
    assert propuestas.pending(bot["id"]) == []


def test_borrador_se_manda_con_lo_que_tenia_al_proponer(propuestas, bot, buzon):
    propuesta = _nuevo(propuestas, bot, kind="draft", to="", subject="", body="", draft_id="d1")

    assert propuesta["to"] == "ana@ejemplo.com" and propuesta["subject"] == "Borrador"
    propuestas.approve(propuesta["id"], propuesta["payload_hash"])
    assert buzon.enviados == [{"to": "ana@ejemplo.com", "subject": "Borrador", "body": "Hola", "draft": "d1"}]


def test_borrador_cambiado_despues_no_sale(propuestas, bot, buzon, store):
    propuesta = _nuevo(propuestas, bot, kind="draft", to="", subject="", body="", draft_id="d1")
    buzon.borradores["d1"]["body"] = "Cambiado en Gmail"

    resultado = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert resultado["status"] == "failed"
    assert buzon.enviados == []
    assert any("cambió" in nota for nota in _notas(store, bot))


def test_el_pendiente_se_limita_a_los_ultimos_veinte(propuestas, bot):
    for i in range(22):
        # Se descarta cada una: diez pendientes a la vez es el tope, y acá se quiere ver el listado de veinte.
        propuestas.discard(_nuevo(propuestas, bot, subject=f"Asunto {i}")["id"])

    lista = propuestas.pending(bot["id"])

    assert len(lista) == 20
    assert lista[-1]["subject"] == "Asunto 21"


# --- aprobar ------------------------------------------------------------------


def test_aprobar_manda_una_vez_y_avisa_en_la_charla(propuestas, bot, buzon, store):
    propuesta = _nuevo(propuestas, bot)

    hecho = propuestas.approve(propuesta["id"], propuesta["payload_hash"])
    otra_vez = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert hecho["status"] == "done" and otra_vez["status"] == "done"
    assert len(buzon.enviados) == 1
    assert buzon.enviados[0]["to"] == "ana@ejemplo.com"
    assert "📨 Enviado a ana@ejemplo.com" in _notas(store, bot)


def test_otra_huella_no_manda_y_sigue_pendiente(propuestas, bot, buzon):
    propuesta = _nuevo(propuestas, bot)

    with pytest.raises(ValueError, match="no es lo que se pidió"):
        propuestas.approve(propuesta["id"], approval_fingerprint("mail.send", {"to": "otra@ejemplo.com"}))

    assert buzon.intentos == 0
    assert propuestas.pending(bot["id"])[0]["status"] == "pending"


def test_dos_aprobaciones_a_la_vez_mandan_una_sola_vez(propuestas, bot, buzon):
    propuesta = _nuevo(propuestas, bot)
    barrera = threading.Barrier(2)
    resultados: list = []
    errores: list = []

    def aprobar() -> None:
        barrera.wait()
        try:
            resultados.append(propuestas.approve(propuesta["id"], propuesta["payload_hash"])["status"])
        except Exception as exc:  # noqa: BLE001 - el test cuenta qué pasó en cada hilo
            errores.append(exc)

    hilos = [threading.Thread(target=aprobar) for _ in range(2)]
    for hilo in hilos:
        hilo.start()
    for hilo in hilos:
        hilo.join()

    assert len(buzon.enviados) == 1
    assert resultados.count("done") >= 1
    assert all(estado in {"done", "executing"} for estado in resultados)
    assert not errores


def test_un_correo_vencido_no_sale_y_queda_vencido(propuestas, bot, buzon, kernel):
    propuesta = _nuevo(propuestas, bot)
    _envejecer(kernel, propuesta["id"], EXTERNAL_APPROVAL_TTL + timedelta(seconds=1))

    with pytest.raises(ValueError, match="venc"):
        propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert kernel.approval_status(propuesta["id"]) == "expired"
    assert buzon.intentos == 0


def test_un_pendiente_vencido_se_marca_al_listarlo(propuestas, bot, kernel):
    propuesta = _nuevo(propuestas, bot)
    _envejecer(kernel, propuesta["id"], EXTERNAL_APPROVAL_TTL + timedelta(seconds=1))

    lista = propuestas.pending(bot["id"])

    assert lista[0]["status"] == "expired"
    assert kernel.approval_status(propuesta["id"]) == "expired"


def test_gmail_rechaza_queda_failed_sin_reintento(propuestas, bot, buzon, store):
    buzon.error = MailError("Gmail no dejó hacer eso con esta cuenta.", estado=403)
    propuesta = _nuevo(propuestas, bot)

    resultado = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert resultado["status"] == "failed"
    assert buzon.intentos == 1
    assert any(n.startswith("⚠️ No se envió:") for n in _notas(store, bot))


def test_corte_al_enviar_queda_outcome_unknown_sin_reintento(propuestas, bot, buzon, store):
    buzon.error = SendOutcomeUnknown("No se sabe si Gmail mandó el correo.")
    propuesta = _nuevo(propuestas, bot)

    resultado = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert resultado["status"] == "outcome_unknown"
    assert buzon.intentos == 1
    assert "⚠️ No sé si salió: mirá Enviados." in _notas(store, bot)


def test_un_error_inesperado_al_enviar_no_se_reintenta_y_no_dice_que_fallo(propuestas, bot, buzon):
    buzon.error = RuntimeError("cualquier cosa")
    propuesta = _nuevo(propuestas, bot)

    resultado = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert resultado["status"] == "outcome_unknown"
    assert buzon.intentos == 1


def test_la_cuenta_no_disponible_al_aprobar_no_manda(kernel, store, bot):
    from daimon_host.bots.mail_tools import CuentaNoDisponible

    buzon = BuzonFalso()
    activo = {"ok": True}

    def abrir(_thread, _cuenta=None):
        if not activo["ok"]:
            raise CuentaNoDisponible("reconectar")
        return buzon

    propuestas = MailProposals(kernel, store, mailbox_for=abrir)
    propuesta = _nuevo(propuestas, bot)
    activo["ok"] = False

    resultado = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert resultado["status"] == "discarded"
    assert buzon.intentos == 0


def test_quitar_la_cuenta_retira_lo_pendiente(propuestas, bot, buzon):
    propuesta = _nuevo(propuestas, bot)

    assert propuestas.withdraw_for_account(CUENTA) == 1

    assert propuestas.pending(bot["id"])[0]["status"] == "discarded"
    assert propuestas.approve(propuesta["id"], propuesta["payload_hash"])["status"] == "discarded"
    assert buzon.intentos == 0


def test_descartar_impide_el_envio(propuestas, bot, buzon):
    propuesta = _nuevo(propuestas, bot)

    assert propuestas.discard(propuesta["id"])["status"] == "discarded"
    propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert buzon.intentos == 0


def test_el_409_de_descartar_dice_el_estado_en_castellano(propuestas, bot):
    propuesta = _nuevo(propuestas, bot)
    propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    with pytest.raises(ValueError) as error:
        propuestas.discard(propuesta["id"])

    texto = str(error.value)
    assert "enviado" in texto, texto
    for ingles in ("done", "failed", "expired", "discarded", "executing", "pending", "approved", "outcome_unknown"):
        assert ingles not in texto.split(), texto


def test_no_se_descarta_lo_que_ya_se_aprobo(propuestas, bot, buzon):
    propuesta = _nuevo(propuestas, bot)
    propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    with pytest.raises(ValueError):
        propuestas.discard(propuesta["id"])
    assert len(buzon.enviados) == 1


# --- la herramienta y el turno ---------------------------------------------------


def _herramientas(store, bot, propuestas, buzon, *, scheduled: bool = False) -> BotTools:
    return BotTools(store, bot["id"], mailbox=buzon, proposals=propuestas, scheduled=scheduled)


def test_proponer_envio_devuelve_al_modelo_que_nada_salio_y_sin_huella(store, bot, propuestas, buzon):
    herramientas = _herramientas(store, bot, propuestas, buzon)

    salida = asyncio.run(
        herramientas.call("proponer_envio", {"para": "ana@ejemplo.com", "asunto": "Hola", "cuerpo": "Nos vemos"})
    )

    propuesta = herramientas.events[-1]["proposal"]
    assert herramientas.events[-1]["type"] == "proposal"
    assert "decide" in salida and "nada" in salida.lower()
    assert propuesta["payload_hash"] not in salida
    assert buzon.intentos == 0


def test_una_programada_no_ofrece_proponer(store, bot, propuestas, buzon):
    herramientas = _herramientas(store, bot, propuestas, buzon, scheduled=True)

    assert "proponer_envio" not in herramientas.names()


def test_sin_proponente_no_existe_la_herramienta(store, bot, buzon):
    herramientas = BotTools(store, bot["id"], mailbox=buzon)

    assert "proponer_envio" not in herramientas.names()
    assert "no está disponible" in asyncio.run(herramientas.call("proponer_envio", {}))


def test_proponer_envio_con_asunto_vacio_es_error_de_pedido(store, bot, propuestas, buzon):
    herramientas = _herramientas(store, bot, propuestas, buzon)

    salida = asyncio.run(herramientas.call("proponer_envio", {"para": "ana@ejemplo.com", "asunto": "", "cuerpo": "x"}))

    assert salida.startswith("Error:")
    assert herramientas.events == []


def test_un_turno_que_propone_no_se_recuerda(store, bot, propuestas, buzon):
    herramientas = _herramientas(store, bot, propuestas, buzon)
    asyncio.run(herramientas.call("proponer_envio", {"para": "ana@ejemplo.com", "asunto": "Hola", "cuerpo": "x"}))

    assert herramientas.uso_correo is True


# --- las rutas -------------------------------------------------------------------


def _cliente(store, propuestas, tmp_path, monkeypatch) -> TestClient:
    ruta = tmp_path / "approval.key"
    ruta.write_text(CLAVE, encoding="utf-8")
    monkeypatch.setattr(approval_key, "approval_key_path", lambda: ruta)
    app = FastAPI()
    app.include_router(build_bots_router(store, connections=None, memory=MemoriaFalsa(), proposals=propuestas))
    return TestClient(app)


def test_la_ruta_lista_y_descarta(store, bot, propuestas, buzon, tmp_path, monkeypatch):
    cliente = _cliente(store, propuestas, tmp_path, monkeypatch)
    propuesta = _nuevo(propuestas, bot)

    lista = cliente.get(f"/v1/bots/{bot['id']}/proposals").json()
    descartada = cliente.post(f"/v1/bots/{bot['id']}/proposals/{propuesta['id']}/discard")

    assert lista[0]["id"] == propuesta["id"]
    assert descartada.json()["status"] == "discarded"


def test_aprobar_sin_la_clave_de_la_ventana_da_403_y_no_manda(store, bot, propuestas, buzon, tmp_path, monkeypatch):
    cliente = _cliente(store, propuestas, tmp_path, monkeypatch)
    propuesta = _nuevo(propuestas, bot)

    respuesta = cliente.post(
        f"/v1/bots/{bot['id']}/proposals/{propuesta['id']}/approve", json={"payload_hash": propuesta["payload_hash"]}
    )

    assert respuesta.status_code == 403
    assert buzon.intentos == 0


def test_aprobar_con_la_clave_manda_una_vez(store, bot, propuestas, buzon, tmp_path, monkeypatch):
    cliente = _cliente(store, propuestas, tmp_path, monkeypatch)
    propuesta = _nuevo(propuestas, bot)
    cabecera = {APPROVAL_HEADER: CLAVE}

    primera = cliente.post(
        f"/v1/bots/{bot['id']}/proposals/{propuesta['id']}/approve",
        json={"payload_hash": propuesta["payload_hash"]},
        headers=cabecera,
    )
    segunda = cliente.post(
        f"/v1/bots/{bot['id']}/proposals/{propuesta['id']}/approve",
        json={"payload_hash": propuesta["payload_hash"]},
        headers=cabecera,
    )

    assert primera.json()["status"] == "done"
    assert segunda.json()["status"] == "done"
    assert len(buzon.enviados) == 1


def test_aprobar_con_otra_huella_da_409(store, bot, propuestas, buzon, tmp_path, monkeypatch):
    cliente = _cliente(store, propuestas, tmp_path, monkeypatch)
    propuesta = _nuevo(propuestas, bot)

    respuesta = cliente.post(
        f"/v1/bots/{bot['id']}/proposals/{propuesta['id']}/approve",
        json={"payload_hash": "0" * 64},
        headers={APPROVAL_HEADER: CLAVE},
    )

    assert respuesta.status_code == 409
    assert buzon.intentos == 0


def test_cambiar_la_cuenta_del_bot_retira_lo_pendiente_de_la_vieja(store, bot, kernel, buzon):
    propuestas = MailProposals(kernel, store, mailbox_for=lambda _thread, _cuenta=None: buzon)
    propuesta = _nuevo(propuestas, bot)
    app = FastAPI()
    app.include_router(
        build_bots_router(
            store,
            connections=None,
            memory=MemoriaFalsa(),
            proposals=propuestas,
            mail_accounts=lambda: [CUENTA, "otra@ejemplo.com"],
        )
    )

    respuesta = TestClient(app).patch(f"/v1/bots/{bot['id']}", json={"mail_account": "otra@ejemplo.com"})

    assert respuesta.status_code == 200
    assert propuestas.pending(bot["id"])[0]["id"] == propuesta["id"]
    assert propuestas.pending(bot["id"])[0]["status"] == "discarded"


class _VaultFalso:
    """Hace de la bóveda para las rutas de correo: una cuenta conectada que se puede quitar o reiniciar."""

    def __init__(self) -> None:
        self.cuentas = [CUENTA]

    def accounts(self):
        from types import SimpleNamespace

        return [SimpleNamespace(email=c, status="ok", connected_at="") for c in self.cuentas]

    def locked(self) -> bool:
        return False

    def client_id(self):
        return None

    def reset(self) -> None:
        self.cuentas = []


class _GoogleFalso:
    def disconnect(self, email: str) -> bool:
        return True

    def forget_all(self) -> None:
        pass


def test_quitar_una_cuenta_avisa_para_retirar_sus_pendientes():
    from daimon_host.mail.routes import build_mail_router

    avisos: list[str] = []
    app = FastAPI()
    app.include_router(build_mail_router(_VaultFalso(), _GoogleFalso(), on_account_removed=avisos.append))

    respuesta = TestClient(app).delete(f"/v1/mail/accounts/{CUENTA}")

    assert respuesta.status_code == 200
    assert avisos == [CUENTA]


def test_reiniciar_el_correo_avisa_por_cada_cuenta():
    from daimon_host.mail.routes import build_mail_router

    avisos: list[str] = []
    app = FastAPI()
    app.include_router(build_mail_router(_VaultFalso(), _GoogleFalso(), on_account_removed=avisos.append))

    respuesta = TestClient(app).post("/v1/mail/reset")

    assert respuesta.status_code == 200
    assert avisos == [CUENTA]


# --- ronda 1 de revisión: lo que sale es lo aprobado, y nada queda a medias --------------------


def test_cambiar_la_cuenta_sin_pasar_por_patch_no_manda_desde_otra(propuestas, bot, buzon, store):
    propuesta = _nuevo(propuestas, bot)
    store.update_bot(bot["id"], mail_account="otra@ejemplo.com")

    resultado = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert resultado["status"] == "discarded"
    assert buzon.intentos == 0
    assert any(n.startswith("⚠️ No se envió:") for n in _notas(store, bot))


def test_patch_de_la_cuenta_entre_proponer_y_aprobar_no_manda(store, bot, kernel, buzon):
    propuestas = MailProposals(kernel, store, mailbox_for=lambda _thread, _cuenta=None: buzon)
    propuesta = _nuevo(propuestas, bot)
    app = FastAPI()
    app.include_router(
        build_bots_router(
            store,
            connections=None,
            memory=MemoriaFalsa(),
            proposals=propuestas,
            mail_accounts=lambda: [CUENTA, "otra@ejemplo.com"],
        )
    )
    assert TestClient(app).patch(f"/v1/bots/{bot['id']}", json={"mail_account": "otra@ejemplo.com"}).status_code == 200

    assert propuestas.approve(propuesta["id"], propuesta["payload_hash"])["status"] == "discarded"
    assert buzon.intentos == 0


def test_el_cierre_que_falla_una_vez_igual_deja_done_y_la_nota(
    propuestas, bot, buzon, store, kernel, monkeypatch, caplog
):
    propuesta = _nuevo(propuestas, bot)
    original = kernel.finish_approval
    fallos = {"restan": 1}

    def inestable(approval_id, outcome):
        if fallos["restan"]:
            fallos["restan"] -= 1
            raise sqlite3.OperationalError("database is locked")
        return original(approval_id, outcome)

    monkeypatch.setattr(kernel, "finish_approval", inestable)

    resultado = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert resultado["status"] == "done"
    assert len(buzon.enviados) == 1
    assert "📨 Enviado a ana@ejemplo.com" in _notas(store, bot)
    assert "Nos vemos" not in caplog.text  # el log no lleva el contenido del correo


def test_un_aprobado_sin_reclamar_queda_vencido_al_arrancar(propuestas, bot, kernel, buzon):
    propuesta = _nuevo(propuestas, bot)
    kernel.resolve_approval(
        propuesta["id"],
        ApprovalResolve(decision="approved", resolved_by="person", payload_hash=propuesta["payload_hash"]),
    )

    # Recién aprobado: otro host que comparte la base puede estar por reclamarlo.
    assert kernel.expire_unclaimed_external_approvals() == []
    assert kernel.approval_status(propuesta["id"]) == "approved"

    hace_rato = (datetime.now(UTC) - timedelta(minutes=3)).isoformat()
    with kernel._connect() as conn:
        conn.execute("UPDATE agent_approval SET resolved_at=? WHERE id=?", (hace_rato, propuesta["id"]))
    assert propuestas.pending(bot["id"])[0]["status"] == "expired"

    assert kernel.approval_status(propuesta["id"]) == "expired"
    assert kernel.expire_unclaimed_external_approvals() == []
    assert buzon.intentos == 0


def test_archivar_el_bot_retira_lo_pendiente(propuestas, bot, kernel, store, buzon, tmp_path, monkeypatch):
    propuesta = _nuevo(propuestas, bot)
    cliente = _cliente(store, propuestas, tmp_path, monkeypatch)

    assert cliente.delete(f"/v1/bots/{bot['id']}").status_code == 200

    assert propuestas.pending(bot["id"])[0]["id"] == propuesta["id"]
    assert propuestas.pending(bot["id"])[0]["status"] == "discarded"


def test_un_bot_archivado_no_manda_aunque_se_apruebe(propuestas, bot, store, buzon):
    propuesta = _nuevo(propuestas, bot)
    store.set_archived(bot["id"], True)

    resultado = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert resultado["status"] == "discarded"
    assert buzon.intentos == 0


def test_el_buzon_de_un_bot_archivado_no_se_abre(store, bot):
    from daimon_host.server import _buzon_de_correo_para_bots

    abrir = _buzon_de_correo_para_bots(store, object(), object())  # sin vault: si se abriera, fallaría
    store.set_archived(bot["id"], True)

    assert abrir(bot["id"]) is None


def test_la_programada_no_ofrece_proponer_y_dice_que_deja_borrador(store, bot):
    from daimon_host.bots.persona import bot_system

    programada = bot_system(store.get_bot(bot["id"]), estado="activo", programada=True)
    normal = bot_system(store.get_bot(bot["id"]), estado="activo")

    assert "crear_borrador" in programada
    assert "proponer_envio" not in programada
    assert "proponer_envio" in normal
    assert "nunca digas que lo mandaste" in programada.lower()


def test_tres_propuestas_por_turno_y_la_cuarta_es_error(store, bot, propuestas, buzon):
    herramientas = _herramientas(store, bot, propuestas, buzon)

    salidas = [
        asyncio.run(herramientas.call("proponer_envio", {"para": f"a{i}@ejemplo.com", "asunto": "Hola", "cuerpo": "x"}))
        for i in range(4)
    ]

    assert not any(s.startswith("Error:") for s in salidas[:3])
    assert salidas[3].startswith("Error:") and "3" in salidas[3]
    assert len([e for e in herramientas.events if e["type"] == "proposal"]) == 3


def test_diez_pendientes_por_hilo_y_el_onceavo_es_error(propuestas, bot):
    creadas = [_nuevo(propuestas, bot, subject=f"A{i}") for i in range(10)]
    primera = creadas[0]
    with pytest.raises(MailError, match="10"):
        _nuevo(propuestas, bot, subject="A10")

    propuestas.discard(primera["id"])

    assert _nuevo(propuestas, bot, subject="A11")["status"] == "pending"


def test_la_direccion_que_se_muestra_es_la_que_sale(propuestas, bot, buzon):
    propuesta = _nuevo(propuestas, bot, to='"ana@x.com" <evil@y.com>')

    assert propuesta["to"] == "evil@y.com"
    propuestas.approve(propuesta["id"], propuesta["payload_hash"])
    assert buzon.enviados[0]["to"] == "evil@y.com"


@pytest.mark.parametrize("campo", ["to", "subject", "body"])
def test_caracteres_bidi_o_de_control_no_se_proponen(propuestas, bot, campo):
    base = {"to": "ana@ejemplo.com", "subject": "Hola", "body": "Nos vemos"}
    with pytest.raises(MailError, match="invisibles"):
        _nuevo(propuestas, bot, **{**base, campo: base[campo] + "\u202e"})


def test_copia_con_marca_de_direccion_no_se_propone(propuestas, bot):
    with pytest.raises(MailError, match="invisibles"):
        _nuevo(propuestas, bot, cc=["copia@ejemplo.com\u202e"])


def test_cuerpo_con_saltos_y_tabs_se_propone_y_pasa_de_cincuenta_mil_no(propuestas, bot):
    assert _nuevo(propuestas, bot, body="Línea 1\n\tLínea 2")["status"] == "pending"
    with pytest.raises(MailError, match="50000"):
        _nuevo(propuestas, bot, subject="Largo", body="x" * 50001)


def test_aprobar_con_contenido_alterado_en_la_base_no_manda(propuestas, bot, buzon, kernel):
    propuesta = _nuevo(propuestas, bot)
    with sqlite3.connect(kernel.path) as conn:
        conn.execute(
            "UPDATE agent_approval SET payload_json=? WHERE id=?",
            (
                json.dumps(
                    {
                        "kind": "new",
                        "account": CUENTA,
                        "to": "evil@y.com",
                        "cc": [],
                        "subject": "Hola",
                        "body": "¿Nos vemos el jueves?",
                        "gmail_thread": None,
                        "in_reply_to": None,
                        "references": None,
                        "draft_id": None,
                        "responder_a": None,
                    }
                ),
                propuesta["id"],
            ),
        )

    resultado = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert resultado["status"] == "discarded"
    assert buzon.intentos == 0


def test_aprobar_vencida_por_http_da_409_y_queda_expirada(store, bot, kernel, buzon, propuestas, tmp_path, monkeypatch):
    propuesta = _nuevo(propuestas, bot)
    _envejecer(kernel, propuesta["id"], EXTERNAL_APPROVAL_TTL + timedelta(seconds=1))
    cliente = _cliente(store, propuestas, tmp_path, monkeypatch)

    respuesta = cliente.post(
        f"/v1/bots/{bot['id']}/proposals/{propuesta['id']}/approve",
        json={"payload_hash": propuesta["payload_hash"]},
        headers={APPROVAL_HEADER: CLAVE},
    )

    assert respuesta.status_code == 409
    assert "venc" in respuesta.json()["detail"]
    assert propuestas.pending(bot["id"])[0]["status"] == "expired"
    assert buzon.intentos == 0


# --- ronda 2 ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "texto",
    [
        "👨\u200d👩\u200d👧",  # familia con ZWJ
        "🏳️\u200d🌈",  # bandera con ZWJ
        "🏴\U000e0067\U000e0062\U000e0073\U000e0063\U000e0074\U000e007f",  # bandera con tags
        "ni\u00adño",  # guion blando
        "\u200cfin",  # ZWNJ
        "\ufeffhola",  # BOM
    ],
)
def test_caracteres_de_formato_legitimos_se_proponen(propuestas, bot, texto):
    assert _nuevo(propuestas, bot, body=f"Mirá {texto}")["status"] == "pending"


def test_cuerpo_con_fin_de_linea_windows_se_propone_normalizado(propuestas, bot):
    propuesta = _nuevo(propuestas, bot, body="Línea 1\r\nLínea 2\rfin")

    assert propuesta["body"] == "Línea 1\nLínea 2\nfin"


@pytest.mark.parametrize("marca", ["\u202a", "\u202e", "\u2066", "\u2069", "\u200e", "\u200f", "\u061c"])
def test_marcas_de_direccion_de_texto_no_se_proponen(propuestas, bot, marca):
    with pytest.raises(MailError, match="invisibles"):
        _nuevo(propuestas, bot, body=f"Hola {marca}")


def test_un_control_en_el_asunto_no_se_propone(propuestas, bot):
    with pytest.raises(MailError, match="invisibles"):
        _nuevo(propuestas, bot, subject="Hola\x07")


def test_una_propuesta_fallida_dice_por_que_en_texto_del_host(propuestas, bot, buzon):
    buzon.error = MailError("Gmail no dejó hacer eso con esta cuenta: puede faltar un permiso.", estado=403)
    propuesta = _nuevo(propuestas, bot)

    resultado = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert resultado["status"] == "failed"
    assert resultado["detail"] == "Gmail no dejó hacer eso con esta cuenta: puede faltar un permiso."
    assert propuestas.pending(bot["id"])[0]["detail"] == resultado["detail"]


def test_un_error_inesperado_no_filtra_su_texto_en_el_detalle(propuestas, bot, buzon):
    buzon.error = RuntimeError("<html>cuerpo crudo de Google</html>")
    propuesta = _nuevo(propuestas, bot)

    resultado = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert resultado["status"] == "outcome_unknown"
    assert "html" not in resultado["detail"] and "Google" not in resultado["detail"]


def test_envio_que_salio_se_ve_done_aunque_el_cierre_falle_siempre(propuestas, bot, buzon, kernel, store, monkeypatch):
    propuesta = _nuevo(propuestas, bot)

    def roto(approval_id, outcome):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(kernel, "finish_approval", roto)

    resultado = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert resultado["status"] == "done"
    assert len(buzon.enviados) == 1
    assert "📨 Enviado a ana@ejemplo.com" in _notas(store, bot)
    assert kernel.approval_status(propuesta["id"]) == "executing"  # el kernel no lo cerró
    assert propuestas.pending(bot["id"])[0]["status"] == "done"


def test_al_reiniciar_un_envio_sin_cerrar_queda_resultado_incierto(propuestas, bot, buzon, kernel, store, monkeypatch):
    propuesta = _nuevo(propuestas, bot)

    def roto(approval_id, outcome):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(kernel, "finish_approval", roto)
    propuestas.approve(propuesta["id"], propuesta["payload_hash"])
    # El proceso murió: lo reclamó un pid que ya no existe.
    with sqlite3.connect(kernel.path) as conn:
        conn.execute(
            "UPDATE agent_approval SET claimed_by=? WHERE id=?", (f"{socket.gethostname()}:999999999", propuesta["id"])
        )

    assert kernel.recover_interrupted_approvals() == [propuesta["id"]]

    tras_reinicio = MailProposals(kernel, store, mailbox_for=lambda _thread, _cuenta=None: buzon)
    assert tras_reinicio.pending(bot["id"])[0]["status"] == "outcome_unknown"
    assert buzon.intentos == 1


# --- fix round 1 (coordinador) ------------------------------------------------------------------


@pytest.mark.parametrize("campo", ["to", "cc"])
@pytest.mark.parametrize("invisible", ["​", "‍", "­", "﻿", "⁠"])
def test_direccion_con_caracter_de_formato_invisible_no_se_propone(propuestas, bot, campo, invisible):
    # Una dirección con ZWSP o ZWJ se ve igual que la buena y va a otro lado: ningún Cf en to ni cc.
    with pytest.raises(MailError, match="invisibles"):
        if campo == "to":
            _nuevo(propuestas, bot, to=f"ana{invisible}@ejemplo.com")
        else:
            _nuevo(propuestas, bot, cc=[f"copia{invisible}@ejemplo.com"])


@pytest.mark.parametrize("separador", [" ", " "])
def test_asunto_con_separador_de_linea_no_se_propone(propuestas, bot, separador):
    with pytest.raises(MailError, match="invisibles"):
        _nuevo(propuestas, bot, subject=f"Hola{separador}Chau")


def test_cuerpo_con_separador_de_linea_se_propone(propuestas, bot):
    # El cuerpo sigue siendo permisivo: un separador de línea es texto normal ahí.
    assert _nuevo(propuestas, bot, body="Línea 1 Línea 2")["status"] == "pending"


def test_un_correo_nuevo_no_lleva_asunto_de_respuesta(propuestas, bot):
    assert _nuevo(propuestas, bot)["reply_subject"] is None


def test_respuesta_guarda_y_muestra_el_asunto_original(propuestas, bot, buzon, kernel):
    buzon.reply_context = lambda message_id: {
        "thread_id": "g1",
        "in_reply_to": "<orig@x>",
        "references": "<raiz@x>",
        "subject": "Presupuesto de obra",
    }
    propuesta = _nuevo(propuestas, bot, kind="reply", reply_to_message_id="m1")

    assert propuesta["reply_subject"] == "Presupuesto de obra"
    # Lo que se muestra sale del payload que se aprueba: el asunto original tiene que estar guardado ahí.
    guardado = kernel.approval_with_session(propuesta["id"])["payload"]
    assert guardado["reply_subject"] == "Presupuesto de obra"


# --- fix round 2 (coordinador) ------------------------------------------------------------------


def test_asunto_original_de_una_respuesta_se_limpia_y_se_recorta(propuestas, bot, buzon, kernel):
    # El asunto viene de un correo ajeno: una marca bidi o de control no se rechaza (no la escribió la persona),
    # se quita; y lo que muestra la tarjeta no pasa de 200 caracteres.
    buzon.reply_context = lambda message_id: {
        "thread_id": "g1",
        "in_reply_to": "<orig@x>",
        "references": "<raiz@x>",
        "subject": "Hola‮" + "a" * 300 + "\x07 ",
    }
    propuesta = _nuevo(propuestas, bot, kind="reply", reply_to_message_id="m1")

    assert "‮" not in propuesta["reply_subject"]
    assert "\x07" not in propuesta["reply_subject"]
    assert propuesta["reply_subject"].startswith("Hola")
    assert len(propuesta["reply_subject"]) == 200
    guardado = kernel.approval_with_session(propuesta["id"])["payload"]
    assert guardado["reply_subject"] == propuesta["reply_subject"]


def test_con_varias_cuentas_la_propuesta_sale_por_la_suya_y_no_si_se_la_quitan(kernel, store):
    otra = "yo@outlook.com"
    bot = store.create_bot(name="Inbox", mission="Correo", mail_accounts=[CUENTA, otra])
    buzones = {CUENTA: BuzonFalso(), otra: BuzonFalso()}
    propuestas = MailProposals(kernel, store, mailbox_for=lambda _thread, cuenta=None: buzones.get(cuenta))

    propuesta = propuestas.propose(bot["id"], otra, "new", "ana@ejemplo.com", "Hola", "¿Nos vemos?")
    resultado = propuestas.approve(propuesta["id"], propuesta["payload_hash"])

    assert resultado["status"] == "done"
    assert buzones[otra].intentos == 1 and buzones[CUENTA].intentos == 0

    segunda = propuestas.propose(bot["id"], otra, "new", "ana@ejemplo.com", "Otra", "¿Y el viernes?")
    store.update_bot(bot["id"], mail_accounts=[CUENTA])
    resultado = propuestas.approve(segunda["id"], segunda["payload_hash"])

    assert resultado["status"] == "discarded"
    assert buzones[otra].intentos == 1
