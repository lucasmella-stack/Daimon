"""La caja de Código del teléfono: modelos y adjuntos."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any, cast

from daimon_host.agent_context import AgentContextStore
from daimon_host.agent_runtime import AgentTaskExecutor
from daimon_host.agent_runtime._base import AgentExecutionResult
from daimon_host.app_state import AppState
from daimon_host.phone.code_models import code_catalog
from daimon_host.provider_connections import ProviderConnectionStore


def test_el_agente_recibe_los_adjuntos_de_la_sesion_y_los_del_pedido_que_sigue(tmp_path) -> None:
    context_store = AgentContextStore(tmp_path / "context")
    primero = context_store.put(filename="a.txt", content_type="text/plain", data=b"uno", tenant_id="personal")
    segundo = context_store.put(filename="b.txt", content_type="text/plain", data=b"dos", tenant_id="personal")
    seen: list[list[str]] = []

    async def handler(context: dict[str, Any]) -> AgentExecutionResult:
        seen.append([item["name"] for item in context["attachments"]])
        return AgentExecutionResult(output="ok", model_id="prueba")

    executor = AgentTaskExecutor(
        cast(AppState, SimpleNamespace(local=None, cloud_backend=None)),
        handlers={"prueba": handler},
        recall=lambda _query: [],
        context_store=context_store,
    )
    context = {
        "task": {"id": "", "agent_id": "prueba"},
        "session": {"metadata": {"attachment_ids": [primero["id"]]}},
        # El mismo del primero repetido no se duplica.
        "run": {"tenant_id": "personal", "policy": {"attachment_ids": [segundo["id"], primero["id"]]}},
    }
    asyncio.run(executor.execute(context))

    assert seen == [["a.txt", "b.txt"]]


def test_la_lista_de_modelos_de_codigo_trae_local_y_las_conexiones_con_clave(tmp_path) -> None:
    connections = ProviderConnectionStore(config_path=tmp_path / "host.json")
    con_clave = connections.create(
        provider="deepseek", label="DeepSeek", base_url=None, default_model="deepseek-flash", api_key="sk-prueba"
    )
    connections.create(provider="openrouter", label="Sin clave", base_url=None, default_model="algo", api_key=None)

    catalog = code_catalog("daimon-o", connections)

    assert catalog["local"]["ref"] == "local" and catalog["team"] == "team"
    refs = [model["ref"] for model in catalog["cloud"]]
    assert refs == [f"connection:{con_clave['id']}/deepseek-flash"]
    assert "sk-prueba" not in str(catalog)


def test_sin_conexiones_queda_el_local_y_el_equipo() -> None:
    catalog = code_catalog("daimon-o", None)
    assert catalog["cloud"] == [] and catalog["cloud_default"] is None


def test_el_catalogo_de_codigo_marca_los_gratis_de_cada_conexion(tmp_path) -> None:
    connections = ProviderConnectionStore(config_path=tmp_path / "host.json")
    creada = connections.create(
        provider="openrouter", label="OpenRouter", base_url=None, default_model="openrouter/free", api_key="sk-prueba"
    )
    connections.update_catalog(
        creada["id"], ["a/pago", "b/gratis:free", "openrouter/free"], free=["b/gratis:free", "openrouter/free"]
    )

    catalog = code_catalog("daimon-o", connections)

    assert {m["model"]: m.get("free", False) for m in catalog["cloud"]} == {
        "openrouter/free": True,
        "a/pago": False,
        "b/gratis:free": True,
    }
