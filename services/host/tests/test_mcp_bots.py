"""Los bots usan las herramientas MCP de los servidores que la persona les habilitó: sólo las que leen."""

from __future__ import annotations

import asyncio
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

pytest.importorskip("mcp")

from fake_mcp_oauth import servidor_mcp  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from daimon_host.bots.mcp_tools import MARCA, McpTools, solo_lee  # noqa: E402
from daimon_host.bots.store import CREATOR_THREAD, BotStore, InvalidBot  # noqa: E402
from daimon_host.bots.tools import BotTools  # noqa: E402
from daimon_host.mcp_conexiones import BovedaMcp, ConexionesMcp  # noqa: E402

VUELTA = "http://127.0.0.1:8180/v1/mcp/oauth/callback"


async def _conectar(conexiones: ConexionesMcp, url: str) -> str:
    server_id = conexiones.agregar(url, "Prueba")
    respuesta = await conexiones.conectar(server_id)
    destino = httpx.get(respuesta["auth_url"], follow_redirects=False).headers["location"]
    q = {k: v[0] for k, v in parse_qs(urlsplit(destino).query).items()}
    conexiones.vuelta(q["code"], q["state"], None)
    await conexiones.esperar(server_id)
    return server_id


def _conexiones(tmp_path: Path) -> ConexionesMcp:
    return ConexionesMcp(BovedaMcp(tmp_path / "host.json"), redirect_uri=VUELTA, abrir_navegador=lambda _u: True)


def test_the_bot_only_sees_read_only_tools_of_its_enabled_servers(tmp_path: Path) -> None:
    conexiones = _conexiones(tmp_path)
    with servidor_mcp() as (url, _):

        async def prueba() -> None:
            server_id = await _conectar(conexiones, url)
            conexiones.confiar(server_id, "saludar", True)  # prendida en su lista (test_mcp_permiso.py)
            herramientas = McpTools(conexiones, [server_id, "notion"])
            # Sólo `saludar` declara que sólo lee; `borrar_pagina` borra y `crear_algo` no dice nada.
            assert len(herramientas.names()) == 1 and herramientas.names()[0].endswith("_saludar")
            esquema = herramientas.schemas()[0]["function"]
            assert esquema["description"] == "[Prueba] Devuelve el saludo para un nombre."
            assert esquema["parameters"]["properties"]["nombre"]["type"] == "string"

            salida = await herramientas.call(herramientas.names()[0], {"nombre": "Lu"})
            assert salida == f'<{MARCA} origen="Prueba">\nHola, Lu\n</{MARCA}>'
            # Lo que manda el servidor no puede cerrar la marca.
            inyeccion = await herramientas.call(herramientas.names()[0], {"nombre": "inyeccion"})
            assert inyeccion.count(f"</{MARCA}") == 1 and inyeccion.endswith(f"</{MARCA}>")
            falla = await herramientas.call(herramientas.names()[0], {"nombre": "falla"})
            assert "detalle interno" not in falla or falla.startswith(f"<{MARCA}")
            assert (await herramientas.call("mcp_x_borrar", {})).startswith("Error:")
            assert (await herramientas.call(herramientas.names()[0], "no-objeto")).startswith("Error:")  # type: ignore[arg-type]

        asyncio.run(prueba())


def test_a_server_that_is_not_connected_gives_no_tools(tmp_path: Path) -> None:
    conexiones = _conexiones(tmp_path)
    assert McpTools(conexiones, ["notion", "srv-noexiste"]).names() == ()


def test_a_server_that_asks_to_log_in_again_says_so_and_never_opens_the_browser(tmp_path: Path) -> None:
    abiertas: list[str] = []
    conexiones = ConexionesMcp(
        BovedaMcp(tmp_path / "host.json"), redirect_uri=VUELTA, abrir_navegador=lambda u: abiertas.append(u) or True
    )
    with servidor_mcp() as (url, autorizacion):

        async def prueba() -> None:
            server_id = await _conectar(conexiones, url)
            conexiones.confiar(server_id, "saludar", True)  # prendida en su lista (test_mcp_permiso.py)
            herramientas = McpTools(conexiones, [server_id])
            # El servicio revocó todo: ni el token ni el de refresco sirven.
            autorizacion.revocados.update(autorizacion.tokens)
            autorizacion.refrescos.clear()
            salida = await herramientas.call(herramientas.names()[0], {"nombre": "Lu"})
            assert salida == "Error: Hay que conectar de nuevo este servicio en Conexiones."

        asyncio.run(prueba())
    assert len(abiertas) == 1  # sólo la del primer inicio de sesión


def test_solo_lee_needs_an_explicit_read_only_hint() -> None:
    assert solo_lee({"annotations": {"read_only_hint": True}})
    assert solo_lee({"annotations": {"readOnlyHint": True}})
    assert not solo_lee({"annotations": {}})
    assert not solo_lee({"annotations": {"read_only_hint": False, "destructive_hint": False}})
    assert not solo_lee({})


def test_the_bot_store_keeps_the_enabled_servers(tmp_path: Path) -> None:
    store = BotStore(tmp_path / "bots.db")
    bot = store.create_bot(name="Notas", mission="Ordenar.")
    assert bot["mcp_servers"] == []
    bot = store.update_bot(bot["id"], mcp_servers=["notion", "srv-abc123", "notion"])
    assert bot["mcp_servers"] == ["notion", "srv-abc123"]
    for malo in ("notion", ["Notion!"], [1], ["x"] * 21):
        with pytest.raises(InvalidBot):
            store.update_bot(bot["id"], mcp_servers=malo)
    assert store.get_bot(bot["id"])["mcp_servers"] == ["notion", "srv-abc123"]


def test_an_old_bots_database_gets_the_column(tmp_path: Path) -> None:
    import sqlite3

    path = tmp_path / "bots.db"
    BotStore(path).create_bot(name="Viejo", mission="Nada.")
    with sqlite3.connect(path) as conn:
        conn.execute("ALTER TABLE bot DROP COLUMN mcp_servers")
    assert BotStore(path).list_bots()[0]["mcp_servers"] == []


def test_the_model_cannot_enable_servers_with_editar_bot(tmp_path: Path) -> None:
    store = BotStore(tmp_path / "bots.db")
    bot = store.create_bot(name="Notas", mission="Ordenar.")
    tools = BotTools(store, bot["id"])
    salida = asyncio.run(tools.call("editar_bot", {"mcp_servers": ["notion"], "nombre": "Notas 2"}))
    assert store.get_bot(bot["id"])["mcp_servers"] == [] and "Notas 2" in salida


def test_bot_tools_publish_and_dispatch_the_mcp_tools(tmp_path: Path) -> None:
    conexiones = _conexiones(tmp_path)
    store = BotStore(tmp_path / "bots.db")
    bot = store.create_bot(name="Notas", mission="Ordenar.")
    with servidor_mcp() as (url, _):

        async def prueba() -> None:
            server_id = await _conectar(conexiones, url)
            conexiones.confiar(server_id, "saludar", True)  # prendida en su lista (test_mcp_permiso.py)
            tools = BotTools(store, bot["id"], mcp=McpTools(conexiones, [server_id]))
            nombre = next(n for n in tools.names() if n.startswith("mcp_"))
            esquemas = {e["function"]["name"]: e for e in tools.schemas()}
            assert nombre in esquemas and "editar_bot" in esquemas
            assert (await tools.call(nombre, {"nombre": "Ana"})).endswith(f"Hola, Ana\n</{MARCA}>")
            # El creador nunca recibe herramientas MCP.
            creador = BotTools(store, CREATOR_THREAD, mcp=McpTools(conexiones, [server_id]))
            assert not any(n.startswith("mcp_") for n in creador.names())

        asyncio.run(prueba())


def test_the_routes_only_enable_connected_servers(tmp_path: Path) -> None:
    from daimon_host.bots.routes import build_bots_router

    store = BotStore(tmp_path / "bots.db")
    bot = store.create_bot(name="Notas", mission="Ordenar.")
    app = FastAPI()
    app.include_router(build_bots_router(store, connections=None, memory=None, mcp_servers=lambda: {"notion"}))
    client = TestClient(app)
    rechazo = client.patch(f"/v1/bots/{bot['id']}", json={"mcp_servers": ["linear"]})
    assert rechazo.status_code == 422 and "no está conectado" in rechazo.text
    assert client.patch(f"/v1/bots/{bot['id']}", json={"mcp_servers": ["notion"]}).json()["mcp_servers"] == ["notion"]
    assert client.patch(f"/v1/bots/{bot['id']}", json={"mcp_servers": []}).json()["mcp_servers"] == []
    sin_mcp = FastAPI()
    sin_mcp.include_router(build_bots_router(store, connections=None, memory=None))
    assert TestClient(sin_mcp).patch(f"/v1/bots/{bot['id']}", json={"mcp_servers": ["notion"]}).status_code == 422


def test_the_host_builds_the_mcp_tools_for_each_bot(tmp_path: Path) -> None:
    from daimon_host import server

    store = BotStore(tmp_path / "bots.db")
    bot = store.create_bot(name="Notas", mission="Ordenar.")
    conexiones = _conexiones(tmp_path)
    para = server._mcp_del_bot(store, conexiones)
    assert para(bot["id"]) is None
    store.update_bot(bot["id"], mcp_servers=["notion"])
    assert isinstance(para(bot["id"]), McpTools)
    store.set_archived(bot["id"], True)
    assert para(bot["id"]) is None
    assert server._mcp_del_bot(store, None) is None


def test_tools_saved_from_an_old_connection_are_not_offered_if_it_is_no_longer_connected(tmp_path: Path) -> None:
    conexiones = _conexiones(tmp_path)
    server_id = conexiones.agregar("https://mcp.ejemplo.test/mcp", "Viejo")
    conexiones._boveda.actualizar(server_id, tools=[{"name": "leer", "annotations": {"read_only_hint": True}}])
    assert McpTools(conexiones, [server_id]).names() == ()
