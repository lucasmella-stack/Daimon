"""Google Calendar y YouTube en Conexiones: el inicio de sesión con el cliente de Gmail y sus herramientas."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

pytest.importorskip("mcp")

from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.mcp_conexiones import BovedaMcp, ConexionesMcp
from daimon_host.mcp_google import ALCANCES, HERRAMIENTAS, GoogleServicios
from daimon_host.routes.mcp_routes import build_mcp_router

VUELTA = "http://127.0.0.1:8180/v1/mcp/oauth/callback"
CALENDARIO = "https://www.googleapis.com/auth/calendar.readonly"


class _Google:
    """Google de mentira: el canje del código, la renovación y las dos APIs."""

    def __init__(self) -> None:
        self.pedidos: list[httpx.Request] = []
        self.alcance = CALENDARIO
        self.refresco = "refresco-1"
        self.vida = 3600
        self.renovar_falla = False
        self.emitidos = 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.pedidos.append(request)
        if request.url.path == "/token":
            datos = parse_qs(request.content.decode())
            if datos["grant_type"] == ["authorization_code"]:
                assert datos["code"] == ["codigo-bueno"] and datos["code_verifier"][0]
                assert datos["client_secret"] == ["secreto"] and datos["redirect_uri"] == [VUELTA]
                return self._emitir(refresco=self.refresco)
            assert datos["refresh_token"] == ["refresco-1"]
            if self.renovar_falla:
                return httpx.Response(400, json={"error": "invalid_grant"})
            return self._emitir()
        token = request.headers.get("authorization", "")
        if not token.startswith("Bearer acceso-") or int(token.rsplit("-", 1)[1]) > self.emitidos:
            return httpx.Response(401, json={"error": {"code": 401}})
        # El nombre de la cuenta, como lo da Google: así una conexión de prueba no queda sin nombre.
        if request.url.path.endswith("/calendars/primary"):
            return httpx.Response(200, json={"id": "ana@gmail.com"})
        if request.url.path.endswith("/channels") and request.url.params.get("mine") == "true":
            return httpx.Response(200, json={"items": [{"snippet": {"title": "Lucas"}}]})
        if request.url.path.endswith("/calendarList"):
            return httpx.Response(200, json={"items": [{"id": "ana@gmail.com", "summary": "Lucas", "primary": True}]})
        if request.url.path.endswith("/events"):
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "id": "ev1",
                            "summary": "Dentista",
                            "location": "Valencia",
                            "start": {"dateTime": "2026-12-14T10:00:00+01:00"},
                            "end": {"dateTime": "2026-12-14T11:00:00+01:00"},
                        }
                    ]
                },
            )
        if request.url.path.endswith("/search"):
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "id": {"videoId": "abc"},
                            "snippet": {
                                "title": "Rock &amp; Roll",
                                "channelTitle": "Canal",
                                "publishedAt": "2026-01-02T00:00:00Z",
                            },
                        }
                    ]
                },
            )
        if request.url.path.endswith("/events/ev1"):
            return httpx.Response(
                200,
                json={
                    "summary": "Dentista",
                    "start": {"dateTime": "2026-12-14T10:00:00+01:00"},
                    "end": {"dateTime": "2026-12-14T11:00:00+01:00"},
                    "attendees": [{"email": "ana@example.com"}],
                    "htmlLink": "https://calendar.google.com/ev1",
                    "description": "Llevar la orden.",
                },
            )
        if request.url.path.endswith("/videos"):
            if request.url.params["id"] != "abc":
                return httpx.Response(200, json={"items": []})
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "id": "abc",
                            "snippet": {"title": "Tema", "channelTitle": "Canal"},
                            "contentDetails": {"duration": "PT3M"},
                            "statistics": {"viewCount": "10"},
                        }
                    ]
                },
            )
        if request.url.path.endswith("/subscriptions"):
            return httpx.Response(
                200, json={"items": [{"snippet": {"title": "Un canal", "resourceId": {"channelId": "UC1"}}}]}
            )
        if request.url.path.endswith("/playlists"):
            return httpx.Response(
                200,
                json={
                    "items": [{"id": "PL1", "snippet": {"title": "Para correr"}, "contentDetails": {"itemCount": 3}}]
                },
            )
        if request.url.path.endswith("/playlistItems"):
            assert request.url.params["playlistId"] == "PL1"
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "snippet": {
                                "title": "Tema",
                                "videoOwnerChannelTitle": "Canal",
                                "resourceId": {"videoId": "abc"},
                            }
                        }
                    ]
                },
            )
        if request.url.path.endswith("/apagada"):
            return httpx.Response(403, json={"error": {"errors": [{"reason": "accessNotConfigured"}]}})
        return httpx.Response(404, json={})

    def _emitir(self, refresco: str | None = None) -> httpx.Response:
        self.emitidos += 1
        cuerpo: dict[str, Any] = {
            "access_token": f"acceso-{self.emitidos}",
            "expires_in": self.vida,
            "scope": self.alcance,
        }
        if refresco:
            cuerpo["refresh_token"] = refresco
        return httpx.Response(200, json=cuerpo)


class _Reloj:
    def __init__(self) -> None:
        self.ahora = 1_000_000.0

    def __call__(self) -> float:
        return self.ahora


def _cliente(tmp_path: Path, google: _Google, *, cliente: Any = ("id-cliente", "secreto"), reloj: Any = None):
    abiertas: list[str] = []
    servicios = GoogleServicios(lambda: cliente, transport=httpx.MockTransport(google), now=reloj or time.time)
    conexiones = ConexionesMcp(
        BovedaMcp(tmp_path / "host.json"),
        redirect_uri=VUELTA,
        abrir_navegador=lambda u: abiertas.append(u) or True,
        google=servicios,
    )
    app = FastAPI()
    app.include_router(build_mcp_router(conexiones))
    return TestClient(app), conexiones, abiertas


def _fila(client: TestClient, server_id: str) -> dict[str, Any]:
    return next(s for s in client.get("/v1/mcp/servers").json()["servers"] if s["id"] == server_id)


def _esperar(client: TestClient, server_id: str) -> dict[str, Any]:
    for _ in range(200):
        fila = _fila(client, server_id)
        if not fila["waiting"]:
            return fila
        time.sleep(0.02)
    raise AssertionError(f"no terminó: {fila}")


def _conectar(client: TestClient, server_id: str = "google-calendar", code: str = "codigo-bueno") -> dict[str, Any]:
    respuesta = client.post(f"/v1/mcp/servers/{server_id}/connect").json()
    assert respuesta["status"] == "waiting"
    estado = parse_qs(urlsplit(respuesta["auth_url"]).query)["state"][0]
    pagina = client.get("/v1/mcp/oauth/callback", params={"code": code, "state": estado})
    assert pagina.status_code == 200
    return _esperar(client, server_id)


def test_calendar_and_youtube_are_in_the_catalog_with_their_own_read_only_permission() -> None:
    assert ALCANCES == {
        "google-calendar": "https://www.googleapis.com/auth/calendar.readonly",
        "youtube": "https://www.googleapis.com/auth/youtube.readonly",
    }
    # Calendar sólo lee. En YouTube, las que cambian el canal se declaran así (`test_mcp_youtube_escribe`).
    assert all(h["annotations"] == {"readOnlyHint": True} for h in HERRAMIENTAS["google-calendar"])


def test_connecting_asks_google_only_for_its_permission_and_lists_the_tools(tmp_path: Path) -> None:
    google = _Google()
    client, _, abiertas = _cliente(tmp_path, google)
    with client:
        respuesta = client.post("/v1/mcp/servers/google-calendar/connect").json()
        pedido = parse_qs(urlsplit(respuesta["auth_url"]).query)
        assert respuesta["auth_url"].startswith("https://accounts.google.com/o/oauth2/v2/auth?")
        assert abiertas == [respuesta["auth_url"]]
        assert pedido["scope"] == [CALENDARIO] and pedido["redirect_uri"] == [VUELTA]
        assert pedido["client_id"] == ["id-cliente"] and pedido["code_challenge_method"] == ["S256"]
        assert pedido["access_type"] == ["offline"]
        client.get("/v1/mcp/oauth/callback", params={"code": "codigo-bueno", "state": pedido["state"][0]})
        fila = _esperar(client, "google-calendar")
        texto = client.get("/v1/mcp/servers").text
    assert fila["connected"] is True and fila["error"] is None and fila["permission"] == "lectura"
    assert [h["name"] for h in fila["tools"]] == ["ver_calendarios", "ver_eventos", "ver_evento"]
    assert all(h["reads"] for h in fila["tools"])
    assert "acceso-1" not in texto and "refresco-1" not in texto


def test_the_tools_call_google_with_the_saved_token(tmp_path: Path) -> None:
    google = _Google()
    client, conexiones, _ = _cliente(tmp_path, google)
    with client:
        _conectar(client)
        texto = client.portal.call(
            conexiones.llamar, "google-calendar", "ver_eventos", {"desde": "2026-12-13", "hasta": "2026-12-20"}
        )
    assert "Dentista" in texto and "Valencia" in texto and "id: ev1" in texto
    eventos = google.pedidos[-1]
    assert eventos.url.path == "/calendar/v3/calendars/primary/events"
    assert eventos.url.params["singleEvents"] == "true" and eventos.url.params["timeMin"].startswith(
        "2026-12-13T00:00:00"
    )


def test_an_expired_token_is_renewed_and_kept(tmp_path: Path) -> None:
    google = _Google()
    reloj = _Reloj()
    client, conexiones, _ = _cliente(tmp_path, google, reloj=reloj)
    with client:
        _conectar(client)
        reloj.ahora += 4000
        assert "Lucas (principal)" in client.portal.call(conexiones.llamar, "google-calendar", "ver_calendarios", {})
        # El renovado quedó guardado: otra llamada no vuelve a renovar.
        client.portal.call(conexiones.llamar, "google-calendar", "ver_calendarios", {})
    renovaciones = [p for p in google.pedidos if p.url.path == "/token" and b"refresh_token" in p.content]
    assert len(renovaciones) == 1


def test_a_refused_renewal_asks_to_reconnect(tmp_path: Path) -> None:
    from daimon_host.mcp_conexiones import ConexionInvalida

    google = _Google()
    reloj = _Reloj()
    client, conexiones, _ = _cliente(tmp_path, google, reloj=reloj)
    with client:
        _conectar(client)
        reloj.ahora += 4000
        google.renovar_falla = True
        with pytest.raises(ConexionInvalida, match="conectar de nuevo"):
            client.portal.call(conexiones.llamar, "google-calendar", "ver_calendarios", {})


def test_youtube_has_its_own_permission_and_unescapes_titles(tmp_path: Path) -> None:
    google = _Google()
    google.alcance = "https://www.googleapis.com/auth/youtube.readonly"
    client, conexiones, _ = _cliente(tmp_path, google)
    with client:
        fila = _conectar(client, "youtube")
        texto = client.portal.call(conexiones.llamar, "youtube", "buscar_videos", {"buscar": "rock"})
    assert fila["connected"] and "buscar_videos" in [h["name"] for h in fila["tools"]]
    assert "Rock & Roll — Canal (2026-01-02) https://youtu.be/abc" in texto


def test_without_the_permission_it_does_not_connect(tmp_path: Path) -> None:
    google = _Google()
    google.alcance = "openid"
    client, _, _ = _cliente(tmp_path, google)
    with client:
        fila = _conectar(client)
    assert fila["connected"] is False and "permiso" in fila["error"]


def test_denying_in_google_says_so(tmp_path: Path) -> None:
    client, _, _ = _cliente(tmp_path, _Google())
    with client:
        respuesta = client.post("/v1/mcp/servers/google-calendar/connect").json()
        estado = parse_qs(urlsplit(respuesta["auth_url"]).query)["state"][0]
        client.get("/v1/mcp/oauth/callback", params={"error": "access_denied", "state": estado})
        fila = _esperar(client, "google-calendar")
    assert fila["connected"] is False and "permiso" in fila["error"]


def test_without_the_google_client_it_says_where_to_load_it(tmp_path: Path) -> None:
    client, _, abiertas = _cliente(tmp_path, _Google(), cliente=None)
    with client:
        respuesta = client.post("/v1/mcp/servers/google-calendar/connect")
    assert respuesta.status_code == 400 and "cliente de Google" in respuesta.json()["detail"] and abiertas == []


@pytest.mark.parametrize(
    ("herramienta", "argumentos", "motivo"),
    [
        ("ver_eventos", {"desde": "mañana"}, "No entiendo la fecha"),
        ("ver_evento", {"id": "../../otra"}, "id válido"),
        ("buscar_videos", {"buscar": "x"}, "no tiene la herramienta"),
        ("borrar_todo", {}, "no tiene la herramienta"),
    ],
)
def test_bad_arguments_are_refused_before_calling_google(
    tmp_path: Path, herramienta: str, argumentos: dict, motivo: str
) -> None:
    from daimon_host.mcp_conexiones import ConexionInvalida

    google = _Google()
    client, conexiones, _ = _cliente(tmp_path, google)
    with client:
        _conectar(client)
        antes = len(google.pedidos)
        with pytest.raises(ConexionInvalida, match=motivo):
            client.portal.call(conexiones.llamar, "google-calendar", herramienta, argumentos)
    assert len(google.pedidos) == antes


def test_the_host_wires_google_with_the_gmail_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from daimon_host.backends import StubBackend
    from daimon_host.mail.vault import MailVault
    from daimon_host.server import create_app

    monkeypatch.setattr(MailVault, "client", lambda self: ("cliente-de-gmail", "secreto"))
    app = create_app(local_backend=StubBackend(), cloud_backend=None, config_path=tmp_path / "host.json")
    direccion, _estado, _verificador = app.state.mcp._google.empezar("youtube", VUELTA)
    pedido = parse_qs(urlsplit(direccion).query)
    assert pedido["client_id"] == ["cliente-de-gmail"]
    assert pedido["scope"] == ["https://www.googleapis.com/auth/youtube.readonly"]


def test_every_calendar_and_youtube_tool_reads_what_it_says(tmp_path: Path) -> None:
    google = _Google()
    google.alcance = f"{CALENDARIO} https://www.googleapis.com/auth/youtube.readonly"
    client, conexiones, _ = _cliente(tmp_path, google)
    with client:
        _conectar(client)
        _conectar(client, "youtube")
        llamar = lambda s, h, a: client.portal.call(conexiones.llamar, s, h, a)  # noqa: E731
        evento = llamar("google-calendar", "ver_evento", {"id": "ev1"})
        video = llamar("youtube", "ver_video", {"id": "abc"})
        suscripciones = llamar("youtube", "ver_suscripciones", {})
        listas = llamar("youtube", "ver_mis_listas", {})
        lista = llamar("youtube", "ver_lista", {"id": "PL1"})
    assert "Invitados (1): ana@example.com" in evento and "Llevar la orden." in evento
    assert "Duración: PT3M · Vistas: 10" in video
    assert "Un canal · canal: UC1" in suscripciones
    assert "Para correr (3 videos) · id: PL1" in listas
    assert "Tema — Canal https://youtu.be/abc" in lista


def test_google_errors_become_plain_messages(tmp_path: Path) -> None:
    import asyncio

    from daimon_host.mcp_google import FalloGoogle

    google = _Google()
    servicios = GoogleServicios(lambda: ("id", "s"), transport=httpx.MockTransport(google))
    google.emitidos = 1
    with pytest.raises(FalloGoogle, match="no está habilitada"):
        asyncio.run(servicios._get("https://www.googleapis.com/apagada", {}, "acceso-1"))
    with pytest.raises(FalloGoogle, match="no encontró"):
        asyncio.run(servicios._ver_video({"id": "otro"}, "acceso-1"))
    with pytest.raises(FalloGoogle, match="conectar de nuevo"):
        asyncio.run(servicios._get("https://www.googleapis.com/calendar/v3/x", {}, "vencido"))


@pytest.mark.parametrize("malo", ["abc?alt=media", "a#b", "..", "a%2Fb", "a b"])
def test_ids_with_strange_characters_never_reach_google(tmp_path: Path, malo: str) -> None:
    from daimon_host.mcp_conexiones import ConexionInvalida

    google = _Google()
    client, conexiones, _ = _cliente(tmp_path, google)
    with client:
        _conectar(client)
        antes = len(google.pedidos)
        with pytest.raises(ConexionInvalida):
            client.portal.call(conexiones.llamar, "google-calendar", "ver_evento", {"id": malo})
        with pytest.raises(ConexionInvalida):
            client.portal.call(conexiones.llamar, "google-calendar", "ver_eventos", {"calendario": ".."})
    assert len(google.pedidos) == antes


def test_a_login_nobody_finishes_gives_up_and_says_so(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from daimon_host import mcp_conexiones

    monkeypatch.setattr(mcp_conexiones, "ESPERA_AUTORIZACION", 0.05)
    client, _, _ = _cliente(tmp_path, _Google())
    with client:
        client.post("/v1/mcp/servers/google-calendar/connect")
        fila = _esperar(client, "google-calendar")
    assert fila["connected"] is False and "Se cortó la espera" in fila["error"]


def test_disconnecting_google_forgets_its_tokens(tmp_path: Path) -> None:
    google = _Google()
    client, conexiones, _ = _cliente(tmp_path, google)
    with client:
        _conectar(client)
        assert client.delete("/v1/mcp/servers/google-calendar").status_code == 200
        fila = _fila(client, "google-calendar")
    assert fila["connected"] is False and fila["tools"] == []
    assert conexiones._boveda.leer("google-calendar") is None
