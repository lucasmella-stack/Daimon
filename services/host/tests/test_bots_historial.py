"""La charla vieja de un bot: la marca de lo que no ve, y buscarla y leerla (idea de OpenBot)."""

from __future__ import annotations

import asyncio

import pytest

from daimon_host.bots.store import CREATOR_THREAD, BotStore
from daimon_host.bots.tools import HISTORIAL, BotTools
from daimon_host.bots.turn import history_with_pointer


@pytest.fixture
def store(tmp_path):
    return BotStore(tmp_path / "bots.db")


@pytest.fixture
def bot(store):
    return store.create_bot(name="Ecobot", mission="Cuidar las plantas.")


def _charla(store: BotStore, thread_id: str, n: int) -> None:
    for i in range(n):
        store.add_message(thread_id, role="user", content=f"pregunta {i}")
        store.add_message(thread_id, role="assistant", content=f"respuesta {i}")


def test_con_la_charla_entera_a_la_vista_no_hay_marca(store, bot):
    _charla(store, bot["id"], 3)
    history = history_with_pointer(store, bot["id"], store.history(bot["id"]))
    assert history[0]["content"] == "pregunta 0"


def test_lo_que_quedo_afuera_se_dice_y_se_puede_ir_a_buscar(store, bot):
    _charla(store, bot["id"], 30)  # 60 mensajes; el historial trae 40
    history = history_with_pointer(store, bot["id"], store.history(bot["id"]))
    first = history[0]["content"]
    assert first.startswith("[Antes de esto hay 20 mensajes")
    assert "historial_buscar" in first and first.endswith("pregunta 10")


def test_buscar_encuentra_lo_viejo_con_su_numero_y_leer_trae_desde_ahi(store, bot):
    store.add_message(bot["id"], role="user", content="Mi helecho se llama Ramón y está en el balcón")
    _charla(store, bot["id"], 30)
    tools = BotTools(store, bot["id"])
    assert set(HISTORIAL) <= set(tools.names())

    found = asyncio.run(tools.call("historial_buscar", {"texto": "ramón"}))
    assert "Ramón" in found and found.startswith("#") and "persona:" in found
    seq = int(found.split(" ")[0][1:])
    read = asyncio.run(tools.call("historial_leer", {"desde": seq, "cantidad": 2}))
    assert read.splitlines()[0].endswith("Mi helecho se llama Ramón y está en el balcón")
    assert "vos: respuesta 0" not in read  # el 2° es «pregunta 0»
    assert len(read.splitlines()) == 2


def test_un_bot_no_lee_la_charla_de_otro(store, bot):
    otro = store.create_bot(name="Inbox", mission="Correo.")
    store.add_message(otro["id"], role="user", content="clave secreta del otro")
    found = asyncio.run(BotTools(store, bot["id"]).call("historial_buscar", {"texto": "secreta"}))
    assert found.startswith("No hay nada")


def test_buscar_no_toma_comodines_de_sql_y_pide_algo_que_buscar(store, bot):
    store.add_message(bot["id"], role="user", content="nada que ver")
    tools = BotTools(store, bot["id"])
    assert asyncio.run(tools.call("historial_buscar", {"texto": "%%"})).startswith("No hay nada")
    assert asyncio.run(tools.call("historial_buscar", {"texto": "a"})).startswith("Error:")
    assert asyncio.run(tools.call("historial_leer", {"desde": "uno"})).startswith("Error:")


def test_mr_bot_boss_tambien_puede_buscar_en_su_charla(store):
    assert set(HISTORIAL) <= set(BotTools(store, CREATOR_THREAD).names())
