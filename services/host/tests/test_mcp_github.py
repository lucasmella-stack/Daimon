"""GitHub en Conexiones: inicio de sesión por código (device flow) y su servidor MCP con ese token."""

from __future__ import annotations

import asyncio
import time
from pathlib import Path
from typing import Any

import pytest

pytest.importorskip("mcp")

from fake_mcp_oauth import servidor_mcp  # noqa: E402
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import mcp_conexiones
from daimon_host.auth_github import GithubServiceError
from daimon_host.mcp_conexiones import BovedaMcp, ConexionesMcp, Servicio
from daimon_host.routes.mcp_routes import build_mcp_router

VUELTA = "http://127.0.0.1:8180/v1/mcp/oauth/callback"
CODIGO = {
    "device_code": "dispositivo-1",
    "user_code": "ABCD-1234",
    "verification_uri": "https://github.com/login/device",
    "interval": 1,
    "expires_in": 900,
}


class _GithubFalso:
    """GitHub de mentira: entrega el código y contesta cada consulta con la respuesta que sigue."""

    def __init__(self, respuestas: list[Any], codigo: dict[str, Any] | None = None) -> None:
        self.respuestas = respuestas
        self.codigo = codigo or CODIGO
        self.consultas = 0

    def pedir_codigo(self) -> dict[str, Any]:
        return dict(self.codigo)

    def pedir_token(self, device_code: str) -> dict[str, Any]:
        assert device_code == "dispositivo-1"
        self.consultas += 1
        respuesta = self.respuestas.pop(0) if self.respuestas else {"error": "authorization_pending"}
        if isinstance(respuesta, Exception):
            raise respuesta
        return respuesta


def _cliente(tmp_path: Path, github: _GithubFalso, dormir: Any = None) -> tuple[TestClient, list[str], list[float]]:
    abiertas: list[str] = []
    dormidas: list[float] = []

    async def anotar(segundos: float) -> None:
        dormidas.append(segundos)

    conexiones = ConexionesMcp(
        BovedaMcp(tmp_path / "host.json"),
        redirect_uri=VUELTA,
        abrir_navegador=lambda u: abiertas.append(u) or True,
        github=github,
        dormir=dormir or anotar,
    )
    app = FastAPI()
    app.include_router(build_mcp_router(conexiones))
    return TestClient(app), abiertas, dormidas


def _fila(client: TestClient) -> dict[str, Any]:
    return next(s for s in client.get("/v1/mcp/servers").json()["servers"] if s["id"] == "github")


def _esperar(client: TestClient) -> dict[str, Any]:
    for _ in range(200):
        fila = _fila(client)
        if not fila["waiting"]:
            return fila
        time.sleep(0.05)
    raise AssertionError(f"no terminó: {fila}")


@pytest.fixture
def github_en(monkeypatch: pytest.MonkeyPatch):
    """Apunta la conexión de GitHub a un servidor MCP de mentira en vez de api.githubcopilot.com."""

    def apuntar(url: str) -> None:
        original = mcp_conexiones._POR_ID["github"]
        monkeypatch.setitem(
            mcp_conexiones._POR_ID, "github", Servicio("github", original.label, url, original.what, original.acceso)
        )

    return apuntar


def test_github_is_in_the_catalog_with_a_device_code_and_its_official_server() -> None:
    servicio = mcp_conexiones._POR_ID["github"]
    assert servicio.url == "https://api.githubcopilot.com/mcp"
    assert servicio.acceso == "codigo"


def test_github_connects_with_the_code_and_lists_the_tools_with_that_token(tmp_path: Path, github_en) -> None:
    with servidor_mcp() as (url, autorizacion):
        github_en(url)
        token = autorizacion.emitir("app-daimon")["access_token"]
        github = _GithubFalso(
            [
                {"error": "authorization_pending"},
                {"error": "slow_down"},
                {"access_token": token, "token_type": "bearer", "scope": "repo,read:org"},
            ]
        )
        client, abiertas, dormidas = _cliente(tmp_path, github)
        with client:
            respuesta = client.post("/v1/mcp/servers/github/connect").json()
            assert respuesta == {
                "status": "waiting",
                "auth_url": "https://github.com/login/device",
                "user_code": "ABCD-1234",
                "opened": True,
            }
            assert abiertas == ["https://github.com/login/device"]
            fila = _esperar(client)
    assert fila["connected"] is True and fila["error"] is None
    assert [h["name"] for h in fila["tools"]][:2] == ["saludar", "borrar_pagina"]
    # Ni se registró ni pidió el OAuth del servidor: usó el token del código.
    assert autorizacion.clientes == {}
    # «slow_down» suma 5 segundos a la espera, como pide GitHub.
    assert dormidas == [1, 1, 6]
    assert fila["user_code"] is None
    assert token not in client.get("/v1/mcp/servers").text


def test_while_waiting_the_list_shows_the_code_to_type(tmp_path: Path) -> None:
    async def nunca(_segundos: float) -> None:
        await asyncio.sleep(3600)

    client, _, _ = _cliente(tmp_path, _GithubFalso([]), dormir=nunca)
    with client:
        client.post("/v1/mcp/servers/github/connect")
        fila = _fila(client)
        assert fila["waiting"] is True and fila["user_code"] == "ABCD-1234"
        client.delete("/v1/mcp/servers/github")
        assert _fila(client)["user_code"] is None


@pytest.mark.parametrize(
    ("respuesta", "motivo"),
    [
        ({"error": "access_denied"}, "No se dio permiso en GitHub"),
        ({"error": "expired_token"}, "venció"),
        ({"error": "unsupported_grant_type"}, "GitHub no aceptó la conexión"),
    ],
)
def test_a_refusal_from_github_says_why_and_stays_disconnected(tmp_path: Path, respuesta: dict, motivo: str) -> None:
    client, _, _ = _cliente(tmp_path, _GithubFalso([respuesta]))
    with client:
        client.post("/v1/mcp/servers/github/connect")
        fila = _esperar(client)
    assert fila["connected"] is False and motivo in fila["error"]


def test_the_code_expires_if_nobody_authorizes(tmp_path: Path) -> None:
    github = _GithubFalso([], codigo={**CODIGO, "expires_in": 3})
    client, _, dormidas = _cliente(tmp_path, github)
    with client:
        client.post("/v1/mcp/servers/github/connect")
        fila = _esperar(client)
    assert fila["connected"] is False and "venció" in fila["error"]
    assert sum(dormidas) >= 3 and github.consultas == len(dormidas)


def test_a_network_blip_while_polling_keeps_waiting(tmp_path: Path, github_en) -> None:
    with servidor_mcp() as (url, autorizacion):
        github_en(url)
        token = autorizacion.emitir("app-daimon")["access_token"]
        client, _, _ = _cliente(tmp_path, _GithubFalso([GithubServiceError("corte"), {"access_token": token}]))
        with client:
            client.post("/v1/mcp/servers/github/connect")
            fila = _esperar(client)
    assert fila["connected"] is True


def test_a_token_the_server_rejects_is_not_kept(tmp_path: Path, github_en) -> None:
    with servidor_mcp() as (url, _autorizacion):
        github_en(url)
        client, _, _ = _cliente(tmp_path, _GithubFalso([{"access_token": "uno-que-no-sirve"}]))
        with client:
            client.post("/v1/mcp/servers/github/connect")
            fila = _esperar(client)
    assert fila["connected"] is False and fila["error"]


@pytest.mark.parametrize(
    "codigo",
    [
        {**CODIGO, "verification_uri": "http://github.com/login/device"},
        {**CODIGO, "verification_uri": "https://otro.example/login/device"},
        {k: v for k, v in CODIGO.items() if k != "user_code"},
    ],
)
def test_a_strange_code_answer_is_refused_and_nothing_opens(tmp_path: Path, codigo: dict) -> None:
    client, abiertas, _ = _cliente(tmp_path, _GithubFalso([], codigo=codigo))
    with client:
        respuesta = client.post("/v1/mcp/servers/github/connect")
    assert respuesta.status_code == 400 and abiertas == []


def test_github_down_when_asking_for_the_code_gives_a_fixed_message(tmp_path: Path) -> None:
    class _Caido(_GithubFalso):
        def pedir_codigo(self) -> dict[str, Any]:
            raise GithubServiceError("sin red")

    client, _, _ = _cliente(tmp_path, _Caido([]))
    with client:
        respuesta = client.post("/v1/mcp/servers/github/connect")
    assert respuesta.status_code == 400
    assert respuesta.json()["detail"] == "No se pudo hablar con GitHub. Probá de nuevo en un rato."
