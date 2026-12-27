"""El buzón IMAP de los bots contra un servidor IMAP y uno SMTP de mentira (protocolo de verdad, en loopback)."""

from __future__ import annotations

import email
import email.policy
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fake_correo import BuzonFalso, correo, servidores

from daimon_host.mail.imap import ImapMailBox, _a_utf7, _de_utf7
from daimon_host.mail.imap_cuentas import BovedaImap, armar_cuenta
from daimon_host.mail.mailbox import MailError, SendOutcomeUnknown

ANA = "ana@example.test"


def _cuenta(imap: int, smtp: int, clave: str = "clave-de-app"):
    return armar_cuenta(
        {
            "email": ANA,
            "password": clave,
            "imap_host": "127.0.0.1",
            "imap_port": imap,
            "imap_security": "plain",
            "smtp_host": "127.0.0.1",
            "smtp_port": smtp,
            "smtp_security": "plain",
        }
    )


@pytest.fixture
def entorno():
    buzon = BuzonFalso(ANA)
    with servidores(buzon) as (b, imap, smtp):
        yield b, ImapMailBox(_cuenta(imap, smtp.server_address[1])), smtp


def _sembrar(buzon: BuzonFalso) -> None:
    ayer = datetime.now(UTC) - timedelta(days=1)
    viejo = datetime(2024, 1, 10, tzinfo=UTC)
    inbox = buzon.carpeta("INBOX")
    inbox.agregar(
        correo("bob@x.test", ANA, "Factura de enero", "Te mando la factura.", message_id="<f1@x.test>"), fecha=viejo
    )
    inbox.agregar(
        correo("eva@y.test", ANA, "Reunión del lunes", "¿Nos vemos para la reunión?", message_id="<r1@y.test>"),
        fecha=ayer,
    )
    inbox.agregar(
        correo(
            "bob@x.test",
            ANA,
            "Re: Factura de enero",
            "Ya la pagué.",
            message_id="<f2@x.test>",
            references="<f1@x.test>",
            in_reply_to="<f1@x.test>",
        ),
        {"\\Seen", "\\Flagged"},
        ayer,
    )


def test_modified_utf7_folder_names_round_trip() -> None:
    for nombre in ("INBOX", "Señales", "Facturas & Recibos", "日本語", "Año/2024"):
        assert _de_utf7(_a_utf7(nombre)) == nombre
    assert _a_utf7("Señales") == "Se&APE-ales"


def test_search_translates_gmail_syntax_and_never_marks_as_read(entorno) -> None:
    buzon, caja, _ = entorno
    _sembrar(buzon)
    todos = caja.search("", 10)["results"]
    assert [r["subject"] for r in todos] == ["Re: Factura de enero", "Reunión del lunes", "Factura de enero"]
    assert [r["unread"] for r in todos] == [False, True, True]
    assert todos[1]["snippet"] == "¿Nos vemos para la reunión?"

    assert [r["subject"] for r in caja.search("from:bob@x.test is:unread", 10)["results"]] == ["Factura de enero"]
    assert [r["subject"] for r in caja.search("is:starred", 10)["results"]] == ["Re: Factura de enero"]
    assert [r["subject"] for r in caja.search("-from:bob@x.test", 10)["results"]] == ["Reunión del lunes"]
    assert [r["subject"] for r in caja.search('subject:"Factura de"', 10)["results"]] == [
        "Re: Factura de enero",
        "Factura de enero",
    ]
    # Con acentos va en su propia búsqueda UTF-8 y se cruza con el resto.
    assert [r["subject"] for r in caja.search("reunión is:unread", 10)["results"]] == ["Reunión del lunes"]
    assert [r["subject"] for r in caja.search("before:2024/02/01", 10)["results"]] == ["Factura de enero"]
    assert [r["subject"] for r in caja.search("newer_than:7d", 10)["results"]] == [
        "Re: Factura de enero",
        "Reunión del lunes",
    ]
    # Buscar nunca deja nada leído.
    assert all("\\Seen" not in m.flags for m in buzon.carpeta("INBOX").mensajes if m.uid != 3)


def test_search_pages_with_its_own_token(entorno) -> None:
    buzon, caja, _ = entorno
    _sembrar(buzon)
    primera = caja.search("", 2)
    assert len(primera["results"]) == 2 and primera["next_page"] == "o2"
    segunda = caja.search("", 2, primera["next_page"])
    assert [r["subject"] for r in segunda["results"]] == ["Factura de enero"] and segunda["next_page"] is None
    with pytest.raises(MailError, match="página"):
        caja.search("", 2, "../otra")


def test_search_by_folder(entorno) -> None:
    buzon, caja, _ = entorno
    buzon.carpeta("Sent").agregar(correo(ANA, "bob@x.test", "Lo que mandé", "hola"))
    assert [r["subject"] for r in caja.search("in:sent", 10)["results"]] == ["Lo que mandé"]
    with pytest.raises(MailError, match="no existe"):
        caja.search("in:nada", 10)


def test_unsupported_search_terms_say_so(entorno) -> None:
    _, caja, _ = entorno
    with pytest.raises(MailError, match="adjuntos"):
        caja.search("has:attachment", 10)
    with pytest.raises(MailError, match="is:unread"):
        caja.search("is:important", 10)


def test_read_message_and_thread(entorno) -> None:
    buzon, caja, _ = entorno
    _sembrar(buzon)
    resultados = caja.search("subject:Factura", 10)["results"]
    respuesta, original = resultados
    assert respuesta["thread_id"] == original["thread_id"]
    leido = caja.read_message(original["id"])
    assert leido["body"].strip() == "Te mando la factura."
    assert leido["to"] == ANA and "UNREAD" in leido["labels"] and "INBOX" in leido["labels"]
    assert "\\Seen" not in buzon.carpeta("INBOX").mensajes[0].flags
    hilo = caja.read_thread(original["thread_id"])
    assert [c["subject"] for c in hilo] == ["Factura de enero", "Re: Factura de enero"]
    # Un correo que no es respuesta de nada es su propio hilo.
    solo = caja.search("subject:Reunión", 10)["results"][0]
    assert [c["subject"] for c in caja.read_thread(solo["thread_id"])] == ["Reunión del lunes"]


def test_ids_from_another_folder_generation_are_refused(entorno) -> None:
    buzon, caja, _ = entorno
    _sembrar(buzon)
    ident = caja.search("", 1)["results"][0]["id"]
    buzon.carpeta("INBOX").validez = 2
    with pytest.raises(MailError, match="ya no está"):
        caja.read_message(ident)
    for malo in ("x", "m%%%", "", "mbm90"):
        with pytest.raises(MailError):
            caja.read_message(malo)


def test_attachments_are_listed_and_read(entorno) -> None:
    buzon, caja, _ = entorno
    m = email.message.EmailMessage()
    m["From"], m["To"], m["Subject"] = "bob@x.test", ANA, "Con adjunto"
    m.set_content("mirá el archivo")
    m.add_attachment(b"contenido del pdf", maintype="application", subtype="pdf", filename="factura.pdf")
    buzon.carpeta("INBOX").agregar(m.as_bytes(policy=email.policy.SMTP))
    ident = caja.search("", 1)["results"][0]["id"]
    leido = caja.read_message(ident)
    assert leido["attachments"] == [{"id": "p1", "name": "factura.pdf", "mime": "application/pdf", "size": 17}]
    assert caja.read_attachment(ident, "p1") == b"contenido del pdf"
    with pytest.raises(MailError):
        caja.read_attachment(ident, "../../etc")
    with pytest.raises(MailError):
        caja.read_attachment(ident, "p7")


def test_labels_are_folders(entorno) -> None:
    buzon, caja, _ = entorno
    nueva = caja.create_label("Señales")
    assert nueva["name"] == "Señales" and "Se&APE-ales" in buzon.carpetas
    etiquetas = caja.labels()
    assert {e["id"] for e in etiquetas if e["type"] == "system"} == {"INBOX", "UNREAD", "STARRED", "TRASH", "SPAM"}
    assert [e["name"] for e in etiquetas if e["type"] == "user"] == ["Señales"]
    with pytest.raises(MailError, match="carpeta"):
        caja.create_label('mal"nombre')


def test_organize_flags_then_moves(entorno) -> None:
    buzon, caja, _ = entorno
    _sembrar(buzon)
    ids = [r["id"] for r in caja.search("from:bob@x.test", 10)["results"]]
    assert caja.organize(ids, [], ["UNREAD"]) == 2
    assert all("\\Seen" in m.flags for m in buzon.carpeta("INBOX").mensajes if "bob" in m.raw.decode())
    assert caja.organize(ids, ["STARRED"], []) == 2
    # Archivar: sale de la bandeja a la carpeta de archivo, con sus marcas.
    assert caja.organize(ids, [], ["INBOX"]) == 2
    assert len(buzon.carpeta("Archive").mensajes) == 2
    assert all("\\Flagged" in m.flags for m in buzon.carpeta("Archive").mensajes)
    assert len(buzon.carpeta("INBOX").mensajes) == 1
    archivados = [r["id"] for r in caja.search("in:archive", 10)["results"]]
    assert caja.organize(archivados[:1], ["TRASH"], []) == 1
    assert len(buzon.carpeta("Trash").mensajes) == 1
    papelera = caja.search("in:trash", 10)["results"][0]["id"]
    assert caja.organize([papelera], [], ["TRASH"]) == 1
    assert len(buzon.carpeta("Trash").mensajes) == 0 and len(buzon.carpeta("INBOX").mensajes) == 2


def test_organize_to_a_user_folder_and_back(entorno) -> None:
    buzon, caja, _ = entorno
    _sembrar(buzon)
    carpeta = caja.create_label("Facturas")
    ids = [r["id"] for r in caja.search("subject:Factura", 10)["results"]]
    caja.organize(ids, [carpeta["id"]], [])
    assert len(buzon.carpeta("Facturas").mensajes) == 2
    en_carpeta = [r["id"] for r in caja.search(f"label:{carpeta['id']}", 10)["results"]]
    caja.organize(en_carpeta, [], [carpeta["id"]])
    assert len(buzon.carpeta("Facturas").mensajes) == 0 and len(buzon.carpeta("INBOX").mensajes) == 3


def test_organize_refuses_what_imap_cannot_do(entorno) -> None:
    buzon, caja, _ = entorno
    _sembrar(buzon)
    ident = caja.search("", 1)["results"][0]["id"]
    with pytest.raises(MailError, match="importante"):
        caja.organize([ident], ["IMPORTANT"], [])
    with pytest.raises(MailError, match="spam"):
        caja.organize([ident], ["SPAM"], [])
    with pytest.raises(MailError, match="una sola carpeta"):
        caja.organize([ident], ["TRASH", "INBOX"], ["INBOX"])
    with pytest.raises(MailError, match="qué etiquetas"):
        caja.organize([ident], [], [])


def test_without_move_it_copies_and_expunges_only_those(tmp_path: Path) -> None:
    buzon = BuzonFalso(ANA, capacidades=("UIDPLUS",))
    with servidores(buzon) as (b, imap, smtp):
        _sembrar(b)
        # Otro correo ya marcado para borrar por otro programa: un EXPUNGE suelto se lo llevaría.
        b.carpeta("INBOX").mensajes[0].flags.add("\\Deleted")
        caja = ImapMailBox(_cuenta(imap, smtp.server_address[1]))
        ident = caja.search("subject:Reunión", 10)["results"][0]["id"]
        assert caja.organize([ident], ["TRASH"], []) == 1
        assert len(b.carpeta("Trash").mensajes) == 1
        assert len(b.carpeta("INBOX").mensajes) == 2  # el marcado por otro sigue ahí
        assert "EXPUNGE" not in b.comandos and "UID EXPUNGE" in b.comandos


def test_without_move_nor_uidplus_nothing_moves(tmp_path: Path) -> None:
    buzon = BuzonFalso(ANA, capacidades=())
    with servidores(buzon) as (b, imap, smtp):
        _sembrar(b)
        caja = ImapMailBox(_cuenta(imap, smtp.server_address[1]))
        ident = caja.search("", 1)["results"][0]["id"]
        with pytest.raises(MailError, match="no se movió nada"):
            caja.organize([ident], ["TRASH"], [])
        assert len(b.carpeta("INBOX").mensajes) == 3 and "UID EXPUNGE" not in b.comandos


def test_drafts_create_edit_and_reply(entorno) -> None:
    buzon, caja, smtp = entorno
    _sembrar(buzon)
    original = caja.search("subject:Reunión", 10)["results"][0]
    borrador = caja.create_draft(
        "eva@y.test", "Re: Reunión del lunes", "Dale, a las diez.", reply_to_message_id=original["id"]
    )
    guardado = email.message_from_bytes(buzon.carpeta("Drafts").mensajes[0].raw)
    assert guardado["In-Reply-To"] == "<r1@y.test>" and guardado["From"] == ANA
    assert {"\\Draft", "\\Seen"} <= buzon.carpeta("Drafts").mensajes[0].flags
    assert borrador["thread_id"] == original["thread_id"]
    assert [d["subject"] for d in caja.drafts(10)] == ["Re: Reunión del lunes"]

    editado = caja.update_draft(borrador["id"], body="Dale, a las once.")
    assert editado["id"] != borrador["id"]
    assert len(buzon.carpeta("Drafts").mensajes) == 1
    leido = caja.read_draft(editado["id"])
    assert leido["body"].strip() == "Dale, a las once." and leido["to"] == "eva@y.test"
    nuevo = email.message_from_bytes(buzon.carpeta("Drafts").mensajes[0].raw)
    assert nuevo["In-Reply-To"] == "<r1@y.test>"
    assert smtp.enviados == []


def test_a_draft_with_attachments_is_not_edited(entorno) -> None:
    buzon, caja, _ = entorno
    m = email.message.EmailMessage()
    m["From"], m["To"], m["Subject"] = ANA, "bob@x.test", "Con adjunto"
    m.set_content("hola")
    m.add_attachment(b"x", maintype="application", subtype="pdf", filename="a.pdf")
    buzon.carpeta("Drafts").agregar(m.as_bytes(policy=email.policy.SMTP), {"\\Draft"})
    ident = caja.drafts(1)[0]["id"]
    with pytest.raises(MailError, match="adjuntos"):
        caja.update_draft(ident, body="otro")
    assert len(buzon.carpeta("Drafts").mensajes) == 1


def test_send_draft_sends_what_was_approved_and_keeps_a_copy(entorno) -> None:
    buzon, caja, smtp = entorno
    _sembrar(buzon)
    original = caja.search("subject:Reunión", 10)["results"][0]
    borrador = caja.create_draft(
        "eva@y.test", "Re: Reunión del lunes", "Dale.", cc=["bob@x.test"], reply_to_message_id=original["id"]
    )
    aprobado = caja.read_draft(borrador["id"])
    enviado = caja.send_draft(borrador["id"], aprobado)
    assert len(smtp.enviados) == 1
    salida = smtp.enviados[0]
    assert salida.remitente == ANA and salida.destinatarios == ["eva@y.test", "bob@x.test"]
    mensaje = email.message_from_bytes(salida.datos, policy=email.policy.default)
    assert mensaje["In-Reply-To"] == "<r1@y.test>" and mensaje["Subject"] == "Re: Reunión del lunes"
    assert enviado.startswith("m") and len(buzon.carpeta("Sent").mensajes) == 1
    # El borrador que salió se borra.
    assert buzon.carpeta("Drafts").mensajes == []


def test_send_draft_refuses_if_it_changed(entorno) -> None:
    buzon, caja, smtp = entorno
    borrador = caja.create_draft("eva@y.test", "Hola", "Texto viejo")
    aprobado = caja.read_draft(borrador["id"])
    otro = caja.update_draft(borrador["id"], body="Texto nuevo")
    with pytest.raises(MailError, match="cambió"):
        caja.send_draft(otro["id"], aprobado)
    assert smtp.enviados == []


def test_a_draft_with_bcc_cannot_be_proposed(entorno) -> None:
    buzon, caja, _ = entorno
    m = email.message.EmailMessage()
    m["From"], m["To"], m["Bcc"], m["Subject"] = ANA, "bob@x.test", "oculto@x.test", "Con copia oculta"
    m.set_content("hola")
    buzon.carpeta("Drafts").agregar(m.as_bytes(policy=email.policy.SMTP), {"\\Draft"})
    with pytest.raises(MailError, match="copia oculta"):
        caja.read_draft(caja.drafts(1)[0]["id"])


def test_send_message_refused_recipient_is_not_sent(entorno) -> None:
    _, caja, smtp = entorno
    smtp.rechazar.add("nadie@x.test")
    with pytest.raises(MailError, match="nadie@x.test"):
        caja.send_message("nadie@x.test", "Hola", "texto")
    assert smtp.enviados == []


def test_a_cut_during_data_is_an_unknown_outcome(entorno) -> None:
    buzon, caja, smtp = entorno
    smtp.cortar_en_data = True
    with pytest.raises(SendOutcomeUnknown):
        caja.send_message("bob@x.test", "Hola", "texto")
    assert buzon.carpeta("Sent").mensajes == []


def test_bad_recipients_are_refused_before_connecting(entorno) -> None:
    buzon, caja, smtp = entorno
    for malo in ("no-es-correo", "a@b.test, Bcc: c@d.test", "a@b.test\r\nBcc: c@d.test"):
        with pytest.raises(MailError):
            caja.send_message(malo, "Hola", "texto")
    assert smtp.logins == [] and smtp.enviados == []
    assert caja.check_recipients('"Bob" <bob@x.test>', ["eva@y.test"]) == ("bob@x.test", ["eva@y.test"])


def test_filters_do_not_exist_over_imap(entorno) -> None:
    _, caja, _ = entorno
    for llamada in (
        lambda: caja.filters(),
        lambda: caja.create_filter({"from": "x"}, ["INBOX"], []),
        lambda: caja.delete_filter("x"),
    ):
        with pytest.raises(MailError, match="filtros no existen"):
            llamada()


def test_a_rejected_password_marks_the_account_for_reconnecting(tmp_path: Path) -> None:
    boveda = BovedaImap(tmp_path / "host.json")
    with servidores(BuzonFalso(ANA)) as (_, imap, smtp):
        boveda.put(_cuenta(imap, smtp.server_address[1]))
        caja = ImapMailBox(_cuenta(imap, smtp.server_address[1], clave="la-cambiaron"), boveda=boveda)
        with pytest.raises(MailError, match="conectar la cuenta de nuevo"):
            caja.search("", 5)
    assert [c.status for c in boveda.accounts()] == ["reconnect"]


def test_the_server_down_is_a_plain_mail_error(tmp_path: Path) -> None:
    from fake_correo import puerto_cerrado

    caja = ImapMailBox(_cuenta(puerto_cerrado(), puerto_cerrado()))
    with pytest.raises(MailError, match="No se pudo hablar con el servidor"):
        caja.search("", 5)


# --- los bots reciben y abren las cuentas IMAP ---------------------------------------------


def _con_bot(tmp_path: Path, imap: int, smtp: int):
    from daimon_host.bots.store import BotStore
    from daimon_host.mail.google import GoogleMail
    from daimon_host.mail.vault import MailVault

    vault = MailVault(tmp_path / "mail-accounts.json", tmp_path / "mail-vault.key")
    mail = GoogleMail(vault, redirect_uri="http://127.0.0.1:8180/v1/mail/oauth/callback")
    boveda = BovedaImap(tmp_path / "host.json")
    boveda.put(_cuenta(imap, smtp))
    store = BotStore(tmp_path / "bots.db")
    bot = store.create_bot(name="Correo", mission="Ordenar.", mail_account=ANA)
    return store, bot, mail, vault, boveda


def test_the_bots_get_imap_accounts_to_choose_and_open(tmp_path: Path) -> None:
    from daimon_host import server
    from daimon_host.bots.mail_tools import CuentaNoDisponible

    with servidores(BuzonFalso(ANA)) as (buzon, imap, smtp):
        store, bot, mail, vault, boveda = _con_bot(tmp_path, imap, smtp.server_address[1])
        # La lista de Gmail sale de la bóveda de siempre (vacía en las pruebas); la IMAP se suma atrás.
        assert server._cuentas_de_correo_para_bots(boveda)() == [ANA]
        assert server._cuentas_de_correo_para_bots()() == []
        buzon_de = server._buzon_de_correo_para_bots(store, mail, vault, boveda)
        caja = buzon_de(bot["id"])
        assert isinstance(caja, ImapMailBox)
        buzon.carpeta("INBOX").agregar(correo("bob@x.test", ANA, "Hola bot", "texto"))
        assert [r["subject"] for r in caja.search("", 5)["results"]] == ["Hola bot"]

        boveda._vault.set_status(ANA, "reconnect")
        with pytest.raises(CuentaNoDisponible) as reconectar:
            buzon_de(bot["id"])
        assert reconectar.value.motivo == "reconectar"
        boveda.delete(ANA)
        with pytest.raises(CuentaNoDisponible) as ida:
            buzon_de(bot["id"])
        assert ida.value.motivo == "desconocido"
    # Sin bóveda IMAP (host viejo), una cuenta que no es de Gmail sigue siendo desconocida.
    with pytest.raises(CuentaNoDisponible):
        server._buzon_de_correo_para_bots(store, mail, vault)(bot["id"])


def test_a_bot_reads_and_orders_its_imap_account_with_the_real_tools(tmp_path: Path) -> None:
    import asyncio

    from daimon_host.bots.mail_tools import MailTools

    with servidores(BuzonFalso(ANA)) as (buzon, imap, smtp):
        _sembrar(buzon)
        caja = ImapMailBox(_cuenta(imap, smtp.server_address[1]))
        notas: list[str] = []
        herramientas = MailTools(caja, emit_note=notas.append)

        def llamar(nombre: str, args: dict) -> str:
            return asyncio.run(herramientas.call(nombre, args))

        encontrados = llamar("buscar_correo", {"consulta": "from:bob@x.test"})
        assert "Factura de enero" in encontrados and not encontrados.startswith("Error")
        ident = caja.search("subject:Reunión", 5)["results"][0]["id"]
        leido = llamar("leer_correo", {"id": ident})
        assert "¿Nos vemos para la reunión?" in leido
        ordenado = llamar("ordenar_correos", {"accion": "archivar", "ids": [ident]})
        assert not ordenado.startswith("Error"), ordenado
        assert len(buzon.carpeta("Archive").mensajes) == 1
        assert llamar("ver_filtros", {}).startswith("Error:") and "filtros no existen" in llamar("ver_filtros", {})
        borrador = llamar("crear_borrador", {"para": "eva@y.test", "asunto": "Hola", "cuerpo": "Texto"})
        assert not borrador.startswith("Error"), borrador
        assert len(buzon.carpeta("Drafts").mensajes) == 1
        assert smtp.enviados == []


def test_the_mail_status_lists_imap_accounts_and_disconnect_removes_them(tmp_path: Path) -> None:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from daimon_host.mail.routes import build_mail_router

    with servidores(BuzonFalso(ANA)) as (_, imap, smtp):
        _store, _bot, mail, vault, boveda = _con_bot(tmp_path, imap, smtp.server_address[1])
    quitadas: list[str] = []
    app = FastAPI()
    app.include_router(build_mail_router(vault, mail, on_account_removed=quitadas.append, imap=boveda))
    client = TestClient(app)
    estado = client.get("/v1/mail/status").json()
    assert [(c["email"], c["kind"]) for c in estado["accounts"]] == [(ANA, "imap")]
    assert "clave-de-app" not in client.get("/v1/mail/status").text
    assert client.delete(f"/v1/mail/accounts/{ANA}").json() == {"revoked": True}
    assert quitadas == [ANA] and boveda.emails() == set()
    assert client.delete(f"/v1/mail/accounts/{ANA}").status_code == 404


def test_reading_opens_folders_read_only(entorno) -> None:
    buzon, caja, _ = entorno
    _sembrar(buzon)
    ident = caja.search("", 5)["results"][0]["id"]
    caja.read_message(ident)
    caja.read_thread(caja.read_message(ident)["thread_id"])
    caja.labels()
    caja.drafts(5)
    # Leer nunca abre una carpeta para escribir: EXAMINE, no SELECT.
    assert "SELECT" not in buzon.comandos and "EXAMINE" in buzon.comandos


# --- lo que encontró la revisión de seguridad ------------------------------------------------


def test_the_bot_can_label_with_imap_folders(entorno) -> None:
    import asyncio

    from daimon_host.bots.mail_tools import MailTools

    buzon, caja, _ = entorno
    _sembrar(buzon)
    herramientas = MailTools(caja, emit_note=lambda _nota: None)
    carpeta = caja.create_label("Clientes")
    assert carpeta["id"].startswith("Label_")
    ident = caja.search("subject:Reunión", 5)["results"][0]["id"]
    salida = asyncio.run(
        herramientas.call("ordenar_correos", {"accion": "etiquetar", "ids": [ident], "agregar": [carpeta["id"]]})
    )
    assert not salida.startswith("Error"), salida
    assert len(buzon.carpeta("Clientes").mensajes) == 1


def test_taking_out_of_trash_does_not_move_a_mail_from_another_folder(entorno) -> None:
    buzon, caja, _ = entorno
    _sembrar(buzon)
    carpeta = caja.create_label("Clientes")
    ident = caja.search("subject:Reunión", 5)["results"][0]["id"]
    caja.organize([ident], [carpeta["id"]], [])
    en_clientes = caja.search(f"label:{carpeta['id']}", 5)["results"][0]["id"]
    caja.organize([en_clientes], [], ["TRASH"])
    caja.organize([en_clientes], [], ["SPAM"])
    otra = caja.create_label("Otra")
    caja.organize([en_clientes], [], [otra["id"]])
    assert len(buzon.carpeta("Clientes").mensajes) == 1 and len(buzon.carpeta("INBOX").mensajes) == 2


def test_a_huge_mail_is_not_loaded_whole(entorno, monkeypatch) -> None:
    import daimon_host.mail.imap as modulo

    buzon, caja, _ = entorno
    _sembrar(buzon)
    monkeypatch.setattr(modulo, "_TOPE_CORREO", 100)
    ident = caja.search("subject:Reunión", 5)["results"][0]["id"]
    with pytest.raises(MailError, match="30 MB"):
        caja.read_message(ident)
    hilo = caja.search("subject:Factura", 5)["results"][0]["thread_id"]
    correos = caja.read_thread(hilo)
    # En el hilo van con sus cabeceras, sin el cuerpo.
    assert [c["subject"] for c in correos] == ["Factura de enero", "Re: Factura de enero"]
    assert all(c["body"] == "" for c in correos)


def test_an_absurd_date_says_so(entorno) -> None:
    _, caja, _ = entorno
    with pytest.raises(MailError, match="fuera de lo que se puede buscar"):
        caja.search("older_than:9999y", 5)


def test_a_badly_encoded_folder_name_does_not_break_the_list() -> None:
    assert _de_utf7("Mal&*&-nombre") == "Mal&*&-nombre"
    assert _de_utf7("Mal&AA-") == "Mal&AA-"
