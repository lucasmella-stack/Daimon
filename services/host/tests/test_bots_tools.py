from __future__ import annotations

import asyncio

import pytest

from daimon_host.agents.tool_schemas import openai_tool_schemas
from daimon_host.bots.appearance import EYE_STYLE_IDS, SHELL_COLOR_IDS
from daimon_host.bots.store import CREATOR_THREAD, BotStore
from daimon_host.bots.tools import CALCULAR, HISTORIAL, BotTools


@pytest.fixture
def store(tmp_path):
    return BotStore(tmp_path / "bots.db")


@pytest.fixture
def bot(store):
    return store.create_bot(name="Ecobot", mission="Cuidar las plantas.", eye_style="daimon", shell_color="crema")


def call(tools: BotTools, name: str, args: dict) -> str:
    return asyncio.run(tools.call(name, args))


def test_el_creador_solo_puede_crear_y_un_bot_solo_editarse(store, bot):
    assert BotTools(store, CREATOR_THREAD).names() == ("crear_bot", *HISTORIAL, CALCULAR)
    assert BotTools(store, bot["id"]).names() == ("editar_bot", *HISTORIAL, CALCULAR)


# --- crear_bot --------------------------------------------------------------


def test_crear_deja_una_ficha_y_ningun_bot(store):
    tools = BotTools(store, CREATOR_THREAD)

    result = call(
        tools, "crear_bot", {"nombre": "Inbox Keeper", "mision": "Revisar el correo.", "personalidad": "Seco."}
    )

    drafts = store.list_drafts()
    assert [(d["name"], d["mission"], d["personality"]) for d in drafts] == [
        ("Inbox Keeper", "Revisar el correo.", "Seco.")
    ]
    assert store.list_bots(include_archived=True) == []
    assert tools.events == [{"type": "draft", "draft": drafts[0]}]
    assert "confirm" in result.lower()
    assert "Inbox Keeper" in result


@pytest.mark.parametrize(
    "args",
    [
        {"mision": "Revisar el correo."},
        {"nombre": "", "mision": "Revisar el correo."},
        {"nombre": "x" * 500, "mision": "Revisar el correo."},
        {"nombre": "Inbox Keeper"},
        {"nombre": 7, "mision": "Revisar el correo."},
    ],
)
def test_crear_con_datos_malos_devuelve_un_error_y_no_deja_ficha(store, args):
    tools = BotTools(store, CREATOR_THREAD)

    result = call(tools, "crear_bot", args)

    assert result.startswith("Error:")
    assert store.list_drafts(status=None) == []
    assert tools.events == []


# --- editar_bot -------------------------------------------------------------


def test_editar_cambia_el_aspecto_y_avisa(store, bot):
    tools = BotTools(store, bot["id"])

    result = call(tools, "editar_bot", {"carcasa": "rojo", "ojos": "ada"})

    updated = store.get_bot(bot["id"])
    assert (updated["shell_color"], updated["eye_style"]) == ("rojo", "ada")
    assert updated["name"] == "Ecobot"
    assert tools.events == [{"type": "bot", "bot": updated}]
    assert "rojo" in result and "ada" in result


def test_editar_cambia_nombre_mision_y_personalidad(store, bot):
    tools = BotTools(store, bot["id"])

    call(tools, "editar_bot", {"nombre": "Verdín", "mision": "Regar los jueves.", "personalidad": "Paciente."})

    updated = store.get_bot(bot["id"])
    assert (updated["name"], updated["mission"], updated["personality"]) == (
        "Verdín",
        "Regar los jueves.",
        "Paciente.",
    )


def test_un_bot_no_puede_cambiarse_el_modelo(store, bot):
    """El modelo decide si su charla y los recuerdos salen de la máquina: lo elige la persona."""
    result = call(BotTools(store, bot["id"]), "editar_bot", {"modelo": "cloud", "model": "cloud"})

    assert result.startswith("Error:")
    assert store.get_bot(bot["id"])["model"] == "local"


def test_un_color_inventado_se_rechaza_nombrando_los_que_hay(store, bot):
    tools = BotTools(store, bot["id"])

    result = call(tools, "editar_bot", {"carcasa": "verde"})

    assert result.startswith("Error:")
    assert all(color in result for color in SHELL_COLOR_IDS)
    assert store.get_bot(bot["id"]) == bot
    assert tools.events == []


def test_unos_ojos_inventados_se_rechazan_nombrando_los_que_hay(store, bot):
    result = call(BotTools(store, bot["id"]), "editar_bot", {"ojos": "robot"})

    assert result.startswith("Error:")
    assert all(eyes in result for eyes in EYE_STYLE_IDS)
    assert store.get_bot(bot["id"]) == bot


def test_un_color_con_mayusculas_o_espacios_se_entiende(store, bot):
    call(BotTools(store, bot["id"]), "editar_bot", {"carcasa": " Verde Auro "})

    assert store.get_bot(bot["id"])["shell_color"] == "verde-auro"


def test_editar_sin_nada_que_cambiar_es_un_error(store, bot):
    tools = BotTools(store, bot["id"])

    assert call(tools, "editar_bot", {}).startswith("Error:")
    assert call(tools, "editar_bot", {"color": "rojo"}).startswith("Error:")
    assert store.get_bot(bot["id"]) == bot


# --- despacho ---------------------------------------------------------------


def test_una_herramienta_ajena_al_hilo_no_se_ejecuta(store, bot):
    en_bot = BotTools(store, bot["id"])
    assert call(en_bot, "crear_bot", {"nombre": "Otro", "mision": "x"}).startswith("Error:")
    assert store.list_drafts(status=None) == []

    en_creador = BotTools(store, CREATOR_THREAD)
    assert call(en_creador, "editar_bot", {"carcasa": "rojo"}).startswith("Error:")
    assert call(en_creador, "borrar_todo", {}).startswith("Error:")


def test_los_contratos_publicados_usan_el_vocabulario_real():
    schemas = {s["function"]["name"]: s["function"] for s in openai_tool_schemas(("crear_bot", "editar_bot"))}

    assert schemas["crear_bot"]["parameters"]["required"] == ["nombre", "mision"]
    editar = schemas["editar_bot"]["parameters"]["properties"]
    assert tuple(editar["carcasa"]["enum"]) == SHELL_COLOR_IDS
    assert tuple(editar["ojos"]["enum"]) == EYE_STYLE_IDS
    assert set(editar) == {"nombre", "mision", "personalidad", "ojos", "carcasa"}


def test_las_fichas_pendientes_tienen_tope(store):
    """Un modelo en bucle no puede llenar la pantalla de fichas."""
    from daimon_host.bots.tools import MAX_PENDING_DRAFTS

    tools = BotTools(store, CREATOR_THREAD)
    for index in range(MAX_PENDING_DRAFTS):
        assert not call(tools, "crear_bot", {"nombre": f"Bot {index}", "mision": "Hacer algo útil."}).startswith(
            "Error:"
        )

    result = call(tools, "crear_bot", {"nombre": "Uno más", "mision": "Hacer algo útil."})

    assert result.startswith("Error:")
    assert len(store.list_drafts()) == MAX_PENDING_DRAFTS


def test_el_modelo_no_puede_cambiarle_la_cuenta_de_correo(store, bot):
    """La cuenta de correo la elige la persona: `editar_bot` no la toca aunque el modelo la pase."""
    store.update_bot(bot["id"], mail_account="ana@gmail.com")

    result = call(BotTools(store, bot["id"]), "editar_bot", {"nombre": "Nuevo", "mail_account": "luis@gmail.com"})

    assert result.startswith("Hecho")
    assert store.get_bot(bot["id"])["mail_account"] == "ana@gmail.com"
    assert store.get_bot(bot["id"])["name"] == "Nuevo"


def test_editar_solo_la_cuenta_no_cambia_nada(store, bot):
    result = call(BotTools(store, bot["id"]), "editar_bot", {"mail_account": "luis@gmail.com"})

    assert result.startswith("Error:")
    assert store.get_bot(bot["id"])["mail_account"] == ""
