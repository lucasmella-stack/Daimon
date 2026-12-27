"""20/12: «por lo demás se usa el modelo seleccionado». La compu miraba siempre con la vista."""

from __future__ import annotations

from typing import Any

import pytest

from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.hablationx import manager as manager_mod
from daimon_host.hablationx.manager import HablationxManager
from daimon_host.hablationx.routes import SessionCreate
from daimon_host.hablationx.session import SessionConfig

ELEGIDO = AgentEndpoint(base_url="https://otra.test/v1", model="kimi-k2", api_key="k")
VISTA = AgentEndpoint(base_url="http://127.0.0.1:8005/v1", model="daimon-charla")
LOCAL = AgentEndpoint(base_url="http://127.0.0.1:8000/v1", model="local")


@pytest.fixture
def endpoints(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    asked: list[str] = []

    def resolve(ref: str, **_kw: Any) -> AgentEndpoint:
        asked.append(ref)
        if ref == "local":
            return LOCAL
        if ref == "connection:groq/kimi-k2":
            return ELEGIDO
        raise ValueError("no existe")

    monkeypatch.setattr(manager_mod, "resolve_agent_endpoint", resolve)
    monkeypatch.setattr(manager_mod, "resolve_vision_endpoint", lambda _c=None: VISTA)
    return asked


def _model(config: SessionConfig) -> Any:
    return HablationxManager(connections=object())._default_model(config)


def test_el_modelo_elegido_mira_la_pantalla(endpoints: list[str]) -> None:
    assert _model(SessionConfig(model_ref="connection:groq/kimi-k2")).endpoint is ELEGIDO


def test_con_el_local_elegido_mira_el_local(endpoints: list[str]) -> None:
    assert _model(SessionConfig(model_ref="local")).endpoint is LOCAL


def test_sin_modelo_elegido_sigue_la_vista(endpoints: list[str]) -> None:
    assert _model(SessionConfig()).endpoint is VISTA


def test_un_elegido_que_no_existe_cae_a_la_vista(endpoints: list[str]) -> None:
    assert _model(SessionConfig(model_ref="connection:nadie/x")).endpoint is VISTA


def test_el_pedido_trae_el_modelo() -> None:
    assert SessionCreate(model="connection:groq/kimi-k2").model == "connection:groq/kimi-k2"
