"""Las rutas del correo: estado, cliente, conexión, callback, desconexión y reinicio.

Las rutas van contra una bóveda en tmp_path y un GoogleMail con `httpx.MockTransport`.
El montaje entero (`create_app`) se arma con todo aislado. Ni ~/.config/daimon ni la red.
"""

from __future__ import annotations

import logging
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
import uvicorn
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.backends import StubBackend
from daimon_host.mail.google import AUTH_URL, REQUIRED_SCOPES, GoogleMail, NeedsReconnect
from daimon_host.mail.routes import build_mail_router
from daimon_host.mail.vault import MailVault
from daimon_host.server import _redirect_correo, create_app

ID_CLIENTE = "id-cliente.apps.googleusercontent.com"
SECRETO = "sec-xyz-cliente"
REFRESH = "refresh-secreto-123"
ACCESS = "access-secreto-456"
CODIGO = "codigo-de-google-789"
REDIRECT = "http://127.0.0.1:8180/v1/mail/oauth/callback"
CLAVE_DE_PRUEBA = "clave-de-prueba-no-real"


class Google:
    """Hace de Google: canjea el código, da el perfil y revoca. Guarda cada pedido."""

    def __init__(self) -> None:
        self.pedidos: list[httpx.Request] = []
        self.revocacion = 200
        self.rechaza_el_codigo = False
        self.transport = httpx.MockTransport(self._atender)

    def _atender(self, request: httpx.Request) -> httpx.Response:
        self.pedidos.append(request)
        ruta = request.url.path
        if ruta == "/token" and self.rechaza_el_codigo:
            return httpx.Response(400, json={"error": "invalid_grant", "error_description": ACCESS})
        if ruta == "/token":
            return httpx.Response(
                200,
                json={
                    "access_token": ACCESS,
                    "refresh_token": REFRESH,
                    "expires_in": 3600,
                    "scope": " ".join(REQUIRED_SCOPES),
                },
            )
        if ruta == "/revoke":
            return httpx.Response(self.revocacion, json={})
        if ruta == "/gmail/v1/users/me/profile":
            return httpx.Response(200, json={"emailAddress": "Lucas@Example.com"})
        raise AssertionError(f"pedido inesperado a {ruta}")


class Rig:
    """Las rutas del correo sobre una app mínima, con la bóveda y Google de mentira."""

    def __init__(self, tmp_path, *, con_cliente: bool = True) -> None:
        self.carpeta = tmp_path
        self.vault = MailVault(tmp_path / "mail-accounts.json", tmp_path / "mail-vault.key")
        if con_cliente:
            self.vault.set_client(ID_CLIENTE, SECRETO)
        self.google = Google()
        self.mail = GoogleMail(self.vault, redirect_uri=REDIRECT, transport=self.google.transport)
        self.abiertas: list[str] = []
        self.abre: bool = True
        self.falla_al_abrir: Exception | None = None
        app = FastAPI()
        app.include_router(build_mail_router(self.vault, self.mail, open_browser=self._abrir))
        self.client = TestClient(app)

    def _abrir(self, url: str) -> bool:
        self.abiertas.append(url)
        if self.falla_al_abrir is not None:
            raise self.falla_al_abrir
        return self.abre


def _empezar(rig: Rig) -> httpx.Response:
    return rig.client.post("/v1/mail/connect")


def _volver_de_google(rig: Rig, auth_url: str, codigo: str = CODIGO) -> httpx.Response:
    state = parse_qs(urlparse(auth_url).query)["state"][0]
    return rig.client.get("/v1/mail/oauth/callback", params={"state": state, "code": codigo})


def _conectar(rig: Rig) -> httpx.Response:
    return _volver_de_google(rig, _empezar(rig).json()["auth_url"])


def _romper_la_clave(carpeta) -> None:
    (carpeta / "mail-vault.key").unlink()


# --- estado -----------------------------------------------------------------


def test_status_sin_cliente_ni_cuentas(tmp_path):
    rig = Rig(tmp_path, con_cliente=False)

    assert rig.client.get("/v1/mail/status").json() == {"client_id": None, "locked": False, "accounts": []}


def test_status_lista_el_cliente_y_las_cuentas_sin_tokens(tmp_path):
    rig = Rig(tmp_path)
    assert _conectar(rig).status_code == 200

    cuerpo = rig.client.get("/v1/mail/status").json()

    assert cuerpo["client_id"] == ID_CLIENTE
    assert cuerpo["locked"] is False
    assert [set(cuenta) for cuenta in cuerpo["accounts"]] == [{"email", "status", "connected_at", "kind"}]
    assert cuerpo["accounts"][0]["kind"] == "gmail"
    assert cuerpo["accounts"][0]["email"] == "lucas@example.com"
    assert cuerpo["accounts"][0]["status"] == "ok"


def test_con_la_clave_perdida_el_estado_avisa_y_pide_reconectar(tmp_path):
    rig = Rig(tmp_path)
    _conectar(rig)
    _romper_la_clave(tmp_path)

    cuerpo = rig.client.get("/v1/mail/status").json()

    assert cuerpo["locked"] is True
    assert cuerpo["client_id"] == ID_CLIENTE
    assert [cuenta["status"] for cuenta in cuerpo["accounts"]] == ["reconnect"]


def test_un_json_danado_no_da_500_y_avisa(tmp_path):
    rig = Rig(tmp_path)
    (tmp_path / "mail-accounts.json").write_text("{no es json", encoding="utf-8")

    res = rig.client.get("/v1/mail/status")

    assert res.status_code == 200
    assert res.json() == {"client_id": None, "locked": True, "accounts": []}


def test_ninguna_respuesta_lleva_secretos(tmp_path, caplog):
    rig = Rig(tmp_path, con_cliente=False)
    respuestas = [rig.client.put("/v1/mail/client", json={"client_id": ID_CLIENTE, "client_secret": SECRETO})]
    respuestas.append(_empezar(rig))
    respuestas.append(_conectar(rig))
    respuestas.append(rig.client.get("/v1/mail/status"))
    respuestas.append(rig.client.delete("/v1/mail/accounts/lucas@example.com"))
    respuestas.append(rig.client.post("/v1/mail/reset"))

    for res in respuestas:
        for secreto in (SECRETO, REFRESH, ACCESS, CODIGO):
            assert secreto not in res.text
    for secreto in (SECRETO, REFRESH, ACCESS, CODIGO):
        assert secreto not in caplog.text


# --- cliente ----------------------------------------------------------------


def test_guardar_el_cliente_devuelve_su_id_y_queda_en_la_boveda(tmp_path):
    rig = Rig(tmp_path, con_cliente=False)

    res = rig.client.put("/v1/mail/client", json={"client_id": ID_CLIENTE, "client_secret": SECRETO})

    assert res.status_code == 200
    assert res.json() == {"client_id": ID_CLIENTE}
    assert rig.vault.client() == (ID_CLIENTE, SECRETO)


@pytest.mark.parametrize(
    "cuerpo",
    [
        {"client_id": "", "client_secret": SECRETO},
        {"client_id": ID_CLIENTE, "client_secret": "   "},
        {"client_id": ID_CLIENTE},
    ],
)
def test_cliente_vacio_o_incompleto_es_422(tmp_path, cuerpo):
    rig = Rig(tmp_path, con_cliente=False)

    assert rig.client.put("/v1/mail/client", json=cuerpo).status_code == 422
    assert rig.vault.client() is None


@pytest.mark.parametrize(
    "cuerpo",
    [
        {"client_secret": SECRETO},
        {"client_id": "", "client_secret": SECRETO},
        {"client_id": ID_CLIENTE, "client_secret": "   "},
        ["sueltos", SECRETO],
    ],
)
def test_un_cliente_mal_armado_no_repite_el_secreto_en_el_error(tmp_path, cuerpo):
    rig = Rig(tmp_path, con_cliente=False)

    res = rig.client.put("/v1/mail/client", json=cuerpo)

    assert res.status_code == 422
    assert SECRETO not in res.text


@pytest.mark.parametrize(
    "client_id",
    [
        "123456789012",
        "123456789012.apps.googleusercontent.com.de-mas",
        ".apps.googleusercontent.com",
        "   .apps.googleusercontent.com  ",
    ],
)
def test_un_id_incompleto_es_422_y_no_repite_el_secreto(tmp_path, client_id):
    rig = Rig(tmp_path, con_cliente=False)

    res = rig.client.put("/v1/mail/client", json={"client_id": client_id, "client_secret": SECRETO})

    assert res.status_code == 422
    assert "apps.googleusercontent.com" in res.json()["detail"]
    assert SECRETO not in res.text
    assert rig.vault.client() is None


def test_el_id_con_espacios_alrededor_se_guarda_sin_ellos(tmp_path):
    rig = Rig(tmp_path, con_cliente=False)

    res = rig.client.put("/v1/mail/client", json={"client_id": f"  {ID_CLIENTE}  ", "client_secret": SECRETO})

    assert res.status_code == 200
    assert res.json() == {"client_id": ID_CLIENTE}
    assert rig.vault.client() == (ID_CLIENTE, SECRETO)


def test_guardar_el_cliente_con_la_boveda_cerrada_da_409(tmp_path):
    rig = Rig(tmp_path, con_cliente=False)
    rig.vault.put_account("otra@example.com", "token-viejo")
    _romper_la_clave(tmp_path)

    res = rig.client.put("/v1/mail/client", json={"client_id": ID_CLIENTE, "client_secret": SECRETO})

    assert res.status_code == 409
    assert "cerrada" in res.json()["detail"]


# --- conectar ---------------------------------------------------------------


def test_conectar_abre_el_navegador_una_sola_vez_con_la_url_que_devuelve(tmp_path):
    rig = Rig(tmp_path)

    cuerpo = _empezar(rig).json()

    assert cuerpo["opened"] is True
    assert cuerpo["auth_url"].startswith(AUTH_URL)
    assert rig.abiertas == [cuerpo["auth_url"]]


def test_si_el_navegador_no_abre_avisa_y_igual_da_la_url(tmp_path):
    rig = Rig(tmp_path)
    rig.abre = False

    res = _empezar(rig)

    assert res.status_code == 200
    assert res.json()["opened"] is False
    assert res.json()["auth_url"].startswith(AUTH_URL)


def test_si_abrir_el_navegador_explota_igual_se_devuelve_la_url(tmp_path):
    rig = Rig(tmp_path)
    rig.falla_al_abrir = OSError("sin navegador en esta compu")

    res = _empezar(rig)

    assert res.status_code == 200
    assert res.json()["opened"] is False
    assert res.json()["auth_url"].startswith(AUTH_URL)


def test_sin_cliente_conectar_da_409_y_no_abre_nada(tmp_path):
    rig = Rig(tmp_path, con_cliente=False)

    res = _empezar(rig)

    assert res.status_code == 409
    assert "cliente" in res.json()["detail"]
    assert rig.abiertas == []


def test_con_la_boveda_cerrada_conectar_da_409(tmp_path):
    rig = Rig(tmp_path)
    rig.vault.put_account("otra@example.com", "token-viejo")
    _romper_la_clave(tmp_path)

    res = _empezar(rig)

    assert res.status_code == 409
    assert "cerrada" in res.json()["detail"]
    assert rig.abiertas == []


# --- callback ---------------------------------------------------------------


def test_callback_cancelado_no_refleja_lo_que_llega_en_la_url(tmp_path):
    rig = Rig(tmp_path)

    res = rig.client.get("/v1/mail/oauth/callback", params={"error": "<script>alert(1)</script>"})

    assert res.status_code == 400
    assert res.headers["content-type"].startswith("text/html")
    assert "<script>alert" not in res.text
    assert rig.vault.accounts() == []


def test_callback_exitoso_dice_que_se_puede_volver_y_guarda_la_cuenta(tmp_path):
    rig = Rig(tmp_path)

    res = _conectar(rig)

    assert res.status_code == 200
    assert res.headers["content-type"].startswith("text/html")
    assert "Listo, ya podés volver a Daimon." in res.text
    cuentas = rig.client.get("/v1/mail/status").json()["accounts"]
    assert [cuenta["email"] for cuenta in cuentas] == ["lucas@example.com"]


def test_callback_con_estado_repetido_o_inventado_da_400(tmp_path):
    rig = Rig(tmp_path)
    auth_url = _empezar(rig).json()["auth_url"]
    assert _volver_de_google(rig, auth_url).status_code == 200

    assert _volver_de_google(rig, auth_url).status_code == 400
    inventado = rig.client.get("/v1/mail/oauth/callback", params={"state": "inventado", "code": CODIGO})
    assert inventado.status_code == 400


def test_callback_sin_codigo_da_400(tmp_path):
    rig = Rig(tmp_path)
    auth_url = _empezar(rig).json()["auth_url"]
    state = parse_qs(urlparse(auth_url).query)["state"][0]

    res = rig.client.get("/v1/mail/oauth/callback", params={"state": state})

    assert res.status_code == 400


def test_callback_con_google_rechazando_el_codigo_no_muestra_el_cuerpo(tmp_path):
    rig = Rig(tmp_path)
    auth_url = _empezar(rig).json()["auth_url"]
    rig.google.rechaza_el_codigo = True

    res = _volver_de_google(rig, auth_url)

    assert res.status_code == 400
    assert ACCESS not in res.text


# --- desconectar ------------------------------------------------------------


def test_desconectar_revoca_y_devuelve_revoked_true(tmp_path):
    rig = Rig(tmp_path)
    _conectar(rig)

    res = rig.client.delete("/v1/mail/accounts/Lucas@Example.com")

    assert res.status_code == 200
    assert res.json() == {"revoked": True}
    assert rig.client.get("/v1/mail/status").json()["accounts"] == []


def test_desconectar_con_google_caido_igual_quita_la_cuenta(tmp_path):
    rig = Rig(tmp_path)
    _conectar(rig)
    rig.google.revocacion = 500

    res = rig.client.delete("/v1/mail/accounts/lucas@example.com")

    assert res.status_code == 200
    assert res.json() == {"revoked": False}
    assert rig.vault.accounts() == []


def test_desconectar_una_cuenta_desconocida_es_404(tmp_path):
    rig = Rig(tmp_path)

    assert rig.client.delete("/v1/mail/accounts/nadie@example.com").status_code == 404


def test_desconectar_con_la_clave_perdida_quita_la_cuenta_sin_revocar(tmp_path):
    rig = Rig(tmp_path)
    _conectar(rig)
    _romper_la_clave(tmp_path)

    res = rig.client.delete("/v1/mail/accounts/lucas@example.com")

    assert res.status_code == 200
    assert res.json() == {"revoked": False}
    assert rig.vault.accounts() == []


def test_desconectar_con_la_boveda_danada_da_409(tmp_path):
    rig = Rig(tmp_path)
    _conectar(rig)
    (tmp_path / "mail-accounts.json").write_text("{no es json", encoding="utf-8")

    res = rig.client.delete("/v1/mail/accounts/lucas@example.com")

    assert res.status_code == 409
    assert "empezar de cero" in res.json()["detail"]


def test_si_no_se_puede_quitar_la_cuenta_da_500_en_castellano(tmp_path, monkeypatch):
    rig = Rig(tmp_path)
    _conectar(rig)

    def disco_lleno(_email):
        raise OSError(f"disco lleno con {REFRESH}")

    monkeypatch.setattr(rig.vault, "delete_account", disco_lleno)

    res = rig.client.delete("/v1/mail/accounts/lucas@example.com")

    assert res.status_code == 500
    assert "No se pudo quitar la cuenta" in res.json()["detail"]
    assert REFRESH not in res.text


# --- reiniciar --------------------------------------------------------------


def test_reset_saca_de_una_boveda_danada_y_deja_volver_a_empezar(tmp_path):
    rig = Rig(tmp_path)
    (tmp_path / "mail-accounts.json").write_text("{no es json", encoding="utf-8")

    assert rig.client.post("/v1/mail/reset").json() == {"ok": True}

    assert rig.client.get("/v1/mail/status").json() == {"client_id": None, "locked": False, "accounts": []}
    assert (
        rig.client.put("/v1/mail/client", json={"client_id": ID_CLIENTE, "client_secret": SECRETO}).status_code == 200
    )


def test_reset_con_la_clave_perdida_deja_todo_en_cero(tmp_path):
    rig = Rig(tmp_path)
    _conectar(rig)
    _romper_la_clave(tmp_path)

    assert rig.client.post("/v1/mail/reset").json() == {"ok": True}

    assert rig.client.get("/v1/mail/status").json() == {"client_id": None, "locked": False, "accounts": []}


def test_reset_olvida_los_tokens_cacheados(tmp_path):
    rig = Rig(tmp_path)
    _conectar(rig)
    assert rig.mail.access_token("lucas@example.com") == ACCESS

    assert rig.client.post("/v1/mail/reset").json() == {"ok": True}

    with pytest.raises(NeedsReconnect):
        rig.mail.access_token("lucas@example.com")


def test_reset_con_el_disco_roto_da_500_en_castellano(tmp_path, monkeypatch):
    rig = Rig(tmp_path)

    def borrado_fallido():
        raise OSError("permiso denegado")

    monkeypatch.setattr(rig.vault, "reset", borrado_fallido)

    res = rig.client.post("/v1/mail/reset")

    assert res.status_code == 500
    assert "permiso denegado" not in res.text


# --- el host entero ---------------------------------------------------------


def test_el_host_monta_el_correo_y_el_callback_entra_con_la_clave_activa(tmp_path, monkeypatch):
    """La vuelta de Google llega desde el navegador de la misma máquina: sin clave, pero no 401."""
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    monkeypatch.setenv("DAIMON_BOTS_DB", str(tmp_path / "bots.db"))
    monkeypatch.setenv("DAIMON_AGENT_KERNEL_DB", str(tmp_path / "agent-kernel.db"))
    monkeypatch.setenv("DAIMON_MISMEM_URL", "http://127.0.0.1:9")
    monkeypatch.setenv("DAIMON_BOTS_CLOCK", "0")
    monkeypatch.delenv("DAIMON_HOST_RS_URL", raising=False)
    monkeypatch.setenv("DAIMON_HOST_PORT", "9911")
    monkeypatch.setenv("DAIMON_API_KEY", CLAVE_DE_PRUEBA)
    app = create_app(local_backend=StubBackend(), cloud_backend=None, config_path=tmp_path / "host.json")
    client = TestClient(app, base_url="http://127.0.0.1:9911", client=("127.0.0.1", 40000))

    assert client.get("/v1/mail/status").status_code == 200
    assert client.put("/v1/mail/client", json={"client_id": ID_CLIENTE, "client_secret": SECRETO}).status_code == 200
    # begin_connect no abre el navegador: sólo arma la URL, que es lo que queremos mirar.
    auth_url = app.state.mail.begin_connect()
    assert parse_qs(urlparse(auth_url).query)["redirect_uri"] == ["http://127.0.0.1:9911/v1/mail/oauth/callback"]

    llego = client.get("/v1/mail/oauth/callback", params={"error": "access_denied"})
    assert llego.status_code == 400
    de_otro_sitio = client.get(
        "/v1/mail/oauth/callback",
        params={"error": "access_denied"},
        headers={"Origin": "https://evil.example"},
    )
    assert de_otro_sitio.status_code == 401


# --- ronda de correcciones 1 ------------------------------------------------

ESTADO_CALLBACK = "estado-del-callback-456"


@pytest.fixture
def logs_de_uvicorn_restaurados():
    """Deja los loggers de uvicorn como estaban: ni el filtro ni la config de este test se filtran a otros."""
    nombres = ("uvicorn", "uvicorn.access", "uvicorn.error")
    guardados = {}
    for nombre in nombres:
        lg = logging.getLogger(nombre)
        guardados[nombre] = (list(lg.handlers), list(lg.filters), lg.level, lg.propagate, lg.disabled)
    yield
    for nombre, (handlers, filtros, nivel, propagate, deshabilitado) in guardados.items():
        lg = logging.getLogger(nombre)
        lg.handlers[:] = handlers
        lg.filters[:] = filtros
        lg.setLevel(nivel)
        lg.propagate = propagate
        lg.disabled = deshabilitado


def test_el_log_de_acceso_de_uvicorn_no_muestra_code_ni_state(tmp_path, capsys, logs_de_uvicorn_restaurados):
    vault = MailVault(tmp_path / "mail-accounts.json", tmp_path / "mail-vault.key")
    app = FastAPI()
    app.include_router(build_mail_router(vault, GoogleMail(vault, redirect_uri=REDIRECT)))
    uvicorn.Config(app).configure_logging()
    acceso = logging.getLogger("uvicorn.access")

    acceso.info(
        '%s - "%s %s HTTP/%s" %d',
        "127.0.0.1:40000",
        "GET",
        f"/v1/mail/oauth/callback?state={ESTADO_CALLBACK}&code={CODIGO}&error=access_denied",
        "1.1",
        400,
    )
    acceso.info(
        '%s - "%s %s HTTP/%s" %d', "127.0.0.1:40000", "GET", f"/v1/mail/status?state={ESTADO_CALLBACK}", "1.1", 200
    )

    salida = capsys.readouterr().out
    assert CODIGO not in salida
    assert "/v1/mail/oauth/callback?error=access_denied" in salida
    # El state sólo puede aparecer en la línea de la otra ruta, que no se toca.
    assert salida.count(ESTADO_CALLBACK) == 1
    assert f"/v1/mail/status?state={ESTADO_CALLBACK}" in salida


def test_el_filtro_de_acceso_se_instala_una_sola_vez(tmp_path, logs_de_uvicorn_restaurados):
    vault = MailVault(tmp_path / "mail-accounts.json", tmp_path / "mail-vault.key")
    mail = GoogleMail(vault, redirect_uri=REDIRECT)

    build_mail_router(vault, mail)
    build_mail_router(vault, mail)

    filtros = [f for f in logging.getLogger("uvicorn.access").filters if type(f).__name__ == "_QuitarSecretosDelAcceso"]
    assert len(filtros) == 1


def test_guardar_el_cliente_con_el_disco_roto_da_500_en_castellano(tmp_path, monkeypatch):
    rig = Rig(tmp_path, con_cliente=False)

    def disco_lleno(_client_id, _client_secret):
        raise OSError(f"disco lleno con {SECRETO}")

    monkeypatch.setattr(rig.vault, "set_client", disco_lleno)

    res = rig.client.put("/v1/mail/client", json={"client_id": ID_CLIENTE, "client_secret": SECRETO})

    assert res.status_code == 500
    assert "No se pudo guardar el cliente" in res.json()["detail"]
    assert SECRETO not in res.text


@pytest.mark.parametrize(
    ("rs_url", "puerto", "esperado"),
    [
        ("http://localhost:9100/", "9911", "http://127.0.0.1:9100/v1/mail/oauth/callback"),
        (None, "9911", "http://127.0.0.1:9911/v1/mail/oauth/callback"),
        (None, None, "http://127.0.0.1:8180/v1/mail/oauth/callback"),
    ],
    ids=["rs-url-manda", "puerto-del-host", "default"],
)
def test_el_redirect_apunta_al_puerto_que_escucha_host_rs(monkeypatch, rs_url, puerto, esperado):
    monkeypatch.delenv("DAIMON_HOST_RS_URL", raising=False)
    monkeypatch.delenv("DAIMON_HOST_PORT", raising=False)
    if rs_url is not None:
        monkeypatch.setenv("DAIMON_HOST_RS_URL", rs_url)
    if puerto is not None:
        monkeypatch.setenv("DAIMON_HOST_PORT", puerto)

    assert _redirect_correo() == esperado
