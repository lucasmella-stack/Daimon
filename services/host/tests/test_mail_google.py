"""El flujo con Google para Gmail: PKCE, canje del código, renovación y desconexión.

Todo corre contra un `httpx.MockTransport` y en `tmp_path`: ni ~/.config/daimon ni la red.
"""

from __future__ import annotations

import base64
import hashlib
import threading
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from daimon_host.mail.google import (
    AUTH_URL,
    REQUIRED_SCOPES,
    ConnectFailed,
    GoogleMail,
    MailUnavailable,
    NeedsReconnect,
)
from daimon_host.mail.vault import MailVault, VaultLocked

REDIRECT = "http://127.0.0.1/correo/google/callback"
ID_CLIENTE = "id-cliente.apps.googleusercontent.com"
SECRETO_CLIENTE = "cliente-secreto-xyz"
REFRESH = "refresh-secreto-123"
ACCESS = "access-secreto-456"
CODIGO = "codigo-de-google-789"
ACCESS2 = "access-nuevo-111"
REFRESH2 = "refresh-nuevo-222"
# Un cuerpo de error que repite todos los secretos: nada de eso puede llegar a una excepción.
ECO = f"{ACCESS} {REFRESH} {SECRETO_CLIENTE} {CODIGO}"


def _token_bueno() -> dict:
    return {
        "access_token": ACCESS,
        "refresh_token": REFRESH,
        "expires_in": 3600,
        "scope": " ".join(REQUIRED_SCOPES),
        "token_type": "Bearer",
    }


class FakeGoogle:
    """Hace de oauth2.googleapis.com y de gmail.googleapis.com. Guarda cada pedido."""

    def __init__(self) -> None:
        self.pedidos: list[httpx.Request] = []
        self.respuestas: dict[str, tuple[int, dict]] = {
            "/token": (200, _token_bueno()),
            "/revoke": (200, {}),
            "/gmail/v1/users/me/profile": (200, {"emailAddress": "Lucas@Example.com"}),
        }
        self.caida = False
        self.transport = httpx.MockTransport(self._atender)

    def _atender(self, request: httpx.Request) -> httpx.Response:
        self.pedidos.append(request)
        if self.caida:
            raise httpx.ConnectError("sin red", request=request)
        status, cuerpo = self.respuestas[request.url.path]
        return httpx.Response(status, json=cuerpo)

    def pedidos_a(self, ruta: str) -> list[httpx.Request]:
        return [p for p in self.pedidos if p.url.path == ruta]


class Reloj:
    """Un reloj a mano: los tests lo adelantan en vez de dormir."""

    def __init__(self) -> None:
        self.t = 1_000.0

    def __call__(self) -> float:
        return self.t


def _formulario(pedido: httpx.Request) -> dict[str, str]:
    return {clave: valores[0] for clave, valores in parse_qs(pedido.content.decode()).items()}


def _estado(url: str) -> str:
    return parse_qs(urlparse(url).query)["state"][0]


def _s256(verificador: str) -> str:
    digest = hashlib.sha256(verificador.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _nuevo(vault: MailVault, google: FakeGoogle, reloj: Reloj) -> GoogleMail:
    return GoogleMail(vault, redirect_uri=REDIRECT, transport=google.transport, now=reloj)


def _conectar(mail: GoogleMail) -> None:
    mail.finish_connect(_estado(mail.begin_connect()), CODIGO)


@pytest.fixture
def vault(tmp_path) -> MailVault:
    boveda = MailVault(tmp_path / "mail-accounts.json", tmp_path / "mail-vault.key")
    boveda.set_client(ID_CLIENTE, SECRETO_CLIENTE)
    return boveda


@pytest.fixture
def google() -> FakeGoogle:
    return FakeGoogle()


@pytest.fixture
def reloj() -> Reloj:
    return Reloj()


@pytest.fixture
def mail(vault, google, reloj) -> GoogleMail:
    return _nuevo(vault, google, reloj)


def test_los_permisos_son_los_cuatro_exactos():
    assert REQUIRED_SCOPES == (
        "https://www.googleapis.com/auth/gmail.modify",
        "https://www.googleapis.com/auth/gmail.compose",
        "https://www.googleapis.com/auth/gmail.send",
        "https://www.googleapis.com/auth/gmail.settings.basic",
    )


def test_la_url_pide_lo_justo(mail):
    url = mail.begin_connect()
    parte = urlparse(url)
    assert f"{parte.scheme}://{parte.netloc}{parte.path}" == AUTH_URL
    query = parse_qs(parte.query)
    assert len(query["scope"][0].split()) == len(REQUIRED_SCOPES)
    assert set(query["scope"][0].split()) == set(REQUIRED_SCOPES)
    assert "https://mail.google.com/" not in query["scope"][0]
    assert query["code_challenge_method"] == ["S256"]
    assert query["access_type"] == ["offline"]
    assert query["prompt"] == ["consent"]
    assert query["response_type"] == ["code"]
    assert query["client_id"] == [ID_CLIENTE]
    assert query["redirect_uri"] == [REDIRECT]


def test_connect_manda_el_verificador_y_guarda_la_cuenta(mail, google, vault):
    url = mail.begin_connect()
    desafio = parse_qs(urlparse(url).query)["code_challenge"][0]

    cuenta = mail.finish_connect(_estado(url), CODIGO)

    pedido = _formulario(google.pedidos_a("/token")[-1])
    assert _s256(pedido["code_verifier"]) == desafio
    assert pedido["code"] == CODIGO
    assert pedido["grant_type"] == "authorization_code"
    assert pedido["client_id"] == ID_CLIENTE
    assert pedido["client_secret"] == SECRETO_CLIENTE
    assert pedido["redirect_uri"] == REDIRECT
    assert cuenta.email == "lucas@example.com"
    assert [a.email for a in vault.accounts()] == ["lucas@example.com"]
    assert vault.refresh_token("lucas@example.com") == REFRESH


@pytest.mark.parametrize("caso", ["desconocido", "repetido", "vencido"])
def test_state_desconocido_repetido_o_vencido_falla(mail, google, reloj, caso):
    estado = _estado(mail.begin_connect())
    if caso == "desconocido":
        estado = "estado-inventado"
    elif caso == "repetido":
        mail.finish_connect(estado, CODIGO)
    else:
        reloj.t += 600
    pedidos_antes = len(google.pedidos)

    with pytest.raises(ConnectFailed):
        mail.finish_connect(estado, CODIGO)
    assert len(google.pedidos) == pedidos_antes


def test_sin_un_permiso_no_guarda_y_revoca(mail, google, vault):
    sin_envio = [p for p in REQUIRED_SCOPES if not p.endswith("gmail.send")]
    google.respuestas["/token"] = (200, {**_token_bueno(), "scope": " ".join(sin_envio)})
    url = mail.begin_connect()

    with pytest.raises(ConnectFailed, match="gmail.send"):
        mail.finish_connect(_estado(url), CODIGO)

    assert vault.accounts() == []
    revocaciones = google.pedidos_a("/revoke")
    assert revocaciones
    assert _formulario(revocaciones[-1])["token"] == REFRESH


def test_sin_refresh_token_falla_y_no_guarda(mail, google, vault):
    sin_refresh = {k: v for k, v in _token_bueno().items() if k != "refresh_token"}
    google.respuestas["/token"] = (200, sin_refresh)
    url = mail.begin_connect()

    with pytest.raises(ConnectFailed, match="renovar"):
        mail.finish_connect(_estado(url), CODIGO)

    assert vault.accounts() == []
    # Sin refresh token se revoca el access token, así no queda un permiso huérfano.
    assert _formulario(google.pedidos_a("/revoke")[-1])["token"] == ACCESS


def test_access_token_renueva_y_cachea(vault, google, reloj):
    _conectar(_nuevo(vault, google, reloj))
    fresco = _nuevo(vault, google, reloj)
    pedidos_antes = len(google.pedidos_a("/token"))

    assert fresco.access_token("LUCAS@example.com") == ACCESS
    assert fresco.access_token("lucas@example.com") == ACCESS
    assert len(google.pedidos_a("/token")) == pedidos_antes + 1
    renovacion = _formulario(google.pedidos_a("/token")[-1])
    assert renovacion["grant_type"] == "refresh_token"
    assert renovacion["refresh_token"] == REFRESH

    # Vence a los 3600 s, menos 60 s de margen: a los 4539 todavía sirve el cacheado.
    reloj.t = 4539
    fresco.access_token("lucas@example.com")
    assert len(google.pedidos_a("/token")) == pedidos_antes + 1

    reloj.t = 4540
    fresco.access_token("lucas@example.com")
    assert len(google.pedidos_a("/token")) == pedidos_antes + 2


def test_invalid_grant_pide_reconectar(vault, google, reloj):
    _conectar(_nuevo(vault, google, reloj))
    google.respuestas["/token"] = (400, {"error": "invalid_grant"})

    with pytest.raises(NeedsReconnect):
        _nuevo(vault, google, reloj).access_token("lucas@example.com")

    assert vault.accounts()[0].status == "reconnect"


def test_olvidar_el_token_obliga_a_renovar(vault, google, reloj):
    _conectar(_nuevo(vault, google, reloj))
    fresco = _nuevo(vault, google, reloj)
    fresco.access_token("lucas@example.com")
    pedidos_antes = len(google.pedidos_a("/token"))

    fresco.forget_token("LUCAS@example.com")
    fresco.forget_token("nadie@example.com")  # sin token cacheado no hace nada
    assert fresco.access_token("lucas@example.com") == ACCESS

    assert len(google.pedidos_a("/token")) == pedidos_antes + 1
    assert _formulario(google.pedidos_a("/token")[-1])["grant_type"] == "refresh_token"


def test_un_corte_de_red_no_pide_reconectar(vault, google, reloj):
    _conectar(_nuevo(vault, google, reloj))
    google.caida = True

    with pytest.raises(MailUnavailable):
        _nuevo(vault, google, reloj).access_token("lucas@example.com")

    assert vault.accounts()[0].status == "ok"


def test_boveda_sin_clave_pide_reconectar(tmp_path, vault, google, reloj):
    _conectar(_nuevo(vault, google, reloj))
    (tmp_path / "mail-vault.key").unlink()
    pedidos_antes = len(google.pedidos)

    with pytest.raises(NeedsReconnect):
        _nuevo(vault, google, reloj).access_token("lucas@example.com")

    assert len(google.pedidos) == pedidos_antes


def test_cuenta_inexistente_pide_reconectar(mail):
    with pytest.raises(NeedsReconnect):
        mail.access_token("nadie@example.com")


def test_desconectar_borra_aunque_google_falle(mail, google, vault):
    _conectar(mail)
    google.respuestas["/revoke"] = (500, {"error": "server_error"})

    assert mail.disconnect("Lucas@Example.com") is False
    assert vault.accounts() == []


def test_desconectar_revoca_y_olvida_el_token_cacheado(mail, google, vault, reloj):
    _conectar(mail)

    assert mail.disconnect("lucas@example.com") is True

    assert _formulario(google.pedidos_a("/revoke")[-1])["token"] == REFRESH
    assert vault.accounts() == []
    with pytest.raises(NeedsReconnect):
        mail.access_token("lucas@example.com")


def test_con_la_boveda_cerrada_no_se_puede_empezar_a_conectar(tmp_path, mail, vault):
    _conectar(mail)
    (tmp_path / "mail-vault.key").unlink()

    with pytest.raises(ConnectFailed, match="cerrada"):
        mail.begin_connect()


def test_con_la_boveda_cerrada_no_se_puede_terminar_la_conexion(tmp_path, mail, google):
    estado = _estado(mail.begin_connect())
    (tmp_path / "mail-vault.key").unlink()
    pedidos_antes = len(google.pedidos)

    with pytest.raises(ConnectFailed, match="cerrada"):
        mail.finish_connect(estado, CODIGO)

    assert len(google.pedidos) == pedidos_antes


def test_sin_cliente_configurado_no_se_puede_conectar(tmp_path, google, reloj):
    vacia = MailVault(tmp_path / "mail-accounts.json", tmp_path / "mail-vault.key")
    sin_cliente = _nuevo(vacia, google, reloj)

    with pytest.raises(ConnectFailed, match="cliente"):
        sin_cliente.begin_connect()


def _caso_codigo_rechazado(mail, google, vault, reloj, tmp_path):
    google.respuestas["/token"] = (400, {"error": "invalid_grant", "error_description": ECO})
    return lambda: mail.finish_connect(_estado(mail.begin_connect()), CODIGO)


def _caso_sin_refresh_con_eco(mail, google, vault, reloj, tmp_path):
    google.respuestas["/token"] = (200, {"access_token": ACCESS, "scope": ECO, "error": ECO})
    return lambda: mail.finish_connect(_estado(mail.begin_connect()), CODIGO)


def _caso_perfil_caido(mail, google, vault, reloj, tmp_path):
    google.respuestas["/gmail/v1/users/me/profile"] = (500, {"error": {"message": ECO}})
    return lambda: mail.finish_connect(_estado(mail.begin_connect()), CODIGO)


def _caso_boveda_cerrada_al_terminar(mail, google, vault, reloj, tmp_path):
    estado = _estado(mail.begin_connect())
    (tmp_path / "mail-vault.key").unlink()
    return lambda: mail.finish_connect(estado, CODIGO)


def _caso_invalid_grant_al_renovar(mail, google, vault, reloj, tmp_path):
    _conectar(mail)
    google.respuestas["/token"] = (400, {"error": "invalid_grant", "error_description": ECO})
    return lambda: _nuevo(vault, google, reloj).access_token("lucas@example.com")


def _caso_renovacion_500_con_eco(mail, google, vault, reloj, tmp_path):
    _conectar(mail)
    google.respuestas["/token"] = (500, {"error": "server_error", "error_description": ECO})
    return lambda: _nuevo(vault, google, reloj).access_token("lucas@example.com")


def _caso_corte_al_renovar(mail, google, vault, reloj, tmp_path):
    _conectar(mail)
    google.caida = True
    return lambda: _nuevo(vault, google, reloj).access_token("lucas@example.com")


@pytest.mark.parametrize(
    "preparar",
    [
        _caso_codigo_rechazado,
        _caso_sin_refresh_con_eco,
        _caso_perfil_caido,
        _caso_boveda_cerrada_al_terminar,
        _caso_invalid_grant_al_renovar,
        _caso_renovacion_500_con_eco,
        _caso_corte_al_renovar,
    ],
    ids=lambda f: f.__name__.removeprefix("_caso_"),
)
def test_ningun_error_lleva_secretos(preparar, mail, google, vault, reloj, tmp_path, caplog):
    accion = preparar(mail, google, vault, reloj, tmp_path)

    with pytest.raises((ConnectFailed, NeedsReconnect, MailUnavailable)) as info:
        accion()

    texto = str(info.value)
    for secreto in (ACCESS, REFRESH, SECRETO_CLIENTE, CODIGO):
        assert secreto not in texto
        assert secreto not in caplog.text


def test_si_guardar_la_cuenta_falla_revoca_y_avisa_en_castellano(mail, google, vault, monkeypatch):
    url = mail.begin_connect()

    def disco_lleno(*_args, **_kwargs):
        raise OSError(f"disco lleno: {REFRESH}")

    monkeypatch.setattr(vault, "put_account", disco_lleno)

    with pytest.raises(ConnectFailed, match="guardar") as info:
        mail.finish_connect(_estado(url), CODIGO)

    assert _formulario(google.pedidos_a("/revoke")[-1])["token"] == REFRESH
    assert REFRESH not in str(info.value)
    assert info.value.__cause__ is None


def test_los_errores_no_llevan_codigos_ingleses_pero_los_guardan_en_atributos(mail, google):
    google.respuestas["/token"] = (400, {"error": "invalid_grant"})
    url = mail.begin_connect()

    with pytest.raises(ConnectFailed) as info:
        mail.finish_connect(_estado(url), CODIGO)

    texto = str(info.value)
    assert "invalid_grant" not in texto
    assert "HTTP" not in texto
    assert info.value.codigo == "invalid_grant"
    assert info.value.estado == 400


def test_faltan_varios_permisos_se_dice_en_plural(mail, google):
    con_dos = [p for p in REQUIRED_SCOPES if p.endswith(("gmail.modify", "gmail.settings.basic"))]
    google.respuestas["/token"] = (200, {**_token_bueno(), "scope": " ".join(con_dos)})
    url = mail.begin_connect()

    with pytest.raises(ConnectFailed, match="Faltan los permisos gmail.compose, gmail.send"):
        mail.finish_connect(_estado(url), CODIGO)


@pytest.mark.parametrize("codigo", ["invalid_client", "unauthorized_client"])
def test_cliente_rechazado_al_renovar_no_pide_reconectar(vault, google, reloj, codigo):
    _conectar(_nuevo(vault, google, reloj))
    google.respuestas["/token"] = (401, {"error": codigo})

    with pytest.raises(MailUnavailable, match="id y el secreto") as info:
        _nuevo(vault, google, reloj).access_token("lucas@example.com")

    assert info.value.codigo == codigo
    assert codigo not in str(info.value)
    assert vault.accounts()[0].status == "ok"


def test_desconectar_con_el_archivo_de_cuentas_danado_lanza_vaultlocked(tmp_path, mail, vault):
    _conectar(mail)
    (tmp_path / "mail-accounts.json").write_text("{no es json", encoding="utf-8")

    with pytest.raises(VaultLocked):
        mail.disconnect("lucas@example.com")


def test_despues_de_conectar_access_token_no_hace_otro_pedido(mail, google):
    _conectar(mail)
    antes = len(google.pedidos_a("/token"))

    assert mail.access_token("lucas@example.com") == ACCESS
    assert len(google.pedidos_a("/token")) == antes


def test_conectar_de_nuevo_sana_la_cuenta_y_usa_el_token_nuevo(mail, google, vault, reloj):
    _conectar(mail)
    vault.set_status("lucas@example.com", "reconnect")
    google.respuestas["/token"] = (
        200,
        {**_token_bueno(), "access_token": ACCESS2, "refresh_token": REFRESH2},
    )
    url = mail.begin_connect()

    mail.finish_connect(_estado(url), CODIGO)

    assert [(a.email, a.status) for a in vault.accounts()] == [("lucas@example.com", "ok")]
    assert vault.refresh_token("lucas@example.com") == REFRESH2
    # No se revoca el refresh anterior: revocarlo podría cortar la concesión entera.
    assert google.pedidos_a("/revoke") == []
    # La misma instancia usa el token nuevo de la caché, sin pedido extra.
    antes = len(google.pedidos_a("/token"))
    assert mail.access_token("lucas@example.com") == ACCESS2
    assert len(google.pedidos_a("/token")) == antes
    # Una instancia sin caché renueva con el refresh nuevo.
    assert _nuevo(vault, google, reloj).access_token("lucas@example.com") == ACCESS2
    assert _formulario(google.pedidos_a("/token")[-1])["refresh_token"] == REFRESH2


def test_renovar_una_cuenta_no_frena_la_lectura_de_otra(vault, reloj):
    # La renovación de "lucas" tarda (Google no responde); la lectura cacheada de "ana" no tiene que esperarla.
    vault.put_account("lucas@example.com", "refresh-lucas")
    vault.put_account("ana@example.com", "refresh-ana")
    entro = threading.Event()
    soltar = threading.Event()

    def atender(request: httpx.Request) -> httpx.Response:
        refresco = _formulario(request).get("refresh_token")
        if refresco == "refresh-lucas":
            entro.set()
            soltar.wait(5)
        return httpx.Response(200, json={"access_token": f"acc-{refresco}", "expires_in": 3600})

    mail = GoogleMail(vault, redirect_uri=REDIRECT, transport=httpx.MockTransport(atender), now=reloj)
    assert mail.access_token("ana@example.com") == "acc-refresh-ana"
    lenta: list[str] = []
    rapida: list[str] = []
    hilo_lento = threading.Thread(target=lambda: lenta.append(mail.access_token("lucas@example.com")))
    hilo_rapido = threading.Thread(target=lambda: rapida.append(mail.access_token("ana@example.com")))
    try:
        hilo_lento.start()
        assert entro.wait(5)
        hilo_rapido.start()
        hilo_rapido.join(2)

        assert rapida == ["acc-refresh-ana"]
    finally:
        soltar.set()
        hilo_lento.join(5)
    assert lenta == ["acc-refresh-lucas"]


def test_forget_all_olvida_tokens_y_conexiones_a_medio_hacer(mail, google, reloj):
    _conectar(mail)
    pendiente = _estado(mail.begin_connect())
    antes = len(google.pedidos_a("/token"))
    assert mail.access_token("lucas@example.com") == ACCESS
    assert len(google.pedidos_a("/token")) == antes  # cacheado: ningún pedido nuevo

    mail.forget_all()

    assert mail.access_token("lucas@example.com") == ACCESS
    assert len(google.pedidos_a("/token")) == antes + 1  # renovó de nuevo
    with pytest.raises(ConnectFailed):
        mail.finish_connect(pendiente, CODIGO)


# --- cliente rechazado al canjear el código (C) ------------------------------


@pytest.mark.parametrize("codigo", ["invalid_client", "unauthorized_client"])
def test_cliente_rechazado_al_canjear_el_codigo_pide_revisar_el_cliente(mail, google, vault, codigo):
    google.respuestas["/token"] = (401, {"error": codigo})
    url = mail.begin_connect()

    with pytest.raises(ConnectFailed, match="id y el secreto") as info:
        mail.finish_connect(_estado(url), CODIGO)

    assert info.value.codigo == codigo
    assert codigo not in str(info.value)
    assert vault.accounts() == []
    # Sin tokens no hay nada que revocar.
    assert google.pedidos_a("/revoke") == []


# --- política de revocación al terminar la conexión (D) ----------------------

OTRA = "otra@example.com"
REFRESH_OTRA = "refresh-otra-333"


def _sin_envio() -> str:
    return " ".join(p for p in REQUIRED_SCOPES if not p.endswith("gmail.send"))


def test_reconectar_con_un_permiso_faltante_no_revoca_y_la_cuenta_sigue_guardada(mail, google, vault):
    _conectar(mail)
    google.respuestas["/token"] = (
        200,
        {**_token_bueno(), "access_token": ACCESS2, "refresh_token": REFRESH2, "scope": _sin_envio()},
    )
    url = mail.begin_connect()

    with pytest.raises(ConnectFailed, match="gmail.send"):
        mail.finish_connect(_estado(url), CODIGO)

    assert google.pedidos_a("/revoke") == []
    assert [a.email for a in vault.accounts()] == ["lucas@example.com"]
    assert vault.refresh_token("lucas@example.com") == REFRESH


def test_cuenta_nueva_con_un_permiso_faltante_revoca_aunque_haya_otras_guardadas(mail, google, vault):
    vault.put_account(OTRA, REFRESH_OTRA)
    google.respuestas["/token"] = (200, {**_token_bueno(), "scope": _sin_envio()})
    url = mail.begin_connect()

    with pytest.raises(ConnectFailed, match="gmail.send"):
        mail.finish_connect(_estado(url), CODIGO)

    assert _formulario(google.pedidos_a("/revoke")[-1])["token"] == REFRESH
    assert [a.email for a in vault.accounts()] == [OTRA]
    assert vault.refresh_token(OTRA) == REFRESH_OTRA


def test_si_falla_el_perfil_con_otras_cuentas_guardadas_no_revoca(mail, google, vault):
    vault.put_account(OTRA, REFRESH_OTRA)
    google.respuestas["/gmail/v1/users/me/profile"] = (500, {"error": {"message": ECO}})
    url = mail.begin_connect()

    with pytest.raises(ConnectFailed):
        mail.finish_connect(_estado(url), CODIGO)

    # Sin correo no se sabe si la concesión es de una cuenta que ya funciona: no se corta.
    assert google.pedidos_a("/revoke") == []
    assert [a.email for a in vault.accounts()] == [OTRA]
    assert vault.refresh_token(OTRA) == REFRESH_OTRA


def test_si_falla_el_perfil_y_no_hay_cuentas_revoca(mail, google, vault):
    google.respuestas["/gmail/v1/users/me/profile"] = (500, {"error": {"message": ECO}})
    url = mail.begin_connect()

    with pytest.raises(ConnectFailed):
        mail.finish_connect(_estado(url), CODIGO)

    assert _formulario(google.pedidos_a("/revoke")[-1])["token"] == REFRESH
    assert vault.accounts() == []
