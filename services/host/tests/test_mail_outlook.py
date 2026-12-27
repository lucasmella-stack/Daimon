"""Outlook: entrar con Microsoft (PKCE, sin secreto), guardar la cuenta y entrar a IMAP/SMTP con XOAUTH2.

Microsoft es un `httpx.MockTransport`; los servidores de correo son los falsos de `fake_correo`, que hablan
XOAUTH2 como Outlook. Nada toca la red ni ~/.config/daimon.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
from dataclasses import asdict
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from fake_correo import BuzonFalso, servidores
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.mail import imap_cuentas
from daimon_host.mail.imap_cuentas import BovedaImap, CuentaInvalida, abrir_imap, abrir_smtp, probar
from daimon_host.mail.imap_routes import build_imap_router
from daimon_host.mail.outlook import CLIENT_ID, ConexionFallida, OutlookMail, cuenta_outlook

EMAIL = "ana@outlook.com"
REDIRECT = "http://127.0.0.1:8180/v1/mail/outlook/callback"
ACCESO = "token-de-acceso"
REFRESCO = "token-de-refresco"
TODOS = (
    "https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send openid email offline_access"
)


def _id_token(**reclamos: object) -> str:
    def parte(datos: dict[str, object]) -> str:
        return base64.urlsafe_b64encode(json.dumps(datos).encode()).rstrip(b"=").decode()

    return f"{parte({'alg': 'none'})}.{parte(reclamos)}.firma"


class FakeMicrosoft:
    """Hace de login.microsoftonline.com/…/token. Guarda cada pedido."""

    def __init__(self) -> None:
        self.pedidos: list[dict[str, str]] = []
        self.respuesta: tuple[int, object] = (
            200,
            {
                "access_token": ACCESO,
                "refresh_token": REFRESCO,
                "expires_in": 3600,
                "scope": TODOS,
                "id_token": _id_token(preferred_username="Ana@Outlook.com"),
            },
        )
        self.caido = False
        self.transport = httpx.MockTransport(self._atender)

    def _atender(self, request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/common/oauth2/v2.0/token"
        self.pedidos.append({k: v[0] for k, v in parse_qs(request.content.decode()).items()})
        if self.caido:
            raise httpx.ConnectError("sin red", request=request)
        status, cuerpo = self.respuesta
        return httpx.Response(status, json=cuerpo)


class Reloj:
    def __init__(self) -> None:
        self.t = 1_000.0

    def __call__(self) -> float:
        return self.t


@pytest.fixture(autouse=True)
def _sin_proveedor_de_tokens():
    """Cada prueba arranca sin quién dé tokens, como un host recién levantado."""
    imap_cuentas.usar_tokens(None)
    yield
    imap_cuentas.usar_tokens(None)


@pytest.fixture
def boveda(tmp_path: Path) -> BovedaImap:
    return BovedaImap(tmp_path / "config.json")


def _outlook(boveda: BovedaImap, ms: FakeMicrosoft, **extra: object) -> OutlookMail:
    extra.setdefault("probar_cuenta", lambda cuenta: None)
    return OutlookMail(boveda, redirect_uri=REDIRECT, transport=ms.transport, now=Reloj(), **extra)


def _estado(url: str) -> dict[str, str]:
    return {k: v[0] for k, v in parse_qs(urlparse(url).query).items()}


# --- el inicio de sesión -------------------------------------------------------------------------------


def test_the_login_url_is_microsofts_with_pkce_and_no_secret(boveda: BovedaImap) -> None:
    url = _outlook(boveda, FakeMicrosoft()).begin_connect()
    assert url.startswith("https://login.microsoftonline.com/common/oauth2/v2.0/authorize?")
    q = _estado(url)
    assert q["client_id"] == CLIENT_ID == "1ab6eca8-bcd2-4d92-b928-f7151ba5124c"
    assert q["redirect_uri"] == REDIRECT
    assert q["code_challenge_method"] == "S256" and len(q["code_challenge"]) == 43
    assert "IMAP.AccessAsUser.All" in q["scope"] and "SMTP.Send" in q["scope"] and "offline_access" in q["scope"]
    assert "client_secret" not in url


def test_finishing_trades_the_code_with_the_verifier_and_stores_the_account(boveda: BovedaImap) -> None:
    ms = FakeMicrosoft()
    probadas: list[object] = []
    outlook = _outlook(boveda, ms, probar_cuenta=probadas.append)
    q = _estado(outlook.begin_connect())

    cuenta = outlook.finish_connect(q["state"], "codigo")

    pedido = ms.pedidos[0]
    assert pedido["grant_type"] == "authorization_code" and pedido["code"] == "codigo"
    assert pedido["redirect_uri"] == REDIRECT and pedido["client_id"] == CLIENT_ID
    verificador = pedido["code_verifier"]
    desafio = base64.urlsafe_b64encode(hashlib.sha256(verificador.encode()).digest()).rstrip(b"=").decode()
    assert desafio == q["code_challenge"]
    assert "client_secret" not in pedido
    # Se probó antes de guardar, y se guardó con los servidores de Microsoft y sin contraseña.
    assert probadas == [cuenta]
    guardada = boveda.get(EMAIL)
    assert guardada.auth == "xoauth2" and guardada.password == REFRESCO
    assert (guardada.imap_host, guardada.imap_port, guardada.imap_security) == ("outlook.office365.com", 993, "ssl")
    assert (guardada.smtp_host, guardada.smtp_port, guardada.smtp_security) == (
        "smtp-mail.outlook.com",
        587,
        "starttls",
    )
    assert guardada.provider == "outlook" and guardada.imap_user == EMAIL
    # El access token del canje queda en memoria: entrar no vuelve a pedir otro.
    assert outlook.access_token(guardada) == ACCESO and len(ms.pedidos) == 1


def test_the_state_is_single_use(boveda: BovedaImap) -> None:
    outlook = _outlook(boveda, FakeMicrosoft())
    estado = _estado(outlook.begin_connect())["state"]
    outlook.finish_connect(estado, "codigo")
    with pytest.raises(ConexionFallida, match="venció o ya se usó"):
        outlook.finish_connect(estado, "codigo")


def test_an_unknown_state_never_reaches_microsoft(boveda: BovedaImap) -> None:
    ms = FakeMicrosoft()
    with pytest.raises(ConexionFallida):
        _outlook(boveda, ms).finish_connect("inventado", "codigo")
    assert ms.pedidos == []


@pytest.mark.parametrize(
    ("cambio", "motivo"),
    [
        ({"scope": "openid email offline_access"}, "leer y mandar"),
        ({"refresh_token": None}, "mantener la conexión"),
        ({"id_token": _id_token(name="Sin correo")}, "cuál es la dirección"),
    ],
)
def test_a_login_missing_something_is_not_stored(boveda: BovedaImap, cambio: dict, motivo: str) -> None:
    ms = FakeMicrosoft()
    ms.respuesta = (200, {**ms.respuesta[1], **cambio})  # type: ignore[dict-item]
    outlook = _outlook(boveda, ms)
    with pytest.raises(ConexionFallida, match=motivo):
        outlook.finish_connect(_estado(outlook.begin_connect())["state"], "codigo")
    assert boveda.emails() == set()


def test_microsoft_refusing_or_down_says_so_without_echoing_it(boveda: BovedaImap) -> None:
    ms = FakeMicrosoft()
    ms.respuesta = (400, {"error": "invalid_grant", "error_description": "AADSTS secreto-que-no-sale"})
    outlook = _outlook(boveda, ms)
    with pytest.raises(ConexionFallida) as rechazo:
        outlook.finish_connect(_estado(outlook.begin_connect())["state"], "codigo")
    assert "no aceptó" in str(rechazo.value) and "AADSTS" not in str(rechazo.value)
    ms.caido = True
    with pytest.raises(ConexionFallida, match="No se pudo hablar con Microsoft"):
        outlook.finish_connect(_estado(outlook.begin_connect())["state"], "codigo")


def test_an_account_that_cannot_get_in_is_never_stored(boveda: BovedaImap) -> None:
    def no_entra(cuenta: object) -> None:
        raise CuentaInvalida("El servidor no dejó entrar.")

    outlook = _outlook(boveda, FakeMicrosoft(), probar_cuenta=no_entra)
    with pytest.raises(ConexionFallida, match="no dejó entrar"):
        outlook.finish_connect(_estado(outlook.begin_connect())["state"], "codigo")
    assert boveda.emails() == set()


# --- el token de cada día -------------------------------------------------------------------------------


def test_an_expired_token_is_renewed_and_a_rotated_refresh_token_is_saved(boveda: BovedaImap) -> None:
    ms = FakeMicrosoft()
    reloj = Reloj()
    outlook = OutlookMail(
        boveda, redirect_uri=REDIRECT, transport=ms.transport, now=reloj, probar_cuenta=lambda c: None
    )
    outlook.finish_connect(_estado(outlook.begin_connect())["state"], "codigo")
    reloj.t += 3600
    ms.respuesta = (200, {"access_token": "otro-acceso", "refresh_token": "otro-refresco", "expires_in": 3600})

    assert outlook.access_token(boveda.get(EMAIL)) == "otro-acceso"
    assert ms.pedidos[-1]["grant_type"] == "refresh_token" and ms.pedidos[-1]["refresh_token"] == REFRESCO
    assert boveda.get(EMAIL).password == "otro-refresco"


def test_a_refused_refresh_token_asks_to_reconnect(boveda: BovedaImap) -> None:
    boveda.put(cuenta_outlook(EMAIL, "vencido"))
    ms = FakeMicrosoft()
    ms.respuesta = (400, {"error": "invalid_grant"})
    with pytest.raises(CuentaInvalida, match="volver a conectar"):
        _outlook(boveda, ms).access_token(boveda.get(EMAIL))
    assert {c.email: c.status for c in boveda.accounts()} == {EMAIL: "reconnect"}


def test_microsoft_down_while_renewing_does_not_mark_the_account(boveda: BovedaImap) -> None:
    boveda.put(cuenta_outlook(EMAIL, REFRESCO))
    ms = FakeMicrosoft()
    ms.caido = True
    with pytest.raises(CuentaInvalida, match="No se pudo hablar"):
        _outlook(boveda, ms).access_token(boveda.get(EMAIL))
    assert {c.email: c.status for c in boveda.accounts()} == {EMAIL: "ok"}


# --- XOAUTH2 contra los servidores ----------------------------------------------------------------------


def _local(imap: int, smtp: int) -> imap_cuentas.CuentaImap:
    from dataclasses import replace

    return replace(
        cuenta_outlook(EMAIL, REFRESCO),
        imap_host="127.0.0.1",
        imap_port=imap,
        imap_security="plain",
        smtp_host="127.0.0.1",
        smtp_port=smtp,
        smtp_security="plain",
    )


def test_imap_and_smtp_get_in_with_the_token_and_never_with_the_refresh_token() -> None:
    with servidores(BuzonFalso(usuario=EMAIL, token=ACCESO)) as (buzon, imap, smtp):
        imap_cuentas.usar_tokens(lambda cuenta: ACCESO)
        probar(_local(imap, smtp.server_address[1]))
        conexion = abrir_imap(_local(imap, smtp.server_address[1]))
        conexion.logout()
    assert "AUTHENTICATE" in buzon.comandos and "LOGIN" not in buzon.comandos
    assert buzon.logins.count(EMAIL) >= 2 and smtp.logins == [EMAIL]


def test_a_refused_token_says_to_reconnect_outlook() -> None:
    with servidores(BuzonFalso(usuario=EMAIL, token=ACCESO)) as (_, imap, smtp):
        imap_cuentas.usar_tokens(lambda cuenta: "token-viejo")
        with pytest.raises(CuentaInvalida, match="botón de Outlook"):
            abrir_imap(_local(imap, smtp.server_address[1]))
        with pytest.raises(CuentaInvalida, match="botón de Outlook"):
            abrir_smtp(_local(imap, smtp.server_address[1]))


def test_without_a_token_provider_an_outlook_account_does_not_try_a_password() -> None:
    with servidores(BuzonFalso(usuario=EMAIL, clave=REFRESCO, token=ACCESO)) as (buzon, imap, smtp):
        with pytest.raises(CuentaInvalida, match="Outlook"):
            abrir_imap(_local(imap, smtp.server_address[1]))
    assert "LOGIN" not in buzon.comandos


def test_old_accounts_without_auth_still_read_as_password(boveda: BovedaImap) -> None:
    from daimon_host.mail.imap_cuentas import CuentaImap

    vieja = {k: v for k, v in asdict(cuenta_outlook("ana@example.test", "clave")).items() if k != "auth"}
    boveda._vault.put_account("ana@example.test", json.dumps(vieja))
    assert boveda.get("ana@example.test").auth == "password"
    assert CuentaImap(**vieja).auth == "password"


# --- las rutas ------------------------------------------------------------------------------------------


def _cliente(boveda: BovedaImap, outlook: OutlookMail | None, abiertas: list[str]) -> TestClient:
    app = FastAPI()
    app.include_router(
        build_imap_router(boveda, outlook=outlook, open_browser=lambda url: abiertas.append(url) or True)
    )
    return TestClient(app)


def test_the_button_opens_microsoft_and_the_callback_stores_the_account(boveda: BovedaImap) -> None:
    abiertas: list[str] = []
    cliente = _cliente(boveda, _outlook(boveda, FakeMicrosoft()), abiertas)
    assert cliente.get("/v1/mail/imap").json()["outlook"] is True

    r = cliente.post("/v1/mail/imap/outlook")
    assert r.status_code == 200 and r.json()["opened"] is True and abiertas == [r.json()["auth_url"]]

    vuelta = cliente.get("/v1/mail/outlook/callback", params={"state": _estado(abiertas[0])["state"], "code": "c"})
    assert vuelta.status_code == 200 and "quedó conectada" in vuelta.text
    assert [c["email"] for c in cliente.get("/v1/mail/imap").json()["accounts"]] == [EMAIL]


@pytest.mark.parametrize(
    ("params", "texto"),
    [
        ({"error": "access_denied"}, "se canceló"),
        ({"state": "x"}, "no devolvió"),
        ({"state": "x", "code": "c"}, "venció"),
    ],
)
def test_a_bad_callback_explains_and_stores_nothing(boveda: BovedaImap, params: dict, texto: str) -> None:
    cliente = _cliente(boveda, _outlook(boveda, FakeMicrosoft()), [])
    vuelta = cliente.get("/v1/mail/outlook/callback", params=params)
    assert vuelta.status_code == 400 and texto in vuelta.text
    assert boveda.emails() == set()


def test_without_outlook_there_is_no_button(boveda: BovedaImap) -> None:
    cliente = _cliente(boveda, None, [])
    assert cliente.get("/v1/mail/imap").json()["outlook"] is False
    assert cliente.post("/v1/mail/imap/outlook").status_code == 409


def test_the_code_never_reaches_the_access_log() -> None:
    from daimon_host.mail.routes import _QuitarSecretosDelAcceso

    registro = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        "",
        0,
        '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1", "GET", "/v1/mail/outlook/callback?code=SECRETO&state=OTRO", "1.1", 200),
        None,
    )
    _QuitarSecretosDelAcceso().filter(registro)
    assert "SECRETO" not in str(registro.args) and "OTRO" not in str(registro.args)


def test_the_host_mounts_outlook_and_gives_imap_its_tokens(tmp_path: Path) -> None:
    from daimon_host import server
    from daimon_host.backends import StubBackend

    app = server.create_app(local_backend=StubBackend(), cloud_backend=None, config_path=tmp_path / "host.json")
    estado = TestClient(app).get("/v1/mail/imap").json()
    assert estado["outlook"] is True
    assert imap_cuentas._dar_token is not None
    assert server._redirect_outlook().startswith("http://127.0.0.1:")
    assert server._redirect_outlook().endswith("/v1/mail/outlook/callback")
