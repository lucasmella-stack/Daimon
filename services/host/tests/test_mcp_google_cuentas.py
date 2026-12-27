"""Varias cuentas de Google por servicio: YouTube y Calendar con otra cuenta, cada una con su acceso."""

from __future__ import annotations

from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

pytest.importorskip("mcp")

from tests.test_mcp_google import _cliente, _conectar, _fila, _Google

YT = "https://www.googleapis.com/auth/youtube.readonly"


class _ConCanal(_Google):
    """Cada código entra con otra cuenta: el canal sale del token con que se pregunta."""

    def __init__(self) -> None:
        super().__init__()
        self.alcance = YT
        self.canales: dict[str, str] = {}
        #: Cuántas veces se preguntó el canal (estos pedidos no pasan por `pedidos`).
        self.preguntas_canal = 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/channels"):
            assert request.url.params["mine"] == "true"
            self.preguntas_canal += 1
            token = request.headers["authorization"].removeprefix("Bearer ")
            return httpx.Response(200, json={"items": [{"snippet": {"title": self.canales.get(token, "Lucas")}}]})
        if request.url.path.endswith("/calendars/primary"):
            return httpx.Response(200, json={"id": "daimon@example.com"})
        return super().__call__(request)


def _otra(client) -> str:
    respuesta = client.post("/v1/mcp/servers/youtube/accounts")
    assert respuesta.status_code == 200, respuesta.text
    return respuesta.json()["id"]


def test_another_account_is_its_own_connection_with_its_own_token(tmp_path: Path) -> None:
    google = _ConCanal()
    client, conexiones, _ = _cliente(tmp_path, google)
    with client:
        _conectar(client, "youtube")
        otra = _otra(client)
        assert otra.startswith("youtube--") and otra != "youtube"
        google.canales["acceso-2"] = "Canal Daimon"
        fila = _conectar(client, otra)
        principal = _fila(client, "youtube")
        texto = client.portal.call(conexiones.llamar, otra, "buscar_videos", {"buscar": "rock"})
    assert fila["connected"] and fila["account_of"] == "youtube" and fila["account"] == "Canal Daimon"
    assert fila["label"] == "YouTube · Canal Daimon" and not fila["custom"]
    assert [h["name"] for h in fila["tools"]] == [h["name"] for h in principal["tools"]]
    assert principal["account"] == "Lucas" and principal["accounts"] is True
    # La búsqueda salió con el token de la otra cuenta, no con el de la principal.
    assert google.pedidos[-1].headers["authorization"] == "Bearer acceso-2" and "Rock" in texto


def test_each_account_asks_google_for_a_login_of_its_own(tmp_path: Path) -> None:
    client, _, _ = _cliente(tmp_path, _ConCanal())
    with client:
        otra = _otra(client)
        respuesta = client.post(f"/v1/mcp/servers/{otra}/connect").json()
    pedido = parse_qs(urlsplit(respuesta["auth_url"]).query)
    assert pedido["scope"] == [YT]
    # Para poder elegir otra cuenta, Google tiene que mostrar el selector.
    assert "select_account" in pedido["prompt"][0]


def test_calendar_names_the_account_by_its_email(tmp_path: Path) -> None:
    google = _ConCanal()
    google.alcance = "https://www.googleapis.com/auth/calendar.readonly"
    client, _, _ = _cliente(tmp_path, google)
    with client:
        otra = client.post("/v1/mcp/servers/google-calendar/accounts").json()["id"]
        fila = _conectar(client, otra)
    assert fila["account"] == "daimon@example.com" and fila["label"] == "Google Calendar · daimon@example.com"


def test_disconnecting_another_account_removes_it_and_keeps_the_main_one(tmp_path: Path) -> None:
    client, conexiones, _ = _cliente(tmp_path, _ConCanal())
    with client:
        _conectar(client, "youtube")
        otra = _otra(client)
        _conectar(client, otra)
        assert client.delete(f"/v1/mcp/servers/{otra}").status_code == 200
        ids = [s["id"] for s in client.get("/v1/mcp/servers").json()["servers"]]
        principal = _fila(client, "youtube")
    assert otra not in ids and principal["connected"]
    assert conexiones._boveda.leer(otra) is None


@pytest.mark.parametrize("base", ["notion", "github", "srv-x", "nada", "youtube--abc123"])
def test_only_google_services_take_another_account(tmp_path: Path, base: str) -> None:
    client, _, _ = _cliente(tmp_path, _ConCanal())
    with client:
        respuesta = client.post(f"/v1/mcp/servers/{base}/accounts")
    assert respuesta.status_code == 400


def test_an_invented_account_id_is_not_a_connection(tmp_path: Path) -> None:
    client, conexiones, _ = _cliente(tmp_path, _ConCanal())
    with client:
        respuesta = client.post("/v1/mcp/servers/youtube--inventada/connect")
    assert respuesta.status_code == 400
    assert conexiones._boveda.leer("youtube--inventada") is None


def test_there_is_a_cap_on_accounts(tmp_path: Path) -> None:
    from daimon_host.mcp_conexiones import MAX_CUENTAS

    client, _, _ = _cliente(tmp_path, _ConCanal())
    with client:
        for _ in range(MAX_CUENTAS):
            _otra(client)
        respuesta = client.post("/v1/mcp/servers/youtube/accounts")
    assert respuesta.status_code == 400 and "cuentas" in respuesta.json()["detail"]


def test_a_bot_can_use_the_other_account_id(tmp_path: Path) -> None:
    from daimon_host.bots.store import _ID_SERVIDOR_MCP

    client, _, _ = _cliente(tmp_path, _ConCanal())
    with client:
        otra = _otra(client)
    assert _ID_SERVIDOR_MCP.fullmatch(otra)


def _canales(google: _ConCanal) -> int:
    return google.preguntas_canal


def test_an_account_without_a_name_gets_it_on_the_first_call_that_works(tmp_path: Path) -> None:
    # Conectada antes de tener canal (o antes de que Daimon guardara el nombre): queda «otra cuenta».
    google = _ConCanal()
    client, conexiones, _ = _cliente(tmp_path, google)
    with client:
        otra = _otra(client)
        google.canales["acceso-1"] = ""
        assert _conectar(client, otra)["account"] is None
        google.canales["acceso-1"] = "Daimon"
        client.portal.call(conexiones.llamar, otra, "buscar_videos", {"buscar": "rock"})
        fila = _fila(client, otra)
    assert fila["account"] == "Daimon" and fila["label"] == "YouTube · Daimon"


def test_if_google_still_has_no_name_it_does_not_ask_on_every_call(tmp_path: Path) -> None:
    google = _ConCanal()
    client, conexiones, _ = _cliente(tmp_path, google)
    with client:
        otra = _otra(client)
        google.canales["acceso-1"] = ""
        _conectar(client, otra)
        antes = _canales(google)
        for _ in range(3):
            client.portal.call(conexiones.llamar, otra, "buscar_videos", {"buscar": "rock"})
        fila = _fila(client, otra)
    assert _canales(google) == antes + 1
    assert fila["account"] is None
