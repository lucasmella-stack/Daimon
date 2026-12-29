"""Plantillas de DAG para los modos `team`: análisis y coding.

Se usan sólo cuando `RunCreate` no trae tareas explícitas.
"""

from __future__ import annotations

from .schemas import TaskCreate

#: Quien contesta un mensaje que no pide nada (ver `prompts._PERSONAS`).
TALK_AGENT = "talk"
#: Sumar o sacar modelos del selector desde Work o el Editor: la herramienta, sin modelo (16/12).
SELECTOR_AGENT = "elegir-modelos"

#: Claude Code contestando sin escribir: charla y consultas, con las herramientas de leer y nada
#: más. No es `claude-code` a secas porque a ése el worker le pide permiso para escribir y le
#: guarda el diff, y un «hola» no cambia nada.
CLAUDE_ANSWER_AGENT = "claude-code-answer"
#: Lo mismo con Gemini (Antigravity CLI, la suscripción de Google): contesta leyendo.
GEMINI_ANSWER_AGENT = "antigravity-answer"
#: Con uno de estos programas elegido como escritor, también contesta él lo que no es código: es
#: con quien la persona está hablando, y tiene el hilo de la sesión. Lucas, 30/11: con Claude
#: elegido, «¿por?» lo contestó el modelo de abajo leyendo el repositorio, sin saber de qué hablaban.
_ANSWERS_FOR: dict[str, str] = {"claude-code": CLAUDE_ANSWER_AGENT, "antigravity": GEMINI_ANSWER_AGENT}
#: Quienes contestan leyendo en lugar del programa elegido: su plan es lo que la persona aprueba.
ANSWER_AGENTS = frozenset(_ANSWERS_FOR.values())
#: Los que piensan en la nube con la suscripción de la persona: no ocupan el modelo de esta computadora.
SUBSCRIPTION_AGENTS = frozenset({*_ANSWERS_FOR, *ANSWER_AGENTS, "codex", "codex-review"})

#: Un cambio de una línea en el README tardó 18 minutos porque el escritor y el revisor corrían
#: `pytest` y `pnpm build` (recorrida del 23/11). La documentación no se prueba: se relee.
_DOCS_ONLY = (
    "Si el cambio toca sólo documentación o texto (Markdown, comentarios, un README), no "
    "ejecutes pruebas ni builds: releé lo escrito y terminá."
)


def accepted_objective(objective: str) -> str:
    """El pedido cuando la persona sólo aceptó («dale») lo que el agente propuso en su respuesta anterior.

    Con «dale» como objetivo el agente no tenía qué hacer: se le dice que haga lo propuesto, que
    viaja en los pedidos anteriores de la sesión (`prompts._previous_turns_block`).
    """
    return (
        f"la persona contestó «{objective.strip()}»: acepta lo que propusiste al final de tu respuesta "
        "anterior (está arriba, en lo que ya se hizo en esta sesión). Hacé exactamente eso, ni más ni "
        "menos. Si ahí no propusiste nada concreto para hacer, no cambies nada y decilo"
    )


def _default_team_tasks(objective: str) -> list[TaskCreate]:
    """Create a useful parallel DAG when no explicit team plan is supplied."""
    return [
        TaskCreate(
            client_id="analysis",
            title="Analizar el objetivo",
            instructions=(f"Investigá requisitos, restricciones, riesgos y criterios de éxito para: {objective}"),
            agent_id="researcher",
        ),
        TaskCreate(
            client_id="solution",
            title="Proponer una solución",
            instructions=(f"Diseñá una solución concreta, viable y verificable para: {objective}"),
            agent_id="builder",
        ),
        TaskCreate(
            client_id="synthesis",
            title="Integrar y verificar",
            instructions=(
                "Integrá críticamente los resultados previos en una respuesta final "
                "trazable, señalando decisiones, riesgos y próximos pasos."
            ),
            agent_id="coordinator",
            depends_on=["analysis", "solution"],
        ),
    ]


def _coding_team_tasks(
    objective: str,
    writer_agent: str,
    *,
    qwen_review: bool = False,
    run_mode: str | None = None,
    short: bool = False,
    accepted: bool = False,
    in_place: bool = False,
) -> list[TaskCreate]:
    """A programming DAG that performs an isolated implementation, not a panel discussion.

    En modo Plan el diseño lo hace un planificador nativo que lee el repo, y la
    implementación espera a que la persona apruebe ese plan (lo pide el worker).

    Un mensaje sin pedido (`talk`: un saludo, un agradecimiento) lo contesta el modelo, sin leer
    nada.

    En modo Consulta (`ask`) no hay nada que implementar: un solo agente lee el
    repo y contesta. Antes un pedido de informe entraba igual al flujo de
    programar y terminaba con el programador gastando sus pasos sin escribir nada.

    Con el escritor nativo, quien investiga y quien diseña también leen el repo.
    El investigador y el constructor de sólo modelo no pueden abrir un archivo.

    La vía corta (`short`, ver `coding_workflow._short_path`) deja programar y revisar: el
    programador nativo lee el repo él mismo, y el cierre lo dan él (qué tocó, qué verificó) y el
    revisor (si conviene integrar). El coordinador local tardaba 60–66 s en repetirlos (16/11/2026).
    """
    if accepted and run_mode not in ("talk", "selector"):
        objective = accepted_objective(objective)
    if run_mode == "selector":
        # Sumar o sacar modelos del selector: lo hace la herramienta, sin modelo (16/12).
        return [
            TaskCreate(
                client_id="answer",
                title="Elegir modelos",
                instructions=objective,
                agent_id=SELECTOR_AGENT,
            )
        ]
    if run_mode == "talk":
        # Un saludo o un «gracias» no pide nada del repositorio: contesta el modelo, sin
        # herramientas. Como consulta, «hola» leyó archivos dos minutos y devolvió un informe
        # sobre un endpoint que se llamaba igual.
        return [
            TaskCreate(
                client_id="answer",
                title="Responder",
                instructions=f"La persona escribió: {objective}",
                agent_id=_ANSWERS_FOR.get(writer_agent, TALK_AGENT),
            )
        ]
    if run_mode == "ask" and in_place:
        # Una carpeta personal (Descargas, fotos…), no un proyecto: se busca lo pedido y nada más
        # («fijate» en Descargas armó el equipo y propuso integrar un README).
        return [
            TaskCreate(
                client_id="answer",
                title="Buscar en la carpeta",
                instructions=(
                    f"La persona pide: {objective}. Es una carpeta personal, no un proyecto de código: "
                    "buscá en ella lo que pide (listá, mirá nombres, tamaños y fechas, abrí lo que haga "
                    "falta) y contestá concreto, con las rutas. No hay nada que crear ni que modificar."
                ),
                agent_id=_ANSWERS_FOR.get(writer_agent, "native-researcher"),
            )
        ]
    if run_mode == "ask":
        return [
            TaskCreate(
                client_id="answer",
                title="Responder leyendo el repositorio",
                instructions=(
                    f"Respondé a la persona: {objective}. Es una consulta: no hay nada que "
                    "implementar ni que modificar. Leé del repositorio lo necesario y contestá "
                    "concreto, citando archivos, y decí qué no pudiste verificar."
                ),
                agent_id=_ANSWERS_FOR.get(writer_agent, "native-researcher"),
            )
        ]
    if writer_agent not in {"native-coder", "codex", "claude-code", "antigravity", "opencode-qwen", "code"}:
        raise ValueError(
            "coding team writer_agent must be native-coder, codex, claude-code, antigravity, opencode-qwen or code"
        )
    if writer_agent in _ANSWERS_FOR and run_mode == "plan":
        # En modo Plan también es todo suyo: arma el plan leyendo (sin poder escribir), la persona
        # lo aprueba y recién entonces lo hace. Con el equipo de siempre el plan lo armaba el modelo
        # local y el cierre también: cinco tareas y 197 s para una función de dos líneas, con Claude
        # sólo en el medio (medido el 1/12 por el host de prueba).
        return [
            TaskCreate(
                client_id="design",
                title="Armar el plan",
                instructions=(
                    f"La persona pide: {objective}. Todavía no cambies nada: leé del repositorio lo "
                    "necesario y proponé un plan corto y concreto —qué archivos tocarías, qué "
                    "cambiarías en cada uno y cómo lo comprobarías— para que lo apruebe."
                ),
                agent_id=_ANSWERS_FOR[writer_agent],
            ),
            TaskCreate(
                client_id="implementation",
                title="Hacer lo pedido",
                instructions=(
                    f"La persona pide: {objective}. Aprobó el plan que armaste: seguilo, y si hace "
                    "falta desviarse, decilo. Trabajás en una copia aislada del repositorio; contá "
                    "qué tocaste y qué no pudiste verificar."
                ),
                agent_id=writer_agent,
                depends_on=["design"],
                write_scopes=["workspace"],
            ),
        ]
    if writer_agent in _ANSWERS_FOR:
        # Con uno de estos programas elegido la persona está hablando con él: el pedido es un solo
        # turno suyo, como en su propio chat. Antes lo rodeaban cuatro tareas del modelo de Daimon
        # (investigar, diseñar, revisar, cerrar) y lo que se leía al final era el cierre de otro
        # modelo: «tomá contexto de misMEM» terminó en un informe sobre un diseño que nadie pidió
        # . El programa lee el repositorio él mismo y cierra con lo que hizo.
        return [
            TaskCreate(
                client_id="implementation",
                title="Hacer lo pedido",
                instructions=(
                    f"La persona pide: {objective}. Trabajás en una copia aislada del repositorio. "
                    "Si hay que cambiar código, hacelo acá sin deshacer lo que ya esté cambiado y "
                    "contá qué tocaste y qué no pudiste verificar. Si no hay nada que cambiar, "
                    "contestá y no modifiques archivos."
                ),
                agent_id=writer_agent,
                write_scopes=["workspace"],
            )
        ]
    reviewer = (
        "native-reviewer"
        if writer_agent == "native-coder"
        else "codex-review"
        if writer_agent == "codex"
        else "coordinator"
    )
    planned = run_mode == "plan"
    reads_the_repo = writer_agent == "native-coder"
    follow_plan = "Seguí el plan aprobado por la persona; si hace falta desviarse, decilo. " if planned else ""
    implementation = TaskCreate(
        client_id="implementation",
        title="Implementar y probar",
        instructions=(
            f"Implementá en el workspace aislado el objetivo: {objective}. "
            f"{follow_plan}"
            + (
                "Leé del repositorio lo que haga falta, preservá cambios existentes, ejecutá "
                if short
                else "Usá los hallazgos de las dependencias, preservá cambios existentes, ejecutá "
            )
            + "pruebas proporcionales y describí con honestidad cualquier límite. "
            + _DOCS_ONLY
        ),
        agent_id=writer_agent,
        depends_on=[] if short else ["analysis", "design"],
        write_scopes=["workspace"],
    )
    tasks = (
        []
        if short
        else [
            TaskCreate(
                client_id="analysis",
                title="Investigar el repositorio",
                instructions=(
                    "Analizá requisitos, archivos relevantes, restricciones, riesgos y criterios "
                    f"de aceptación para: {objective}. No modifiques archivos."
                ),
                agent_id="native-researcher" if reads_the_repo else "researcher",
            ),
            TaskCreate(
                client_id="design",
                title="Armar el plan" if planned else "Diseñar la implementación",
                instructions=(
                    "Proponé un plan de implementación mínimo, robusto y verificable, incluyendo "
                    f"pruebas y compatibilidad para: {objective}. No modifiques archivos."
                ),
                agent_id="native-planner" if planned or reads_the_repo else "builder",
            ),
        ]
    )
    tasks += [
        implementation,
        TaskCreate(
            client_id="qwen-review" if qwen_review else "review",
            title="Revisar cambios y verificaciones",
            instructions=(
                "Revisá críticamente la implementación producida, el diff y las pruebas. "
                "No modifiques archivos; enumerá defectos concretos o confirmá los criterios. " + _DOCS_ONLY
            ),
            agent_id="opencode-qwen-review" if qwen_review else reviewer,
            depends_on=["implementation"],
        ),
    ]
    if qwen_review:
        tasks.append(
            TaskCreate(
                client_id="review",
                title="Contrastar la revisión",
                instructions=(
                    "Contrastá de forma independiente el diff y la revisión previa de Qwen. "
                    "No modifiques archivos; confirmá o refutá cada riesgo con evidencia."
                ),
                agent_id=reviewer,
                depends_on=["qwen-review"],
            )
        )
    if short:
        return tasks
    tasks.append(
        TaskCreate(
            client_id="synthesis",
            title="Cerrar la ejecución",
            instructions=(
                "Integrá los resultados del equipo en un cierre trazable: cambios, pruebas, "
                "riesgos, pendientes y recomendación de integrar o rechazar."
            ),
            agent_id="coordinator",
            depends_on=["review"],
        )
    )
    return tasks
