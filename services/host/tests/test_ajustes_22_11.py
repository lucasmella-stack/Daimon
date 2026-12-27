"""Lo que Lucas vio en la app el 22/11: «hola» leía el repo, los pasos repetían el mismo archivo y
el Resumen decía «sin dato» con la tarea andando."""

from __future__ import annotations

from daimon_host.agent_kernel import progress
from daimon_host.agent_kernel.presets import CLAUDE_ANSWER_AGENT, TALK_AGENT, _coding_team_tasks
from daimon_host.agent_runtime.prompts import _PERSONAS
from daimon_host.agents.step_text import done_text, step_text
from daimon_host.coding_workflow import CodingRunCreate, _short_path


def test_un_saludo_lo_contesta_el_modelo_sin_leer_el_repo() -> None:
    tasks = _coding_team_tasks("hola", "native-coder", run_mode="talk")

    assert [task.agent_id for task in tasks] == [TALK_AGENT]
    assert tasks[0].write_scopes == []
    assert "repositorio" not in tasks[0].instructions
    assert TALK_AGENT in _PERSONAS


def test_una_consulta_sigue_leyendo_el_repo() -> None:
    tasks = _coding_team_tasks("¿qué hace main.py?", "native-coder", run_mode="ask")

    assert [task.agent_id for task in tasks] == ["native-researcher"]


def test_con_claude_elegido_la_charla_y_las_consultas_las_contesta_claude_sin_poder_escribir() -> None:
    """Lucas, 30/11: con Claude elegido escribió «hola» y «¿por?»; contestó el modelo de abajo, que
    salió a leer el repositorio sin saber de qué hablaban. Elegir a Claude sólo cambiaba quién escribía."""
    from daimon_host.agent_runtime.worker import _PRIVILEGED_ACTIONS

    for mode in ("talk", "ask"):
        tasks = _coding_team_tasks("¿por?", "claude-code", run_mode=mode)
        assert [task.agent_id for task in tasks] == [CLAUDE_ANSWER_AGENT], mode
        assert tasks[0].write_scopes == []
    # Contestar no pide permiso para escribir ni deja un diff que guardar.
    assert CLAUDE_ANSWER_AGENT not in _PRIVILEGED_ACTIONS and "claude-code" in _PRIVILEGED_ACTIONS
    # Con otro escritor todo sigue igual.
    assert _coding_team_tasks("hola", "codex", run_mode="talk")[0].agent_id == TALK_AGENT
    assert _coding_team_tasks("¿por?", "codex", run_mode="ask")[0].agent_id == "native-researcher"


def test_con_claude_elegido_un_pedido_es_un_solo_turno_suyo() -> None:
    """«tomá contexto de misMEM» pasó por investigar y diseñar con otro modelo, Claude
    en el medio, y lo que se leyó al final fue el cierre de ese otro modelo, sobre otra cosa."""
    tasks = _coding_team_tasks("tomá contexto de misMEM", "claude-code")

    assert [(task.client_id, task.agent_id) for task in tasks] == [("implementation", "claude-code")]
    assert tasks[0].write_scopes == ["workspace"] and tasks[0].depends_on == []
    assert "tomá contexto de misMEM" in tasks[0].instructions
    # Tampoco con la revisión de Qwen prendida en Ajustes: es su turno, no un equipo.
    assert len(_coding_team_tasks("x", "claude-code", qwen_review=True)) == 1
    # En modo Plan sigue habiendo un plan que aprobar antes de escribir, y también lo arma él
    # (1/12: lo armaba el modelo local y cerraba otro; cinco tareas y 197 s para dos líneas).
    plan = _coding_team_tasks("agregá descuento()", "claude-code", run_mode="plan")
    assert [(t.client_id, t.agent_id, t.depends_on, t.write_scopes) for t in plan] == [
        ("design", CLAUDE_ANSWER_AGENT, [], []),
        ("implementation", "claude-code", ["design"], ["workspace"]),
    ]
    assert "no cambies nada" in plan[0].instructions and "agregá descuento()" in plan[1].instructions
    # Otro escritor conserva al planificador de Daimon.
    assert "native-planner" in [t.agent_id for t in _coding_team_tasks("x", "codex", run_mode="plan")]
    # Otro escritor de consola conserva su equipo.
    assert len(_coding_team_tasks("x", "codex")) == 5


def test_el_plan_que_arma_claude_es_el_que_se_le_muestra_a_la_persona_para_aprobar() -> None:
    from daimon_host.agent_runtime.worker import _plan_from

    own = [{"agent_id": CLAUDE_ANSWER_AGENT, "result": {"output": "1. Editar precios.py"}}]
    assert _plan_from(own) == "1. Editar precios.py"
    assert _plan_from([{"agent_id": "native-planner", "result": {"output": "plan de Daimon"}}]) == "plan de Daimon"
    assert _plan_from([{"agent_id": "researcher", "result": {"output": "hallazgos"}}]) == ""


def test_un_saludo_no_va_por_la_via_corta_de_programar() -> None:
    request = CodingRunCreate(objective="hola", workspace="repos/demo", run_mode="talk", idempotency_key="saludo-1")

    assert _short_path(request, "native-coder", "local", as_team=False) is False


def test_el_paso_dice_que_tramo_leyo() -> None:
    assert done_text("file_read", {"path": "tests/test_api.py"}) == "Leí tests/test_api.py"
    assert done_text("file_read", {"path": "a.py", "start_line": 1}) == "Leí a.py"
    assert done_text("file_read", {"path": "a.py", "start_line": 231}) == "Leí a.py, desde la línea 231"
    assert done_text("file_read", {"path": "a.py", "start_line": 10, "end_line": 40}) == "Leí a.py, líneas 10–40"
    assert done_text("file_read", {"path": "a.py", "end_line": 40}) == "Leí a.py, hasta la línea 40"
    assert step_text("file_read", {"path": "a.py", "start_line": "231"}) == "Leyendo a.py, desde la línea 231"
    # Lo que no es un número no rompe el renglón.
    assert done_text("file_read", {"path": "a.py", "start_line": "abc"}) == "Leí a.py"


def test_el_uso_de_la_ventana_se_ve_con_la_tarea_andando() -> None:
    progress.clear("t-uso")
    progress.usage("t-uso", 900, 32768)
    assert progress.get("t-uso") is None  # sin tarea en marcha no se guarda nada

    progress.report("t-uso", "Pensando el siguiente paso…")
    assert "context" not in progress.get("t-uso")
    progress.usage("t-uso", 11187, 32768)
    progress.usage("t-uso", 0, 32768)  # una vuelta sin dato no pisa el último
    assert progress.get("t-uso")["context"] == {"used": 11187, "window": 32768}
    progress.usage("t-uso", 12000, None)
    assert progress.get("t-uso")["context"] == {"used": 12000, "window": None}

    progress.clear("t-uso")
    assert progress.get("t-uso") is None


def test_quien_contesta_un_saludo_recibe_solo_el_saludo() -> None:
    from daimon_host.agent_runtime.model_agents import _one_turn_prompt

    previous = [{"objective": "informe", "status": "completed", "answer": "un informe largo"}]
    run = {"id": "r1", "objective": "hola", "policy": {"previous_turns": previous}}
    saludo = {
        "task": {"agent_id": "talk", "title": "Responder", "instructions": "La persona escribió: hola"},
        "run": run,
    }
    cierre = {"task": {"agent_id": "coordinator", "title": "Cerrar", "instructions": "Cerrá"}, "run": run}

    assert _one_turn_prompt(saludo) == "hola"
    # Los demás agentes de un turno siguen recibiendo el contrato entero.
    assert "informe" in _one_turn_prompt(cierre)
    assert "Cerrá" in _one_turn_prompt(cierre)


def test_quien_contesta_charla_recibe_el_hilo_como_conversacion() -> None:
    """1/12: «¿por?» después de una respuesta salía a leer el repo. Ahora va como charla, y
    para contestarla hace falta lo conversado: va como turnos de verdad (persona / Daimon), no como
    un contrato pegado al mensaje, que era lo que confundía al modelo chico."""
    from daimon_host.agent_runtime.model_agents import _talk_messages

    previous = [
        {"objective": "¿conviene sqlite?", "status": "completed", "answer": "Sí, por el tamaño."},
        {"objective": "un pedido que falló", "status": "failed", "answer": ""},
    ]
    run = {"id": "r1", "objective": "¿por?", "policy": {"previous_turns": previous}}
    context = {"task": {"agent_id": "talk", "title": "Responder", "instructions": "x"}, "run": run}

    messages = _talk_messages(context, "Sos Daimon.")
    assert [(m.role, m.content) for m in messages] == [
        ("system", "Sos Daimon."),
        ("user", "¿conviene sqlite?"),
        ("assistant", "Sí, por el tamaño."),
        # Un pedido sin respuesta no deja un turno a medias: dos mensajes seguidos de la persona
        # rompen la plantilla de algunos modelos locales.
        ("user", "¿por?"),
    ]
    # Sin nada antes, sólo el mensaje.
    alone = {**context, "run": {"id": "r2", "objective": "hola", "policy": {}}}
    assert [(m.role, m.content) for m in _talk_messages(alone, "Sos Daimon.")] == [
        ("system", "Sos Daimon."),
        ("user", "hola"),
    ]


def test_un_cambio_de_solo_documentacion_no_pide_pruebas_ni_builds():
    """El README de una línea tardó 18 min corriendo pytest y pnpm build (recorrida del 23/11)."""
    for short in (True, False):
        tasks = {t.client_id: t for t in _coding_team_tasks("agregá una línea al README", "native-coder", short=short)}
        for client_id in ("implementation", "review"):
            assert "sólo documentación" in tasks[client_id].instructions
            assert "no ejecutes pruebas ni builds" in tasks[client_id].instructions


def test_el_modelo_que_contesta_charla_ve_lo_conversado() -> None:
    """`_talk_messages` no sirve si el agente no lo usa: lo que llega al modelo trae los turnos."""
    import asyncio
    from types import SimpleNamespace

    from daimon_host.agent_runtime import AgentTaskExecutor
    from daimon_host.backends import BackendResult

    seen: list = []

    class Model:
        name = "de-mentira"

        def generate(self, messages, max_tokens=256):
            seen.extend(messages)
            return BackendResult(content="Por el tamaño.", model_id="m", requested_model_id="m")

    state = SimpleNamespace(local=Model(), cloud_backend=None, vision_captioner=None)
    previous = [{"objective": "¿conviene sqlite?", "status": "completed", "answer": "Sí."}]
    context = {
        "task": {"id": "t1", "agent_id": "talk", "title": "Responder", "instructions": "x"},
        "run": {"id": "r1", "objective": "¿por?", "workspace": "", "policy": {"previous_turns": previous}},
        "dependencies": [],
        "is_terminal_node": True,
    }
    result = asyncio.run(AgentTaskExecutor(state).execute(context))  # type: ignore[arg-type]

    assert result.output == "Por el tamaño."
    assert [(m.role, m.content) for m in seen[1:]] == [
        ("user", "¿conviene sqlite?"),
        ("assistant", "Sí."),
        ("user", "¿por?"),
    ]
