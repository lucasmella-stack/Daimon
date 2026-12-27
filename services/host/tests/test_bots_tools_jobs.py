"""Las herramientas con las que un bot programa: programar, ver y quitar."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime

import pytest

from daimon_host.agents.tool_schemas import openai_tool_schemas
from daimon_host.bots.jobs import JobStore
from daimon_host.bots.store import CREATOR_THREAD, BotStore
from daimon_host.bots.tools import CALCULAR, HISTORIAL, BotTools

NOW = datetime(2026, 10, 15, 8, 0, tzinfo=UTC)  # 10:00 en Madrid, miércoles


@pytest.fixture
def store(tmp_path):
    return BotStore(tmp_path / "bots.db")


@pytest.fixture
def jobs(store):
    return JobStore(store)


@pytest.fixture
def bot(store):
    return store.create_bot(name="Ecobot", mission="Cuidar las plantas.")


def tools_for(store, jobs, thread_id, *, scheduled=False):
    return BotTools(store, thread_id, jobs=jobs, now=lambda: NOW, tz="Europe/Madrid", scheduled=scheduled)


def call(tools: BotTools, name: str, args: dict) -> str:
    return asyncio.run(tools.call(name, args))


def test_un_bot_puede_programar_ver_y_quitar_y_el_creador_no(store, jobs, bot):
    assert tools_for(store, jobs, bot["id"]).names() == (
        "editar_bot",
        "programar",
        "ver_programadas",
        "quitar_programada",
        *HISTORIAL,
        CALCULAR,
    )
    assert tools_for(store, jobs, CREATOR_THREAD).names() == ("crear_bot", *HISTORIAL, CALCULAR)
    # Cada herramienta publicada tiene su contrato.
    assert len(openai_tool_schemas(tools_for(store, jobs, bot["id"]).names())) == 4 + len(HISTORIAL) + 1


def test_en_un_turno_programado_no_se_programa_más(store, jobs, bot):
    """Una tarea que programa otra tarea podría encadenarse sola: desde el reloj sólo se mira."""
    assert tools_for(store, jobs, bot["id"], scheduled=True).names() == ("ver_programadas", *HISTORIAL, CALCULAR)


def test_programar_contesta_cuándo_corre_y_deja_la_marca_en_la_charla(store, jobs, bot):
    tools = tools_for(store, jobs, bot["id"])

    result = call(tools, "programar", {"clase": "recordatorio", "horario": "0 9 * * 1", "texto": "Regá el ficus"})

    assert "lunes 19/10, 09:00" in result
    [job] = jobs.list(bot["id"])
    assert (job["kind"], job["text"], job["schedule"]) == ("reminder", "Regá el ficus", "0 9 * * 1")
    assert tools.events == [{"type": "job", "job": {k: v for k, v in job.items() if k != "next_label"}}]
    assert job["next_label"] == "lunes 19/10, 09:00"
    [mark] = [m for m in store.list_messages(bot["id"]) if m["role"] == "event"]
    assert "Programado" in mark["content"] and "lunes 19/10, 09:00" in mark["content"]


def test_un_horario_que_no_se_entiende_vuelve_como_error_con_las_formas(store, jobs, bot):
    result = call(
        tools_for(store, jobs, bot["id"]), "programar", {"clase": "tarea", "horario": "todos los lunes", "texto": "x"}
    )

    assert result.startswith("Error:")
    assert "cada 2h" in result
    assert jobs.list(bot["id"]) == []


def test_ver_y_quitar(store, jobs, bot):
    tools = tools_for(store, jobs, bot["id"])
    call(tools, "programar", {"clase": "tarea", "horario": "cada 2h", "texto": "Mirá el clima"})
    [job] = jobs.list(bot["id"])

    listing = call(tools, "ver_programadas", {})
    assert job["id"] in listing and "Mirá el clima" in listing and "cada 2h" in listing

    assert "Quitada" in call(tools, "quitar_programada", {"id": job["id"]})
    assert jobs.list(bot["id"]) == []
    assert call(tools, "ver_programadas", {}) == "No tenés nada programado."
    assert call(tools, "quitar_programada", {"id": "job_nada"}).startswith("Error:")


def test_un_bot_no_quita_las_de_otro(store, jobs, bot):
    other = store.create_bot(name="Otro", mission="Otra cosa.")
    call(tools_for(store, jobs, other["id"]), "programar", {"clase": "recordatorio", "horario": "en 1h", "texto": "x"})
    [job] = jobs.list(other["id"])

    assert call(tools_for(store, jobs, bot["id"]), "quitar_programada", {"id": job["id"]}).startswith("Error:")
    assert len(jobs.list(other["id"])) == 1
