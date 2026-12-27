"""El Equipo: el Arquitecto escribe la spec y revisa, el Peón hace las micro-tareas.

Una corrida en modo Equipo nace con una sola tarea, la del Arquitecto: lee el
repo sin tocarlo y devuelve la spec con la lista de micro-tareas. La persona
aprueba esa spec una sola vez (el worker lo pide antes de la primera escritura)
y después la corrida sigue sola:

    Peón hace la micro-tarea k  →  el Arquitecto la revisa
        aprobada  → micro-tarea k+1 (o el cierre, si era la última)
        devuelta  → el Peón la rehace con la corrección (hasta MAX_CORRECTIONS)

Las tareas se crean de a una, cuando termina la anterior, y no todas al
principio: lo que sigue depende de lo que dijo la revisión. El worker las
agrega ANTES de completar la tarea que terminó; si lo hiciera después, la
corrida quedaría sin tareas pendientes y se cerraría sola.

Este módulo es el único juez de las dos formas que devuelve el Arquitecto (la
spec y el veredicto). Algo que no cumple la forma es un error con motivo, nunca
una spec "arreglada" ni un veredicto adivinado.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, Field, ValidationError

from .schemas import TaskCreate

ARQUITECTO = "arquitecto"
PEON = "peon"
REVIEW = "arquitecto-revision"
CLOSER = "coordinator"
# `policy["team"]` de una corrida en modo Equipo.
TEAM = "equipo"

# Id provisorio de la dependencia de una revisión: ver `follow_up`.
PEON_PLACEHOLDER = "<peon>"

MAX_MICRO_TASKS = 12
MAX_CORRECTIONS = 2

_TITLE = re.compile(r"^Micro-tarea (\d+)/(\d+)")
_FENCE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL)


class EquipoError(ValueError):
    """La spec o el veredicto no tienen la forma pedida, o el Peón no lo logró."""


class MicroTask(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    instructions: str = Field(min_length=1, max_length=8_000)


class Spec(BaseModel):
    spec: str = Field(min_length=1, max_length=20_000)
    tasks: list[MicroTask] = Field(min_length=1, max_length=MAX_MICRO_TASKS)


class Verdict(BaseModel):
    approved: bool
    correction: str = Field(default="", max_length=8_000)


def _json_object(output: str) -> dict[str, Any]:
    """El objeto JSON de la respuesta: el de un bloque ```json, o el texto entero."""
    fenced = _FENCE.findall(output)
    candidates = [fenced[-1]] if fenced else []
    start, end = output.find("{"), output.rfind("}")
    if start != -1 and end > start:
        candidates.append(output[start : end + 1])
    for candidate in candidates:
        try:
            data = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(data, dict):
            return data
    raise EquipoError("la respuesta del Arquitecto no trae un objeto JSON")


def parse_spec(output: str) -> Spec:
    """La spec del Arquitecto, validada.

    Raises:
        EquipoError: Sin JSON, sin spec, sin micro-tareas o con más de
            `MAX_MICRO_TASKS`. El mensaje dice cuál.
    """
    try:
        return Spec.model_validate(_json_object(output))
    except ValidationError as exc:
        first = exc.errors()[0]
        where = ".".join(str(part) for part in first["loc"]) or "spec"
        raise EquipoError(f"la spec del Arquitecto no es válida ({where}: {first['msg']})") from exc


def parse_verdict(output: str) -> Verdict:
    """El veredicto de una revisión. Devolver sin decir qué corregir no vale."""
    try:
        verdict = Verdict.model_validate(_json_object(output))
    except ValidationError as exc:
        raise EquipoError(f"el veredicto del Arquitecto no es válido: {exc.errors()[0]['msg']}") from exc
    if not verdict.approved and not verdict.correction.strip():
        raise EquipoError("el Arquitecto devolvió la micro-tarea sin decir qué corregir")
    return verdict


def spec_as_text(spec: Spec) -> str:
    """Lo que la persona aprueba: la spec y cada micro-tarea con sus instrucciones.

    La aprobación es una sola y después el Peón ejecuta las `instructions` de
    cada micro-tarea sin volver a preguntar. Mostrar sólo los títulos sería
    pedir un permiso sobre algo distinto de lo que se va a hacer.
    """
    lines = [spec.spec.strip(), "", "Micro-tareas:"]
    for i, task in enumerate(spec.tasks, start=1):
        lines.append(f"{i}. {task.title}")
        lines += [f"   {line}" if line.strip() else "" for line in task.instructions.strip().splitlines()]
    return "\n".join(lines)


def spec_task(objective: str) -> TaskCreate:
    """La tarea con la que nace una corrida en modo Equipo."""
    return TaskCreate(
        client_id="spec",
        title="Spec del Arquitecto",
        instructions=(
            f"Objetivo: {objective}\n\n"
            "Leé lo que haga falta del repositorio (no podés modificarlo) y escribí la spec. "
            "Partila en micro-tareas chicas, en orden, que el Peón va a hacer de a una sin ver "
            "las demás: cada una tiene que decir qué archivos toca, qué cambia y cómo se "
            f"verifica. Como mucho {MAX_MICRO_TASKS}.\n\n"
            "Respondé SOLO con este JSON:\n"
            '{"spec": "<la spec en markdown>", '
            '"tasks": [{"title": "<corto>", "instructions": "<autocontenidas>"}]}'
        ),
        agent_id=ARQUITECTO,
    )


def _micro_title(index: int, total: int, task: MicroTask, attempt: int) -> str:
    suffix = f" · corrección {attempt}" if attempt else ""
    return f"Micro-tarea {index}/{total}: {task.title}"[: 300 - len(suffix)] + suffix


def peon_task(
    spec: Spec, index: int, depends_on: str, *, correction: str | None = None, attempt: int = 0
) -> TaskCreate:
    """La micro-tarea `index` (desde 1) para el Peón; con `correction`, el reintento."""
    task = spec.tasks[index - 1]
    instructions = (
        f"Spec aprobada (contexto, no la hagas entera):\n{spec.spec}\n\n"
        f"Tu micro-tarea ({index} de {len(spec.tasks)}): {task.title}\n{task.instructions}\n\n"
        "Hacé SOLO esta micro-tarea, verificala y cerrá diciendo qué tocaste y qué corriste."
    )
    if correction:
        instructions += f"\n\nEl Arquitecto revisó tu intento anterior y lo devolvió. Corregí esto:\n{correction}"
    return TaskCreate(
        title=_micro_title(index, len(spec.tasks), task, attempt),
        instructions=instructions,
        agent_id=PEON,
        depends_on=[depends_on],
        write_scopes=["workspace"],
    )


def review_task(spec: Spec, index: int, depends_on: str, *, attempt: int = 0) -> TaskCreate:
    """La revisión del Arquitecto sobre la micro-tarea `index`."""
    task = spec.tasks[index - 1]
    return TaskCreate(
        title=f"Revisión: {_micro_title(index, len(spec.tasks), task, attempt)}"[:300],
        instructions=(
            f"Revisá la micro-tarea {index} de {len(spec.tasks)} que acaba de hacer el Peón: "
            f"{task.title}\n{task.instructions}\n\n"
            "Mirá el diff (`git diff`) y lo que reporta el Peón; corré la verificación si hace "
            "falta. Juzgá sólo esta micro-tarea: las siguientes todavía no se hicieron.\n\n"
            'Respondé SOLO con este JSON: {"approved": true} si cumple, o '
            '{"approved": false, "correction": "<qué está mal y cómo arreglarlo, concreto>"}'
        ),
        agent_id=REVIEW,
        depends_on=[depends_on],
    )


def closing_task(depends_on: str) -> TaskCreate:
    """El cierre de la corrida, cuando la última micro-tarea quedó aprobada."""
    return TaskCreate(
        title="Cerrar la corrida",
        instructions=(
            "Integrá lo que hizo el equipo en un cierre trazable: qué se cambió por micro-tarea, "
            "qué se verificó, qué corrigió el Arquitecto y qué queda pendiente."
        ),
        agent_id=CLOSER,
        depends_on=[depends_on],
    )


@dataclass(frozen=True)
class NextStep:
    """Lo que viene después de una tarea del Equipo, con la spec para armarlo."""

    spec: Spec
    index: int
    attempt: int = 0
    correction: str | None = None
    close: bool = False


def micro_index(task: dict[str, Any]) -> int:
    """El número de micro-tarea de una tarea del Peón o de su revisión."""
    title = str(task.get("title") or "").removeprefix("Revisión: ")
    match = _TITLE.match(title)
    if not match:
        raise EquipoError(f"la tarea {task.get('id')} no es una micro-tarea del Equipo")
    return int(match.group(1))


def spec_of(tasks: list[dict[str, Any]]) -> Spec:
    """La spec de la corrida, releída del resultado de la tarea del Arquitecto."""
    for task in tasks:
        if task.get("agent_id") == ARQUITECTO and task.get("status") == "completed":
            return parse_spec(str((task.get("result") or {}).get("output") or ""))
    raise EquipoError("la corrida no tiene la spec del Arquitecto")


def next_step(tasks: list[dict[str, Any]], finished: dict[str, Any], output: str) -> NextStep | None:
    """Qué sigue después de `finished`, que acaba de devolver `output`.

    Args:
        tasks: Todas las tareas de la corrida (la spec ya completada).
        finished: La tarea que terminó, todavía sin completar.
        output: Lo que devolvió.

    Returns:
        La micro-tarea siguiente, el reintento, el cierre, o None si
        `finished` no abre nada (el Peón y el cierre).

    Raises:
        EquipoError: Spec o veredicto inválidos, o el Peón agotó las
            correcciones de una micro-tarea.
    """
    agent = finished.get("agent_id")
    if agent == ARQUITECTO:
        return NextStep(spec=parse_spec(output), index=1)
    if agent != REVIEW:
        return None
    spec = spec_of(tasks)
    index = micro_index(finished)
    verdict = parse_verdict(output)
    if verdict.approved:
        if index == len(spec.tasks):
            return NextStep(spec=spec, index=index, close=True)
        return NextStep(spec=spec, index=index + 1)
    attempts = sum(1 for task in tasks if task.get("agent_id") == PEON and micro_index(task) == index)
    if attempts > MAX_CORRECTIONS:
        raise EquipoError(
            f"el Peón no logró la micro-tarea {index} después de {MAX_CORRECTIONS} correcciones. "
            f"Lo último que pidió el Arquitecto: {verdict.correction.strip()}"
        )
    return NextStep(spec=spec, index=index, attempt=attempts, correction=verdict.correction.strip())


def already_followed(tasks: list[dict[str, Any]], finished: dict[str, Any]) -> bool:
    """Si lo que sigue a `finished` ya se creó en una ejecución anterior.

    El worker agrega lo que sigue y completa la tarea en dos transacciones. Si
    entre las dos se pierde el lease o se cae el host, la tarea vuelve a correr
    y, sin esta guarda, crearía un segundo Peón: una micro-tarea hecha dos veces
    que además gasta una corrección, porque los intentos se cuentan por Peones.

    Sólo el Arquitecto y su revisión abren tareas; que el Peón tenga una
    revisión colgando de él es lo normal, no un reintento.
    """
    if finished.get("agent_id") not in (ARQUITECTO, REVIEW):
        return False
    finished_id = finished.get("id")
    return any(finished_id in (task.get("depends") or []) for task in tasks)


def follow_up(step: NextStep, finished_id: str) -> list[TaskCreate]:
    """Las tareas que materializan `step`, en orden de creación.

    La revisión depende del Peón, que todavía no tiene id: el que las crea
    reemplaza `PEON_PLACEHOLDER` por el id real del Peón recién creado.
    """
    if step.close:
        return [closing_task(finished_id)]
    return [
        peon_task(step.spec, step.index, finished_id, correction=step.correction, attempt=step.attempt),
        review_task(step.spec, step.index, PEON_PLACEHOLDER, attempt=step.attempt),
    ]
