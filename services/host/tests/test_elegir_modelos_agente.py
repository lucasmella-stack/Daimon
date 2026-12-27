"""16/12: los agentes del Editor y de Work eligen los modelos del selector con `elegir_modelos`."""

from __future__ import annotations

import asyncio
from pathlib import Path

from daimon_host.agent_runtime.model_agents import _choose_models_tool
from daimon_host.agents.tool_schemas import openai_tool_schemas
from daimon_host.agents.workspace_tools import WorkspaceTools
from daimon_host.provider_connections import ProviderConnectionStore


def _store(tmp_path: Path) -> ProviderConnectionStore:
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    created = store.create(
        provider="aimlapi",
        label="aimlapi",
        base_url="https://api.aimlapi.com/v1",
        default_model="openai/gpt-6.3-astra",
        api_key="k" * 20,
    )
    store.update_catalog(created["id"], ["meta/muse-ember-1.1", "openai/gpt-6.3-astra"])
    return store


def test_el_agente_la_ve_solo_si_el_host_la_cableo_y_tambien_cuando_solo_lee(tmp_path: Path) -> None:
    assert "elegir_modelos" not in WorkspaceTools(root=tmp_path, allow_writes=True).names()
    # Work en una carpeta personal siempre consulta: igual tiene que poder elegir modelos.
    tools = WorkspaceTools(root=tmp_path, allow_writes=False, choose_models=_choose_models_tool(_store(tmp_path)))
    assert "elegir_modelos" in tools.names()
    assert "elegir_modelos" in tools.line()
    assert "elegir_modelos" in [s["function"]["name"] for s in openai_tool_schemas(tools.names())]


def test_el_agente_tilda_y_le_cuentan_como_quedo(tmp_path: Path) -> None:
    store = _store(tmp_path)
    tools = WorkspaceTools(root=tmp_path, allow_writes=False, choose_models=_choose_models_tool(store))
    said = asyncio.run(tools.call("elegir_modelos", {"conexion": "aimlapi", "agregar": ["muse ember"]}))
    assert "muse-ember-1.1" in said
    assert store.list()[0]["chosen_models"] == ["meta/muse-ember-1.1"]
