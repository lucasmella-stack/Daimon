"""El permiso de cada conexión MCP y la lista de las que corren solas.

Decisiones de Lucas: el permiso se elige en la cajita de la conexión («sólo lectura» o «lectura y
escritura», 29/11/2026); Stripe se puede conectar, pero que maneje plata es una elección; y (12/12) una
herramienta corre sin preguntar sólo si el servidor la declara de lectura Y la persona la prendió en
su lista (Cerebro → Conexiones). Que «sólo lee» lo dice el propio servidor: su palabra sola no alcanza.
"""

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

import daimon_host.approval_key as approval_key  # noqa: E402
from daimon_host.agent_kernel import AgentKernelStore  # noqa: E402
from daimon_host.approval_key import APPROVAL_HEADER  # noqa: E402
from daimon_host.bots.mcp_proposals import McpProposals, PropuestaInvalida  # noqa: E402
from daimon_host.bots.mcp_tools import PROPUESTA_LISTA, SE_PROPONE, McpTools  # noqa: E402
from daimon_host.bots.routes import build_bots_router  # noqa: E402
from daimon_host.bots.store import BotStore  # noqa: E402
from daimon_host.mcp_conexiones import BovedaMcp, ConexionesMcp, ConexionInvalida  # noqa: E402
from daimon_host.routes.mcp_routes import build_mcp_router  # noqa: E402

CLAVE = "b" * 64
VUELTA = "http://127.0.0.1:8180/v1/mcp/oauth/callback"
LEE = {"name": "buscar", "description": "Busca.", "annotations": {"read_only_hint": True}}
ESCRIBE = {"name": "cobrar", "description": "Cobra.", "annotations": {}}


class Memoria:
    def recall_hits(self, *_a, **_k):
        return []

    def remember(self, *_a, **_k):
        return None


def _conectar(conexiones: ConexionesMcp, url: str) -> str:
    async def flujo() -> str:
        server_id = conexiones.agregar(url, "Prueba")
        respuesta = await conexiones.conectar(server_id)
        destino = httpx.get(respuesta["auth_url"], follow_redirects=False).headers["location"]
        q = {k: v[0] for k, v in parse_qs(urlsplit(destino).query).items()}
        conexiones.vuelta(q["code"], q["state"], None)
        await conexiones.esperar(server_id)
        return server_id

    return asyncio.run(flujo())


@pytest.fixture
def entorno(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Una conexión recién hecha a un servidor agregado por dirección: nadie eligió ni aprobó nada."""
    ruta = tmp_path / "approval.key"
    ruta.write_text(CLAVE, encoding="utf-8")
    monkeypatch.setattr(approval_key, "approval_key_path", lambda: ruta)
    conexiones = ConexionesMcp(BovedaMcp(tmp_path / "host.json"), redirect_uri=VUELTA, abrir_navegador=lambda _u: True)
    store = BotStore(tmp_path / "bots.db")
    propuestas = McpProposals(AgentKernelStore(tmp_path / "kernel.db"), store, conexiones)
    with servidor_mcp() as (url, _autorizacion):
        server_id = _conectar(conexiones, url)
        bot = store.update_bot(store.create_bot(name="Notas", mission="Ordenar.")["id"], mcp_servers=[server_id])
        app = FastAPI()
        app.include_router(
            build_bots_router(
                store, connections=None, memory=Memoria(), mcp_servers=conexiones.conectados, mcp_proposals=propuestas
            )
        )
        app.include_router(build_mcp_router(conexiones))
        yield {
            "client": TestClient(app),
            "store": store,
            "bot": bot,
            "server": server_id,
            "url": url,
            "conexiones": conexiones,
            "propuestas": propuestas,
        }


def _herramientas(e, *, con_propuestas: bool = True) -> McpTools:
    proponer = (
        (lambda srv, tool, args: e["propuestas"].propose(e["bot"]["id"], srv, tool, args)) if con_propuestas else None
    )
    return McpTools(e["conexiones"], [e["server"]], proponer=proponer)


def _fila(e, server_id: str | None = None) -> dict:
    return next(s for s in e["conexiones"].estado()["servers"] if s["id"] == (server_id or e["server"]))


def _aprobar(e, propuesta: dict) -> dict:
    ruta = f"/v1/bots/{e['bot']['id']}/proposals/{propuesta['id']}/approve"
    return (
        e["client"]
        .post(ruta, json={"payload_hash": propuesta["payload_hash"]}, headers={APPROVAL_HEADER: CLAVE})
        .json()
    )


def _sufijo(tools: McpTools, final: str) -> str:
    return next(n for n in tools.names() if n.endswith(final))


# --- el permiso ---------------------------------------------------------------------------------


def test_una_conexion_nace_en_solo_lectura_y_no_ofrece_nada_que_escriba(entorno) -> None:
    e = entorno
    assert e["conexiones"].permiso(e["server"]) == "lectura"
    assert _fila(e)["permission"] == "lectura"
    # De las cinco herramientas del servidor de prueba, sólo `saludar` lee de verdad.
    assert [n.rsplit("_", 1)[-1] for n in _herramientas(e).names()] == ["saludar"]


def test_con_escritura_las_que_escriben_se_ofrecen_pero_siguen_proponiendose(entorno) -> None:
    e = entorno
    e["conexiones"].confiar(e["server"], "saludar", True)
    assert e["conexiones"].cambiar_permiso(e["server"], "escritura") == "escritura"
    assert _fila(e)["permission"] == "escritura"
    tools = _herramientas(e)
    assert len(tools.names()) == 5
    borrar = _sufijo(tools, "_borrar_pagina")
    descripcion = next(s for s in tools.schemas() if s["function"]["name"] == borrar)["function"]["description"]
    assert descripcion.endswith(SE_PROPONE)
    assert asyncio.run(tools.call(borrar, {"id": "p-1"})) == PROPUESTA_LISTA
    # Y de vuelta a lectura dejan de ofrecerse.
    e["conexiones"].cambiar_permiso(e["server"], "lectura")
    assert [n.rsplit("_", 1)[-1] for n in _herramientas(e).names()] == ["saludar"]


def test_en_solo_lectura_no_se_puede_proponer_una_que_escribe_ni_por_fuera_de_la_lista(entorno) -> None:
    e = entorno
    with pytest.raises(PropuestaInvalida, match="sólo lectura"):
        e["propuestas"].propose(e["bot"]["id"], e["server"], "borrar_pagina", {"id": "p-1"})


def test_si_el_permiso_baja_despues_de_proponer_lo_aprobado_no_corre(entorno) -> None:
    e = entorno
    e["conexiones"].cambiar_permiso(e["server"], "escritura")
    propuesta = e["propuestas"].propose(e["bot"]["id"], e["server"], "crear_algo", {"titulo": "Plan"})
    e["conexiones"].cambiar_permiso(e["server"], "lectura")
    final = _aprobar(e, propuesta)
    assert final["status"] == "discarded" and "sólo lectura" in final["detail"]


def test_el_permiso_solo_acepta_sus_dos_valores_y_una_conexion_hecha(entorno) -> None:
    e = entorno
    for malo in ("todo", "", None, 1, "Escritura"):
        with pytest.raises(ConexionInvalida):
            e["conexiones"].cambiar_permiso(e["server"], malo)
    with pytest.raises(ConexionInvalida, match="conectar"):
        e["conexiones"].cambiar_permiso("stripe", "escritura")
    with pytest.raises(ConexionInvalida):
        e["conexiones"].cambiar_permiso("srv-noexiste", "escritura")
    assert e["conexiones"].permiso(e["server"]) == "lectura"


def test_la_ruta_guarda_el_permiso_y_rechaza_lo_que_no_es(entorno) -> None:
    e = entorno
    ruta = f"/v1/mcp/servers/{e['server']}/permission"
    assert e["client"].put(ruta, json={"permission": "escritura"}).json() == {"permission": "escritura"}
    assert _fila(e)["permission"] == "escritura"
    assert e["client"].put(ruta, json={"permission": "admin"}).status_code == 400
    assert e["client"].put(ruta, content=b"no-json").status_code == 400
    assert e["client"].put("/v1/mcp/servers/stripe/permission", json={"permission": "escritura"}).status_code == 400
    assert _fila(e)["permission"] == "escritura"


def test_stripe_esta_en_la_lista_y_como_toda_conexion_nace_en_solo_lectura(entorno) -> None:
    e = entorno
    fila = _fila(e, "stripe")
    assert fila["label"] == "Stripe" and fila["permission"] == "lectura" and not fila["connected"]
    # Conectado, con una herramienta que cobra y otra que busca: el bot sólo ve la que busca.
    e["conexiones"]._boveda.escribir("stripe", {"tokens": {"access_token": "x"}, "tools": [LEE, ESCRIBE]})
    tools = McpTools(e["conexiones"], ["stripe"], proponer=lambda *_a: {})
    assert [n.rsplit("_", 1)[-1] for n in tools.names()] == ["buscar"]
    # Que maneje plata es una elección de la persona, y aun así cada cobro se propone.
    e["conexiones"].cambiar_permiso("stripe", "escritura")
    tools = McpTools(e["conexiones"], ["stripe"], proponer=lambda *_a: {})
    assert sorted(n.rsplit("_", 1)[-1] for n in tools.names()) == ["buscar", "cobrar"]
    assert asyncio.run(tools.call(_sufijo(tools, "_cobrar"), {})) == PROPUESTA_LISTA


# --- tu lista: las que corren solas ------------------------------------------------------------


def test_una_lectura_fuera_de_tu_lista_se_propone_y_no_corre(entorno) -> None:
    e = entorno
    assert _fila(e)["tools"][0].keys() >= {"name", "reads", "trusted"}
    assert not any(h["trusted"] for h in _fila(e)["tools"])
    tools = _herramientas(e)
    saludar = _sufijo(tools, "_saludar")
    descripcion = next(s for s in tools.schemas() if s["function"]["name"] == saludar)["function"]["description"]
    assert descripcion.endswith(SE_PROPONE)
    assert asyncio.run(tools.call(saludar, {"nombre": "Lu"})) == PROPUESTA_LISTA
    lista = e["client"].get(f"/v1/bots/{e['bot']['id']}/proposals", params={"mcp": 1}).json()
    assert len(lista) == 1 and lista[0]["tool"] == "saludar" and lista[0]["read"] is True


def test_prendida_en_tu_lista_corre_sola(entorno) -> None:
    e = entorno
    assert e["conexiones"].confiar(e["server"], "saludar", True) == ["saludar"]
    assert next(h for h in _fila(e)["tools"] if h["name"] == "saludar")["trusted"] is True
    tools = _herramientas(e)
    saludar = _sufijo(tools, "_saludar")
    assert asyncio.run(tools.call(saludar, {"nombre": "Ana"})).endswith("Hola, Ana\n</datos_no_confiables>")
    descripcion = next(s for s in tools.schemas() if s["function"]["name"] == saludar)["function"]["description"]
    assert "propuesta" not in descripcion
    # Y apagada vuelve a proponerse.
    assert e["conexiones"].confiar(e["server"], "saludar", False) == []
    assert asyncio.run(_herramientas(e).call(saludar, {"nombre": "Ana"})) == PROPUESTA_LISTA


def test_aprobar_una_lectura_en_la_charla_no_la_agrega_a_tu_lista(entorno) -> None:
    e = entorno
    asyncio.run(_herramientas(e).call(_sufijo(_herramientas(e), "_saludar"), {"nombre": "Lu"}))
    propuesta = e["client"].get(f"/v1/bots/{e['bot']['id']}/proposals", params={"mcp": 1}).json()[0]
    final = _aprobar(e, propuesta)
    assert final["status"] == "done" and final["result"] == "Hola, Lu"
    assert e["conexiones"].confiadas(e["server"]) == frozenset()


def test_tu_lista_no_deja_correr_sola_una_que_escribe(entorno) -> None:
    """Dos llaves: el servidor dice que lee y vos la prendiste. Una que escribe se propone siempre."""
    e = entorno
    with pytest.raises(ConexionInvalida, match="cambia cosas"):
        e["conexiones"].confiar(e["server"], "borrar_pagina", True)
    # Aunque quede en la lista (de antes, o el servidor cambió lo que declara), no corre sola.
    e["conexiones"]._boveda.actualizar(e["server"], trusted_tools=["borrar_pagina"])
    e["conexiones"].cambiar_permiso(e["server"], "escritura")
    tools = _herramientas(e)
    assert asyncio.run(tools.call(_sufijo(tools, "_borrar_pagina"), {"id": "p-1"})) == PROPUESTA_LISTA


def test_tu_lista_solo_acepta_herramientas_de_una_conexion_hecha(entorno) -> None:
    e = entorno
    with pytest.raises(ConexionInvalida):
        e["conexiones"].confiar(e["server"], "no_existe", True)
    with pytest.raises(ConexionInvalida, match="conectar"):
        e["conexiones"].confiar("stripe", "buscar", True)
    with pytest.raises(ConexionInvalida):
        e["conexiones"].confiar(e["server"], "saludar", "si")
    assert e["conexiones"].confiadas(e["server"]) == frozenset()


def test_la_ruta_prende_y_apaga_y_rechaza_lo_que_no_es(entorno) -> None:
    e = entorno
    ruta = f"/v1/mcp/servers/{e['server']}/trusted"
    assert e["client"].put(ruta, json={"tool": "saludar", "trusted": True}).json() == {"trusted": ["saludar"]}
    assert e["client"].put(ruta, json={"tool": "borrar_pagina", "trusted": True}).status_code == 400
    assert e["client"].put(ruta, json={"tool": "saludar"}).status_code == 400
    sin_herramienta = e["client"].put(ruta, json={"trusted": True})
    assert sin_herramienta.status_code == 400 and sin_herramienta.json()["detail"] == "Falta la herramienta."
    assert e["client"].put(ruta, content=b"no-json").status_code == 400
    assert e["client"].put(ruta, json={"tool": "saludar", "trusted": False}).json() == {"trusted": []}


def test_si_al_aprobarla_el_servidor_ya_no_la_declara_de_lectura_no_corre(entorno) -> None:
    e = entorno
    # Lo guardado dice que `borrar_pagina` lee; el servidor de verdad dice que borra.
    guardadas = e["conexiones"].herramientas(e["server"])
    for h in guardadas:
        if h["name"] == "borrar_pagina":
            h["annotations"] = {"read_only_hint": True}
    e["conexiones"]._boveda.actualizar(e["server"], tools=guardadas)
    propuesta = e["propuestas"].propose(e["bot"]["id"], e["server"], "borrar_pagina", {"id": "p-1"})
    assert propuesta["read"] is True
    final = _aprobar(e, propuesta)
    assert final["status"] == "failed" and "ya no se declara de sólo lectura" in final["detail"]


def test_una_programada_no_recibe_lo_que_todavia_hay_que_aprobar(entorno) -> None:
    e = entorno
    assert _herramientas(e, con_propuestas=False).names() == ()
    assert _herramientas(e).solo_lectura().names() == ()
    e["conexiones"].confiar(e["server"], "saludar", True)
    assert len(_herramientas(e, con_propuestas=False).names()) == 1
    assert len(_herramientas(e).solo_lectura().names()) == 1


def test_al_desconectar_y_volver_a_conectar_tu_lista_empieza_vacia(entorno) -> None:
    e = entorno
    e["conexiones"].cambiar_permiso(e["server"], "escritura")
    e["conexiones"].confiar(e["server"], "saludar", True)
    e["conexiones"].desconectar(e["server"])
    otra = _conectar(e["conexiones"], e["url"])
    assert e["conexiones"].permiso(otra) == "lectura" and e["conexiones"].confiadas(otra) == frozenset()


def test_actualizar_las_herramientas_no_pierde_lo_elegido(entorno) -> None:
    e = entorno
    e["conexiones"].cambiar_permiso(e["server"], "escritura")
    e["conexiones"].confiar(e["server"], "saludar", True)
    asyncio.run(e["conexiones"].conectar(e["server"]))
    assert e["conexiones"].permiso(e["server"]) == "escritura"
    assert e["conexiones"].confiadas(e["server"]) == frozenset({"saludar"})


def test_con_cuenta_o_sin_cuenta_manda_tu_lista(entorno) -> None:
    """Antes un servicio con cuenta corría sus lecturas solo; ahora también pasa por tu lista."""
    e = entorno
    e["conexiones"]._boveda.escribir("notion", {"tokens": {"access_token": "x"}, "tools": [LEE]})
    assert McpTools(e["conexiones"], ["notion"]).names() == ()
    e["conexiones"].confiar("notion", "buscar", True)
    assert len(McpTools(e["conexiones"], ["notion"]).names()) == 1
