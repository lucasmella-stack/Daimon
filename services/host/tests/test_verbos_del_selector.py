"""16/12 (optimus): una sola lista de verbos para la Charla, el filtro de Work y el detector de respaldo.

Había tres que no coincidían: «eliminá X» o «metele X» pasaban el filtro de Work, pero si el modelo
local no contestaba, el detector de respaldo no los conocía y el pedido caía al agente.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from daimon_host.provider_connections import ProviderConnectionStore
from daimon_host.tools.choose_models import build_choose_models_tool, interpret_work_request


@pytest.fixture()
def store(tmp_path: Path) -> ProviderConnectionStore:
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    created = store.create(
        provider="aimlapi", label="aimlapi", base_url="https://x/v1", default_model="m", api_key="k" * 20
    )
    store.update_catalog(created["id"], ["meta/muse-ember-1.1", "x-ai/grok-4-5"])
    store.set_chosen(created["id"], ["x-ai/grok-4-5"])
    return store


def _caido(_system: str, _text: str) -> str:
    raise TimeoutError("el modelo local está ocupado")


@pytest.mark.parametrize(
    ("pedido", "clave", "nombre"),
    [
        ("eliminá el grok 4.5 de los tildados de aimlapi", "quitar", "grok 4.5"),
        ("borrá el grok 4.5 del selector de aimlapi", "quitar", "grok 4.5"),
        ("metele el muse ember al selector de aimlapi", "agregar", "muse ember"),
        ("poné el muse ember en el selector de aimlapi", "agregar", "muse ember"),
    ],
)
def test_con_el_modelo_caido_el_respaldo_entiende_los_mismos_verbos_que_el_filtro(store, pedido, clave, nombre) -> None:
    plan = interpret_work_request(store, pedido, ask=_caido)

    assert plan is not None and plan["via"] == "detector"
    assert plan[clave] == [nombre]


@pytest.mark.parametrize(
    "pedido",
    ["eliminá el grok 4.5 de los tildados de aimlapi", "metele el muse ember al selector de aimlapi"],
)
def test_la_charla_entiende_los_mismos_verbos(store, pedido: str) -> None:
    result = build_choose_models_tool(store).detect(pedido)

    assert result is not None and result["ok"], pedido


@pytest.mark.parametrize(
    "pedido",
    [
        "que agregues el muse ember de aimlapi al selector",
        "quitale el grok 4.5 al selector de aimlapi",
        "me pongas el muse ember en el selector de aimlapi",
        "sacame el grok 4.5 de los tildados de aimlapi",
    ],
)
def test_el_filtro_de_work_deja_pasar_otras_conjugaciones(store, pedido: str) -> None:
    """ocr, 16/12: al unificar, el filtro de Work había perdido conjugaciones que antes aceptaba."""
    from daimon_host.tools.choose_models import might_be_work_request

    assert might_be_work_request(store, pedido)


def test_meta_no_es_un_verbo(store) -> None:
    """«meta/muse-ember-1.1»: el verbo de sumar no se come el comienzo del nombre."""
    from daimon_host.model_choice import SELECTOR_VERB

    assert SELECTOR_VERB.search("el meta muse ember") is None
