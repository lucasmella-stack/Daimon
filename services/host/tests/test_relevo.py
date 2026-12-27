"""El relevo: si el modelo local no puede, la tarea pasa a otro modelo con lo que ya se hizo.

En el banco (8/11) Gemma saca 0,50 y DeepSeek Flash, con el mismo agente, resuelve 44 de 45. Lucas
quiere a Gemma primero y la nube sólo cuando hace falta. La señal es objetiva: la corrida falló, o
las pruebas del proyecto siguen fallando al terminar. Sin `relevo_ref` en la política, nada cambia.
"""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from daimon_host.agent_runtime import AgentTaskExecutor, model_agents
from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.agents.openai_agent import AgentOutcome
from daimon_host.agents.verify_env import VerifyEnvironment

LOCAL = AgentEndpoint(base_url="http://local.test/v1", model="gemma")
NUBE = AgentEndpoint(base_url="http://nube.test/v1", model="deepseek-flash")


class _Estado:
    local = None
    cloud_backend = None
    provider_connections = None
    vision_captioner = None


def _contexto(ws: Path, relevo: str | None) -> dict:
    policy = {"model_ref": "local", "max_steps": 6, "timeout_seconds": 120}
    if relevo:
        policy["relevo_ref"] = relevo
    return {
        "task": {"id": "t1", "title": "Tarea", "instructions": "Hacé la tarea", "agent_id": "native-coder"},
        "run": {"id": "r1", "objective": "Tarea", "workspace": str(ws), "policy": policy},
        "session": {"metadata": {}},
        "dependencies": [],
        "attachments": [],
        "is_terminal_node": False,
    }


@pytest.fixture
def entorno(tmp_path: Path, monkeypatch):
    """Un workspace, endpoints falsos por `model_ref` y un loop que anota a quién se llamó."""
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "off")
    ws = tmp_path / "ws"
    ws.mkdir()
    llamadas: list[dict] = []
    guion: list = []

    async def loop_falso(*, endpoint, prompt, run_budget, **_):
        llamadas.append({"endpoint": endpoint, "prompt": prompt, "run_budget": run_budget})
        paso = guion.pop(0)
        if isinstance(paso, Exception):
            raise paso
        return paso

    monkeypatch.setattr(model_agents, "_run_native_tool_loop", loop_falso)
    monkeypatch.setattr(
        model_agents,
        "_resolve_native_endpoint",
        lambda policy, _c, **_: NUBE if policy["model_ref"] == "cloud" else LOCAL,
    )
    monkeypatch.setattr("daimon_host.agent_runtime.cli_agents._workspace_for_context", lambda context: ws)
    verificar = {"comandos": ("true",)}

    async def preparar(workspace, timeout_s):
        return VerifyEnvironment(ready=True, verify_commands=verificar["comandos"])

    monkeypatch.setattr(model_agents, "prepare_test_environment", preparar)
    return ws, llamadas, guion, verificar


def _correr(ws: Path, relevo: str | None):
    return asyncio.run(AgentTaskExecutor(_Estado())._run_native_coder(_contexto(ws, relevo)))


def test_sin_relevo_todo_sigue_igual(entorno):
    ws, llamadas, guion, verificar = entorno
    verificar["comandos"] = ("false",)
    guion.append(AgentOutcome(output="listo", model_id="gemma"))
    resultado = _correr(ws, None)
    assert len(llamadas) == 1 and resultado.output == "listo"
    assert "relevo" not in resultado.metadata


def test_sin_relevo_un_fallo_sigue_siendo_fallo(entorno):
    ws, _, guion, _ = entorno
    guion.append(RuntimeError("el agente agotó 6 pasos"))
    with pytest.raises(RuntimeError, match="agotó"):
        _correr(ws, None)


def test_si_las_pruebas_pasan_no_hay_relevo(entorno):
    ws, llamadas, guion, _ = entorno
    guion.append(AgentOutcome(output="listo", model_id="gemma"))
    resultado = _correr(ws, "cloud")
    assert len(llamadas) == 1
    assert resultado.metadata["relevo"] == {"hizo_falta": False}


def test_si_las_pruebas_fallan_releva_la_nube_con_la_evidencia(entorno):
    ws, llamadas, guion, verificar = entorno
    verificar["comandos"] = ("false",)
    guion.append(AgentOutcome(output="hice X", model_id="gemma", prompt_tokens=100, completion_tokens=10))
    guion.append(AgentOutcome(output="arreglé X", model_id="deepseek-flash", prompt_tokens=50, completion_tokens=5))
    resultado = _correr(ws, "cloud")
    assert [c["endpoint"] for c in llamadas] == [LOCAL, NUBE]
    relevo = llamadas[1]["prompt"]
    assert "hice X" in relevo and "exit=1" in relevo
    assert resultado.output == "arreglé X" and resultado.model_id == "deepseek-flash"
    assert resultado.prompt_tokens == 150 and resultado.completion_tokens == 15
    assert resultado.metadata["relevo"]["hizo_falta"] is True
    assert resultado.metadata["relevo"]["motivo"] == "las pruebas fallan"
    assert resultado.metadata["relevo"]["model_ref"] == "cloud"


def test_si_la_corrida_local_falla_releva_con_el_motivo(entorno):
    ws, llamadas, guion, _ = entorno
    guion.append(RuntimeError("el agente agotó 6 pasos sin terminar"))
    guion.append(AgentOutcome(output="terminé", model_id="deepseek-flash"))
    resultado = _correr(ws, "cloud")
    assert [c["endpoint"] for c in llamadas] == [LOCAL, NUBE]
    assert "agotó 6 pasos" in llamadas[1]["prompt"]
    assert resultado.metadata["relevo"]["motivo"].startswith("falló")


def test_el_relevo_usa_lo_que_queda_del_tiempo(entorno):
    ws, llamadas, guion, verificar = entorno
    verificar["comandos"] = ("false",)
    guion.append(AgentOutcome(output="hice X", model_id="gemma"))
    guion.append(AgentOutcome(output="ok", model_id="deepseek-flash"))
    _correr(ws, "cloud")
    assert llamadas[1]["run_budget"] <= llamadas[0]["run_budget"]


def test_el_revisor_no_tiene_relevo(entorno):
    ws, llamadas, guion, verificar = entorno
    verificar["comandos"] = ("false",)
    guion.append(AgentOutcome(output="revisé", model_id="gemma"))
    resultado = asyncio.run(AgentTaskExecutor(_Estado())._run_native_reviewer(_contexto(ws, "cloud")))
    assert len(llamadas) == 1 and "relevo" not in resultado.metadata


def test_el_agente_y_su_relevo_piden_pensar(entorno, monkeypatch):
    """Los dos corren el loop con herramientas; que el modelo piense de verdad lo decide el resolutor."""
    ws, _, guion, verificar = entorno
    verificar["comandos"] = ("false",)
    pedidos: list[tuple[str, dict]] = []

    def resolver(policy, _c, **kw):
        pedidos.append((policy["model_ref"], kw))
        return NUBE if policy["model_ref"] == "cloud" else LOCAL

    monkeypatch.setattr(model_agents, "_resolve_native_endpoint", resolver)
    guion.append(AgentOutcome(output="hice X", model_id="gemma"))
    guion.append(AgentOutcome(output="arreglé X", model_id="deepseek-flash"))

    _correr(ws, "cloud")

    assert pedidos == [("local", {"think": True}), ("cloud", {"think": True})]
