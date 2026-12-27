"""16/12: elegir los modelos del selector pidiéndoselo a Daimon (Charla, Editor y Work)."""

from __future__ import annotations

from pathlib import Path

import pytest

from daimon_host.model_choice import choose_models, match_model, phrases_from_request
from daimon_host.provider_connections import ProviderConnectionStore

CATALOG = [
    "alibaba/qwen3.8-flash-next",
    "alibaba/qwen3.8-flash",
    "meta/muse-ember-1.1",
    "deepseek/deepseek-v4.1-flash-1214",
    "aimlapi/deepseek-v4.1-flash-1214-uncensored",
    "openai/gpt-6.3-astra",
]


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
    return store


def _chosen(store: ProviderConnectionStore) -> list[str]:
    return store.list()[0]["chosen_models"]


def test_un_nombre_aproximado_encuentra_el_modelo() -> None:
    assert match_model(CATALOG, "muse ember") == ["meta/muse-ember-1.1"]
    assert match_model(CATALOG, "gpt 6.3 astra") == ["openai/gpt-6.3-astra"]


def test_el_nombre_exacto_gana_aunque_otro_lo_contenga() -> None:
    # «qwen3.8 flash» está adentro de «qwen3.8-flash-next»: el exacto no es ambiguo.
    assert match_model(CATALOG, "qwen3.8-flash") == ["alibaba/qwen3.8-flash"]


def test_ambiguo_devuelve_los_candidatos() -> None:
    assert set(match_model(CATALOG, "deepseek v4.1 flash")) == {
        "deepseek/deepseek-v4.1-flash-1214",
        "aimlapi/deepseek-v4.1-flash-1214-uncensored",
    }


def test_suma_y_saca_y_dice_lo_que_hizo(store: ProviderConnectionStore) -> None:
    said = choose_models(store, conexion="aimlapi", agregar=["muse ember", "qwen3.8 flash next"], quitar=[])
    assert _chosen(store) == ["alibaba/qwen3.8-flash-next", "meta/muse-ember-1.1"]
    assert "muse-ember-1.1" in said and "qwen3.8-flash-next" in said

    choose_models(store, conexion="aimlapi", agregar=[], quitar=["muse ember"])
    assert _chosen(store) == ["alibaba/qwen3.8-flash-next"]


def test_ambiguo_no_toca_ese_y_pregunta_cual(store: ProviderConnectionStore) -> None:
    said = choose_models(store, conexion="aimlapi", agregar=["deepseek v4.1 flash", "muse ember"], quitar=[])
    assert _chosen(store) == ["meta/muse-ember-1.1"]
    assert "deepseek/deepseek-v4.1-flash-1214" in said and "cuál" in said


def test_sin_pedir_nada_cuenta_los_tildados(store: ProviderConnectionStore) -> None:
    choose_models(store, conexion="aimlapi", agregar=["muse ember"], quitar=[])
    said = choose_models(store, conexion="", agregar=[], quitar=[])
    assert "muse-ember-1.1" in said and "6 modelos" in said


def test_una_conexion_que_no_existe_lo_dice(store: ProviderConnectionStore) -> None:
    said = choose_models(store, conexion="groq", agregar=["llama"], quitar=[])
    assert said.startswith("error:") and "aimlapi" in said


@pytest.mark.parametrize(
    ("text", "add", "remove"),
    [
        ("agregá qwen3.8 flash y muse ember de aimlapi al selector", ["qwen3.8 flash", "muse ember"], []),
        ("sacá muse ember del selector de aimlapi", [], ["muse ember"]),
        ("tildá gpt 6.3 astra, muse ember en los modelos de aimlapi", ["gpt 6.3 astra", "muse ember"], []),
        ("¿qué modelos tengo tildados en aimlapi?", [], []),
    ],
)
def test_frases_de_un_pedido_en_la_charla(text: str, add: list[str], remove: list[str]) -> None:
    assert phrases_from_request(text, connection_names=["aimlapi"]) == (add, remove)


def test_los_numeros_van_enteros_y_las_palabras_en_orden() -> None:
    catalog = [
        "x-ai/grok-4-5",
        "google/gemini-3-pro-image",
        "google/gemini-3.1-pro-preview",
        "alibaba/qwen3.8-flash-next",
    ]
    # Con el catálogo real de AI/ML (776), «grok 5» tomaba grok-4-5 y «gemini 3 pro» el 3.1.
    assert match_model(catalog, "grok 5") == []
    assert match_model(catalog, "gemini 3 pro") == ["google/gemini-3-pro-image"]
    assert match_model(catalog, "qwen 3.8 flash") == ["alibaba/qwen3.8-flash-next"]
    # 4.5 y 4-5 son el mismo número escrito de dos maneras.
    assert match_model(catalog, "grok 4.5") == ["x-ai/grok-4-5"]
