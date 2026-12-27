"""16/12: «dejá sólo X en los tildados de aimlapi» reemplaza la lista entera.

Antes la herramienta sólo sumaba y sacaba: Daimon-O leía «dejá sólo X» como «sacá X», al revés de
lo pedido, y el pedido quedaba afuera del flujo. Ahora es una tercera operación, `dejar_solo`, en
la Charla, en el agente (Work y Editor) y en el flujo híbrido.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from daimon_host.agents.tool_schemas import _SCHEMAS
from daimon_host.model_choice import choose_models
from daimon_host.provider_connections import ProviderConnectionStore
from daimon_host.tools.choose_models import apply_plan, build_choose_models_tool, interpret_work_request

CATALOG = ["meta/muse-ember-1.1", "openai/gpt-6.3-astra", "x-ai/grok-4-5", "x-ai/grok-4-5-mini"]


@pytest.fixture()
def store(tmp_path: Path) -> ProviderConnectionStore:
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    created = store.create(
        provider="aimlapi",
        label="aimlapi",
        base_url="https://api.aimlapi.com/v1",
        default_model="openai/gpt-6.3-astra",
        api_key="k" * 20,
    )
    store.update_catalog(created["id"], CATALOG)
    store.set_chosen(created["id"], ["openai/gpt-6.3-astra", "x-ai/grok-4-5"])
    return store


def _chosen(store: ProviderConnectionStore) -> list[str]:
    return store.list()[0]["chosen_models"]


def test_dejar_solo_reemplaza_los_tildados_y_dice_que_saco(store) -> None:
    said = choose_models(store, conexion="aimlapi", agregar=[], quitar=[], dejar_solo=["muse ember"])

    assert _chosen(store) == ["meta/muse-ember-1.1"]
    assert (
        said
        == "Dejé en el selector de «aimlapi» sólo: meta/muse-ember-1.1 (saqué openai/gpt-6.3-astra, x-ai/grok-4-5)."
    )


def test_dejar_solo_un_modelo_que_ya_estaba_saca_los_demas(store) -> None:
    said = choose_models(store, conexion="aimlapi", agregar=[], quitar=[], dejar_solo=["gpt 6.3 astra"])

    assert _chosen(store) == ["openai/gpt-6.3-astra"]
    assert said == "Dejé en el selector de «aimlapi» sólo: openai/gpt-6.3-astra (saqué x-ai/grok-4-5)."


def test_con_un_nombre_ambiguo_no_se_toca_nada(store) -> None:
    """Reemplazar la lista con un nombre dudoso borraría lo que estaba: se pregunta antes."""
    said = choose_models(store, conexion="aimlapi", agregar=[], quitar=[], dejar_solo=["muse ember", "grok"])

    assert _chosen(store) == ["openai/gpt-6.3-astra", "x-ai/grok-4-5"]
    assert "«grok» puede ser x-ai/grok-4-5, x-ai/grok-4-5-mini: ¿cuál?" in said
    assert said.startswith("No cambié nada en «aimlapi»")


def test_la_charla_entiende_deja_solo(store) -> None:
    tool = build_choose_models_tool(store)

    result = tool.detect("dejá sólo el muse ember en los tildados de aimlapi")

    assert result is not None and result["ok"]
    assert _chosen(store) == ["meta/muse-ember-1.1"]


def test_el_agente_de_work_y_el_editor_tiene_dejar_solo() -> None:
    schema = _SCHEMAS["elegir_modelos"]
    assert schema["parameters"]["properties"]["dejar_solo"] == {"type": "array", "items": {"type": "string"}}
    assert "dejar_solo" in schema["description"]


def test_el_flujo_hibrido_le_pregunta_al_modelo_y_aplica_dejar_solo(store) -> None:
    asked: list[str] = []

    def modelo(system: str, text: str) -> str:
        asked.append(text)
        assert "dejar_solo" in system
        return json.dumps(
            {"es_del_selector": True, "conexion": "aimlapi", "agregar": [], "quitar": [], "dejar_solo": ["muse ember"]}
        )

    plan = interpret_work_request(store, "dejá sólo el muse ember en los tildados de aimlapi", ask=modelo)

    assert asked and plan is not None and plan["dejar_solo"] == ["muse ember"]
    assert apply_plan(store, plan).startswith("Dejé en el selector de «aimlapi» sólo")
    assert _chosen(store) == ["meta/muse-ember-1.1"]


def test_lo_que_el_modelo_inventa_no_se_aplica(store) -> None:
    """Optimus 16/12 (seguridad): lo que devuelve el modelo se cruza con el pedido antes de tildar."""
    pedido = "agregá muse ember de aimlapi al selector"

    def inventa(api: str, nombre: str):
        return lambda _s, _t: json.dumps(
            {"es_del_selector": True, "conexion": api, "agregar": [nombre], "quitar": [], "dejar_solo": []}
        )

    assert interpret_work_request(store, pedido, ask=inventa("aimlapi", "gpt 6.3 astra")) is None
    assert interpret_work_request(store, pedido, ask=inventa("openrouter", "muse ember")) is None
    assert interpret_work_request(store, pedido, ask=inventa("aimlapi", "muse ember")) is not None


def test_quiero_que_quede_solo_pasa_el_filtro(store) -> None:
    def modelo(_s: str, _t: str) -> str:
        return json.dumps(
            {"es_del_selector": True, "conexion": "aimlapi", "agregar": [], "quitar": [], "dejar_solo": ["muse ember"]}
        )

    plan = interpret_work_request(store, "quiero que en aimlapi quede sólo el muse ember", ask=modelo)

    assert plan is not None and plan["dejar_solo"] == ["muse ember"]


@pytest.mark.parametrize(
    ("pedido", "tildados"),
    [
        # «sólo» con sacar o sumar no es reemplazar (ocr, 16/12): «sacá sólo X» dejaba X y sacaba el resto.
        ("sacá sólo el grok 4.5 de los tildados de aimlapi", ["openai/gpt-6.3-astra"]),
        (
            "agregá sólo el muse ember a los tildados de aimlapi",
            ["meta/muse-ember-1.1", "openai/gpt-6.3-astra", "x-ai/grok-4-5"],
        ),
        ("dejá sólo el muse ember en los tildados de aimlapi", ["meta/muse-ember-1.1"]),
        ("que en los tildados de aimlapi quede únicamente el muse ember", ["meta/muse-ember-1.1"]),
    ],
)
def test_solo_es_reemplazar_solo_con_deja_o_que_quede(store, pedido: str, tildados: list[str]) -> None:
    build_choose_models_tool(store).detect(pedido)

    assert _chosen(store) == tildados


def test_dejame_no_es_un_pedido_del_selector(store) -> None:
    assert build_choose_models_tool(store).detect("dejame pensar qué modelo de aimlapi me conviene") is None


def test_un_plan_que_mezcla_dejar_solo_con_sumar_no_se_aplica_a_medias(store) -> None:
    def mezcla(_s: str, _t: str) -> str:
        return json.dumps(
            {
                "es_del_selector": True,
                "conexion": "aimlapi",
                "agregar": ["grok 4.5"],
                "quitar": [],
                "dejar_solo": ["muse ember"],
            }
        )

    assert interpret_work_request(store, "dejá sólo muse ember y sumá grok 4.5 en aimlapi", ask=mezcla) is None


@pytest.mark.parametrize(
    ("pedido", "esperado"),
    [
        ("sacá sólo el grok 4.5 de los modelos de aimlapi", {"quitar": ["grok 4.5"], "dejar_solo": []}),
        ("agregá sólo el muse ember a los modelos de aimlapi", {"agregar": ["muse ember"], "dejar_solo": []}),
    ],
)
def test_si_el_modelo_lee_reemplazar_donde_no_dice_deja_manda_el_verbo(store, pedido: str, esperado: dict) -> None:
    """Daimon-O real (16/12) ponía «sacá sólo X» en dejar_solo: dejaba X y sacaba todo lo demás."""

    def lee_mal(_s: str, _t: str) -> str:
        return json.dumps(
            {
                "es_del_selector": True,
                "conexion": "aimlapi",
                "agregar": [],
                "quitar": [],
                "dejar_solo": ["grok 4.5" if "grok" in pedido else "muse ember"],
            }
        )

    plan = interpret_work_request(store, pedido, ask=lee_mal)

    assert plan is not None
    assert {key: plan[key] for key in esperado} == esperado
