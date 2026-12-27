"""Una tarea del Equipo que usa la computadora la hace Hablationx sin nadie mirando."""

from __future__ import annotations

import asyncio

from daimon_host.hablationx.follow import EXPIRED_TEXT, NO_ONE_TO_ASK, run_unattended
from tests.test_computer_runs import FakeManager

WORK = [
    {"kind": "state", "state": "thinking"},
    {"kind": "said", "text": "Abro el navegador."},
    {"kind": "action.start", "tool": "say", "description": "Decir: Abro el navegador."},
    {"kind": "action.start", "tool": "click", "description": "Clic en Firefox"},
    {"kind": "action.start", "tool": "done", "description": "Terminar: Abrí el navegador."},
    {"kind": "done", "text": "Abrí el navegador."},
]


def test_cuenta_lo_que_hizo_y_cierra_la_sesión():
    manager = FakeManager(WORK)

    result = asyncio.run(run_unattended(manager, "abrí el navegador", level="confirm_each", max_turns=6))

    assert result == {
        "goal": "abrí el navegador",
        "status": "done",
        "answer": "Abrí el navegador.",
        "steps": ["Abro el navegador.", "Clic en Firefox"],
    }
    assert manager.bodies[0].level == "confirm_each" and manager.bodies[0].max_turns == 6
    assert manager.sessions[0].stopped


def test_lo_sensible_se_contesta_que_no_porque_nadie_mira():
    manager = FakeManager(
        [{"kind": "state", "state": "acting"}, {"kind": "confirm", "id": "c1", "description": "Toco «Pagar»"}]
    )

    result = asyncio.run(run_unattended(manager, "pagá"))

    assert manager.sessions[0].answers == [(False, "c1")]
    assert result["steps"][0] == f"Pidió permiso: Toco «Pagar». {NO_ONE_TO_ASK}"
    assert result["answer"] == "No lo hice."


def test_si_no_termina_se_corta_y_la_sesión_no_queda_abierta(monkeypatch):
    manager = FakeManager([{"kind": "state", "state": "thinking"}])

    # El límite de afuera es para que, si el corte por tiempo se rompe, la prueba falle en vez de colgar.
    result = asyncio.run(asyncio.wait_for(run_unattended(manager, "algo eterno", timeout_s=0.3), 3))

    assert result["status"] == "timeout"
    assert manager.sessions[0].stopped


def test_el_equipo_usa_hablationx_con_el_nivel_elegido(monkeypatch):
    from daimon_host.agent_runtime import AgentTaskExecutor
    from daimon_host.hablationx import manager as manager_mod

    fake = FakeManager(WORK)
    monkeypatch.setattr(manager_mod, "_shared", fake)

    class State:
        local = cloud_backend = provider_connections = vision_captioner = None

    def context(policy):
        return {
            "task": {
                "id": "t",
                "title": "abrí el navegador",
                "instructions": "abrí el navegador",
                "agent_id": "computer",
            },
            "run": {"id": "r", "policy": policy},
        }

    result = asyncio.run(AgentTaskExecutor(State())._run_computer(context({})))
    assert fake.bodies[-1].level == "plan_then_act"
    assert "Abrí el navegador." in result.output
    assert result.metadata == {"capability": "computer:control"}

    asyncio.run(AgentTaskExecutor(State())._run_computer(context({"act_level": "act_silently", "max_steps": 40})))
    assert fake.bodies[-1].level == "act_silently"
    assert fake.bodies[-1].max_turns == 15


def test_si_lo_cortan_no_cuenta_como_hecho():
    # Cortaste con el mouse: la tarea no se hizo, aunque la sesión haya cerrado prolija.
    manager = FakeManager([{"kind": "state", "state": "acting"}, {"kind": "session.closed", "reason": "user"}])

    result = asyncio.run(asyncio.wait_for(run_unattended(manager, "abrí el navegador"), 3))

    assert result["status"] == "stopped"
    assert result["answer"] == "Cortaste vos: paré."


def test_el_equipo_marca_fallada_la_tarea_que_no_terminó(monkeypatch):
    import pytest

    from daimon_host.agent_runtime import AgentTaskExecutor
    from daimon_host.hablationx import manager as manager_mod

    monkeypatch.setattr(
        manager_mod,
        "_shared",
        FakeManager([{"kind": "state", "state": "acting"}, {"kind": "session.closed", "reason": "user"}]),
    )

    class State:
        local = cloud_backend = provider_connections = vision_captioner = None

    context = {
        "task": {"id": "t", "title": "abrí el navegador", "instructions": "abrí el navegador", "agent_id": "computer"},
        "run": {"id": "r", "policy": {}},
    }
    with pytest.raises(RuntimeError, match="Cortaste vos"):
        asyncio.run(asyncio.wait_for(AgentTaskExecutor(State())._run_computer(context), 3))


def test_si_llega_al_tope_de_pasos_no_cuenta_como_hecho():
    manager = FakeManager(
        [
            {"kind": "state", "state": "acting"},
            {"kind": "said", "text": "Sigo buscando."},
            {"kind": "limit", "text": "Llegué al tope de 4 turnos."},
            {"kind": "state", "state": "listening"},
        ]
    )

    result = asyncio.run(asyncio.wait_for(run_unattended(manager, "buscá algo"), 3))

    assert result["status"] == "stopped"
    assert result["answer"] == "Llegué al tope de 4 turnos."


def test_si_nadie_contesta_a_tiempo_lo_cuenta():
    manager = FakeManager(
        [
            {"kind": "state", "state": "acting"},
            {"kind": "confirm.expired", "id": "c1"},
            {"kind": "done", "text": "No lo hice."},
        ]
    )

    result = asyncio.run(asyncio.wait_for(run_unattended(manager, "pagá"), 3))

    assert result["steps"] == [EXPIRED_TEXT]
