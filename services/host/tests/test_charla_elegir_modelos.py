"""16/12: «agregá muse ember de aimlapi al selector» desde la Charla tilda el modelo."""

from __future__ import annotations

from pathlib import Path

import pytest

from daimon_host.backends import ChatMessage
from daimon_host.chat_pipeline import _run_matching_tool
from daimon_host.provider_connections import ProviderConnectionStore
from daimon_host.tools import ToolRegistry
from daimon_host.tools.choose_models import build_choose_models_tool

CATALOG = ["alibaba/qwen3.8-flash-next", "meta/muse-ember-1.1", "openai/gpt-6.3-astra"]


class _State:
    def __init__(self, tools: ToolRegistry) -> None:
        self.tools = tools


@pytest.fixture()
def charla(tmp_path: Path) -> tuple[ToolRegistry, ProviderConnectionStore]:
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    created = store.create(
        provider="aimlapi",
        label="aimlapi",
        base_url="https://api.aimlapi.com/v1",
        default_model="openai/gpt-6.3-astra",
        api_key="k" * 20,
    )
    store.update_catalog(created["id"], CATALOG)
    registry = ToolRegistry()
    registry.register(build_choose_models_tool(store))
    return registry, store


def _turn(registry: ToolRegistry, text: str):
    return _run_matching_tool(_State(registry), [ChatMessage(role="user", content=text)])  # type: ignore[arg-type]


def test_la_charla_tilda_lo_que_se_le_pide(charla) -> None:
    registry, store = charla
    messages, trace = _turn(registry, "agregá muse ember y qwen3.8 flash next de aimlapi al selector")
    assert trace and trace[0]["tool"] == "elegir_modelos"
    assert store.list()[0]["chosen_models"] == ["alibaba/qwen3.8-flash-next", "meta/muse-ember-1.1"]
    assert "muse-ember-1.1" in messages[0].content


def test_sin_nombrar_la_api_usa_la_activa_si_dice_selector(charla) -> None:
    registry, store = charla
    _messages, trace = _turn(registry, "agregá muse ember al selector")
    assert trace and store.list()[0]["chosen_models"] == ["meta/muse-ember-1.1"]


def test_la_charla_saca_un_modelo(charla) -> None:
    registry, store = charla
    _turn(registry, "agregá muse ember de aimlapi al selector")
    _turn(registry, "sacá muse ember del selector de aimlapi")
    assert store.list()[0]["chosen_models"] == []


@pytest.mark.parametrize(
    "text",
    [
        "contame qué es aimlapi",
        "agregá leche a la lista del súper",
        "conectate a aimlapi, la clave está en Documentos",
        "sacá la basura",
        "agregá un modelo de usuario a mi código",
        "sacá el modelo viejo de la base de datos",
    ],
)
def test_la_charla_normal_no_toca_el_selector(charla, text: str) -> None:
    registry, store = charla
    _messages, trace = _turn(registry, text)
    assert trace is None
    assert store.list()[0]["chosen_models"] == []
