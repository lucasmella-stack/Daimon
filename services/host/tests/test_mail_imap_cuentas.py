"""Conectar una cuenta por IMAP/SMTP: se entra a los dos servidores antes de guardar, va cifrada y la clave no vuelve."""

from __future__ import annotations

import stat
from pathlib import Path

import pytest
from fake_correo import BuzonFalso, puerto_cerrado, servidores
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.mail.imap_cuentas import BovedaImap, CuentaInvalida, armar_cuenta, probar
from daimon_host.mail.imap_routes import build_imap_router

CLAVE = "clave-de-app"
EMAIL = "ana@example.test"


def _datos(imap: int, smtp: int, **extra: object) -> dict[str, object]:
    return {
        "email": EMAIL,
        "password": CLAVE,
        "imap_host": "127.0.0.1",
        "imap_port": imap,
        "imap_security": "plain",
        "smtp_host": "127.0.0.1",
        "smtp_port": smtp,
        "smtp_security": "plain",
        **extra,
    }


def _cliente(tmp_path: Path, **kwargs: object) -> tuple[TestClient, BovedaImap, list[str]]:
    boveda = BovedaImap(tmp_path / "host.json")
    quitadas: list[str] = []
    app = FastAPI()
    app.include_router(build_imap_router(boveda, on_account_removed=quitadas.append, **kwargs))
    return TestClient(app), boveda, quitadas


def test_connecting_logs_into_both_servers_and_stores_the_account_encrypted(tmp_path: Path) -> None:
    client, boveda, _ = _cliente(tmp_path)
    with servidores() as (buzon, imap, smtp):
        respuesta = client.post("/v1/mail/imap/accounts", json=_datos(imap, smtp.server_address[1]))
        assert respuesta.status_code == 200, respuesta.text
        assert CLAVE not in respuesta.text
        assert buzon.logins == [EMAIL] and smtp.logins == [EMAIL]
        # Entra, mira la bandeja sin tocarla y sale: no lee correos ni manda nada.
        assert "UID FETCH" not in buzon.comandos and "APPEND" not in buzon.comandos
        assert smtp.enviados == []
    assert respuesta.json()["email"] == EMAIL and respuesta.json()["imap_host"] == "127.0.0.1"
    archivo = tmp_path / "imap-accounts.json"
    assert stat.S_IMODE(archivo.stat().st_mode) == 0o600
    assert stat.S_IMODE((tmp_path / "imap-accounts.key").stat().st_mode) == 0o600
    assert CLAVE not in archivo.read_text(encoding="utf-8") and "127.0.0.1" not in archivo.read_text(encoding="utf-8")
    assert boveda.get(EMAIL).password == CLAVE

    estado = client.get("/v1/mail/imap")
    assert CLAVE not in estado.text
    assert [c["email"] for c in estado.json()["accounts"]] == [EMAIL]
    assert estado.json()["accounts"][0]["imap_host"] == "127.0.0.1"


def test_a_wrong_password_is_never_stored(tmp_path: Path) -> None:
    client, _, _ = _cliente(tmp_path)
    with servidores() as (_, imap, smtp):
        respuesta = client.post(
            "/v1/mail/imap/accounts", json=_datos(imap, smtp.server_address[1], password="otra-MALA")
        )
    assert respuesta.status_code == 400
    assert respuesta.json()["detail"].startswith("El servidor de entrada rechazó el usuario o la contraseña")
    assert "otra-MALA" not in respuesta.text
    assert not (tmp_path / "imap-accounts.json").exists()


def test_the_outgoing_server_is_checked_too(tmp_path: Path) -> None:
    client, _, _ = _cliente(tmp_path)
    with servidores(usuario_smtp="otro@example.test") as (_, imap, smtp):
        respuesta = client.post("/v1/mail/imap/accounts", json=_datos(imap, smtp.server_address[1]))
    assert respuesta.status_code == 400
    assert respuesta.json()["detail"].startswith("El servidor de salida rechazó")
    assert not (tmp_path / "imap-accounts.json").exists()


def test_an_unreachable_server_says_so(tmp_path: Path) -> None:
    client, _, _ = _cliente(tmp_path)
    with servidores() as (_, _imap, smtp):
        respuesta = client.post("/v1/mail/imap/accounts", json=_datos(puerto_cerrado(), smtp.server_address[1]))
    assert respuesta.status_code == 400
    assert respuesta.json()["detail"] == "No se pudo conectar con el servidor de entrada: revisá el nombre y el puerto."


@pytest.mark.parametrize(
    ("cambio", "detalle"),
    [
        (
            {"imap_host": "imap.ejemplo.com", "imap_security": "plain"},
            "El servidor de entrada tiene que usar cifrado (ssl o starttls).",
        ),
        (
            {"smtp_host": "smtp.ejemplo.com", "smtp_security": "plain"},
            "El servidor de salida tiene que usar cifrado (ssl o starttls).",
        ),
        ({"imap_port": 70000}, "El puerto de entrada tiene que ser un número entre 1 y 65535."),
        ({"imap_port": True}, "El puerto de entrada tiene que ser un número entre 1 y 65535."),
        ({"imap_host": "imap.ejemplo.com/x"}, "El servidor de entrada no parece un nombre de servidor."),
        ({"imap_security": "nada"}, "La seguridad del servidor de entrada tiene que ser ssl o starttls."),
        ({"email": "no-es-correo"}, "Esa dirección no parece un correo."),
        ({"email": "a@b"}, "Esa dirección no parece un correo."),
        ({"password": "  "}, "Falta la contraseña de aplicación."),
        ({"password": "a\r\nb"}, "La contraseña tiene caracteres que no pueden ir."),
        ({"email": "yo@gmail.com"}, "Las cuentas de Gmail se conectan con el botón de Gmail, sin contraseña."),
        (
            {"email": "yo@hotmail.com"},
            "Outlook y Hotmail no aceptan contraseña por IMAP: se conectan con el botón de Outlook, entrando con tu cuenta de Microsoft.",
        ),
    ],
)
def test_bad_data_is_refused_before_touching_the_network(
    tmp_path: Path, cambio: dict[str, object], detalle: str
) -> None:
    client, _, _ = _cliente(tmp_path)
    datos = _datos(puerto_cerrado(), puerto_cerrado()) | cambio
    respuesta = client.post("/v1/mail/imap/accounts", json=datos)
    assert respuesta.status_code == 400 and respuesta.json()["detail"] == detalle


@pytest.mark.parametrize("cuerpo", ["no-json", "[]", "null"])
def test_a_malformed_body_is_refused_without_echoing_it(tmp_path: Path, cuerpo: str) -> None:
    client, _, _ = _cliente(tmp_path)
    respuesta = client.post("/v1/mail/imap/accounts", content=cuerpo)
    assert respuesta.status_code == 400 and respuesta.json() == {"detail": "Faltan datos de la cuenta, o llegaron mal."}


def test_known_providers_fill_in_their_servers() -> None:
    icloud = armar_cuenta({"email": "Ana@iCloud.com", "password": "x"})
    assert (icloud.imap_host, icloud.imap_port, icloud.imap_security) == ("imap.mail.me.com", 993, "ssl")
    assert (icloud.smtp_host, icloud.smtp_port, icloud.smtp_security) == ("smtp.mail.me.com", 587, "starttls")
    # iCloud entra a IMAP con la parte antes de la @, y a SMTP con la dirección entera.
    assert (icloud.imap_user, icloud.smtp_user, icloud.email) == ("ana", "ana@icloud.com", "ana@icloud.com")
    yahoo = armar_cuenta({"email": "ana@yahoo.com.ar", "password": "x"})
    assert (yahoo.imap_host, yahoo.smtp_host, yahoo.smtp_security, yahoo.provider) == (
        "imap.mail.yahoo.com",
        "smtp.mail.yahoo.com",
        "ssl",
        "yahoo",
    )
    # Lo que la persona escribe gana sobre el proveedor.
    corregida = armar_cuenta({"email": "ana@yahoo.com", "password": "x", "smtp_port": 587, "smtp_security": "starttls"})
    assert (corregida.smtp_port, corregida.smtp_security) == (587, "starttls")
    with pytest.raises(CuentaInvalida, match="Falta el servidor de entrada"):
        armar_cuenta({"email": "ana@midominio.test", "password": "x"})


def test_the_password_never_shows_in_a_repr() -> None:
    cuenta = armar_cuenta({"email": "ana@icloud.com", "password": "SECRETA-123"})
    assert "SECRETA-123" not in repr(cuenta) and "SECRETA-123" not in str(cuenta.publica())


def test_the_same_address_as_a_gmail_account_is_refused(tmp_path: Path) -> None:
    client, _, _ = _cliente(tmp_path, gmail_accounts=lambda: {EMAIL})
    with servidores() as (buzon, imap, smtp):
        respuesta = client.post("/v1/mail/imap/accounts", json=_datos(imap, smtp.server_address[1]))
        assert buzon.logins == []
    assert respuesta.status_code == 409 and respuesta.json()["detail"] == "Esa dirección ya está conectada como Gmail."


def test_disconnecting_removes_it_and_tells_the_bots(tmp_path: Path) -> None:
    client, boveda, quitadas = _cliente(tmp_path)
    with servidores() as (_, imap, smtp):
        assert client.post("/v1/mail/imap/accounts", json=_datos(imap, smtp.server_address[1])).status_code == 200
    assert client.delete("/v1/mail/imap/accounts/ANA@example.test").json() == {"ok": True}
    assert quitadas == [EMAIL] and boveda.emails() == set()
    assert client.delete(f"/v1/mail/imap/accounts/{EMAIL}").status_code == 404


def test_a_lost_key_locks_until_starting_over(tmp_path: Path) -> None:
    client, _, quitadas = _cliente(tmp_path)
    with servidores() as (_, imap, smtp):
        datos = _datos(imap, smtp.server_address[1])
        assert client.post("/v1/mail/imap/accounts", json=datos).status_code == 200
        (tmp_path / "imap-accounts.key").unlink()
        estado = client.get("/v1/mail/imap").json()
        assert estado["locked"] is True and estado["accounts"] == []
        assert client.post("/v1/mail/imap/accounts", json=datos).status_code == 409
        # Empezar de nuevo es DELETE: un POST sin cuerpo lo dispararía cualquier página.
        assert client.post("/v1/mail/imap").status_code == 405
        assert client.delete("/v1/mail/imap").json() == {"ok": True}
        assert client.get("/v1/mail/imap").json()["locked"] is False
        assert client.post("/v1/mail/imap/accounts", json=datos).status_code == 200
    # La cuenta que no se podía leer igual se le retira a los bots al empezar de nuevo.
    assert quitadas == [EMAIL]


def test_starting_over_tells_the_bots_about_every_account(tmp_path: Path) -> None:
    client, _, quitadas = _cliente(tmp_path)
    with servidores() as (_, imap, smtp):
        assert client.post("/v1/mail/imap/accounts", json=_datos(imap, smtp.server_address[1])).status_code == 200
    assert client.delete("/v1/mail/imap").json() == {"ok": True}
    assert quitadas == [EMAIL]


def test_the_status_lists_providers_and_the_ones_that_do_not_go_through_imap(tmp_path: Path) -> None:
    client, _, _ = _cliente(tmp_path)
    estado = client.get("/v1/mail/imap").json()
    ids = [p["id"] for p in estado["providers"]]
    assert {"icloud", "yahoo", "fastmail"} <= set(ids)
    assert "hotmail.com" in estado["unsupported"] and "gmail.com" in estado["unsupported"]
    assert list(tmp_path.iterdir()) == []


def test_probar_only_selects_read_only(tmp_path: Path) -> None:
    buzon = BuzonFalso()
    with servidores(buzon) as (_, imap, smtp):
        probar(armar_cuenta(_datos(imap, smtp.server_address[1])))
    assert buzon.comandos.count("EXAMINE") == 1 and "SELECT" not in buzon.comandos


def test_the_host_mounts_the_routes(tmp_path: Path) -> None:
    from daimon_host.backends import StubBackend
    from daimon_host.server import create_app

    app = create_app(local_backend=StubBackend(), cloud_backend=None, config_path=tmp_path / "host.json")
    assert TestClient(app).get("/v1/mail/imap").json()["locked"] is False


def test_the_password_never_reaches_the_logs(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level("DEBUG")
    client, _, _ = _cliente(tmp_path)
    with servidores() as (_, imap, smtp):
        client.post("/v1/mail/imap/accounts", json=_datos(imap, smtp.server_address[1], password="otra-MALA"))
        client.post("/v1/mail/imap/accounts", json=_datos(imap, smtp.server_address[1]))
        client.post("/v1/mail/imap/accounts", json=_datos(puerto_cerrado(), smtp.server_address[1]))
    assert CLAVE not in caplog.text and "otra-MALA" not in caplog.text


def test_a_failed_starttls_never_sends_the_password_in_the_clear(tmp_path: Path) -> None:
    from daimon_host.mail.imap_cuentas import abrir_smtp

    with servidores() as (_, imap, smtp):
        smtp.ofrecer_starttls = True
        cuenta = armar_cuenta(_datos(imap, smtp.server_address[1], smtp_security="starttls"))
        # Python 3.14 ya corta con un error; el código además mira el 220 por si otra versión no lo hace.
        with pytest.raises(CuentaInvalida, match="servidor de salida"):
            abrir_smtp(cuenta)
        assert smtp.logins == []


@pytest.mark.parametrize("campo", ["password", "username"])
def test_non_ascii_credentials_are_refused_with_a_reason(tmp_path: Path, campo: str) -> None:
    client, _, _ = _cliente(tmp_path)
    respuesta = client.post(
        "/v1/mail/imap/accounts", json=_datos(puerto_cerrado(), puerto_cerrado(), **{campo: "contraseña"})
    )
    assert respuesta.status_code == 400
    assert "caracteres que no pueden ir" in respuesta.json()["detail"]
