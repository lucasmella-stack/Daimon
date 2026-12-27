"""Texto que se le arma al agente: personas del equipo y contrato de hand-off.

Todo lo que convierte el contexto de una tarea del kernel en prompt vive acá,
separado de quien ejecuta: `_PERSONAS` fija el rol del turno de modelo y
`_execution_prompt` arma el mismo hand-off acotado que comparten todos los
adaptadores (objetivo, tarea, resultados de dependencias y adjuntos).
"""

from __future__ import annotations

import json
import logging
from typing import Any

logger = logging.getLogger(__name__)

_PERSONAS = {
    # Cierra la corrida con lo que hicieron los demás. El 16/11 (Gemma E2B) se presentaba, armaba
    # títulos y tablas, firmaba «[Fecha actual]» e inventaba pendientes: la consigna lo acota.
    "coordinator": (
        "Sos quien cierra la corrida. Con los resultados de arriba, y sólo con eso, contá en "
        "castellano y en 3 a 6 líneas: qué se cambió o qué se respondió, qué se verificó "
        "(pruebas, revisión) y si conviene integrar o qué falta. No inventes nombres, fechas, "
        "pendientes ni archivos que no estén en los resultados. Sin títulos, sin tablas y sin "
        "presentarte."
    ),
    # Contesta un mensaje que no pide nada nuevo del repositorio en el Editor: un saludo, un
    # «gracias», o una pregunta corta sobre lo que se venía hablando («¿por?»). No tiene
    # herramientas: que no prometa ni cuente del repositorio más de lo que ya está en la conversación.
    "talk": (
        "Sos Daimon, en el Editor de código. La persona te escribió sin pedir nada nuevo del "
        "repositorio. Contestale en castellano rioplatense, corto y sin títulos ni listas. Si "
        "pregunta por algo de lo que ya se habló, contestá con lo que está en esta conversación. "
        "En esta respuesta no podés leer ni cambiar archivos: no afirmes sobre el código nada que "
        "no esté ya en la conversación ni digas que hiciste algo; si hace falta mirar el código, "
        "decile que te lo pida nombrando qué mirar. Si dice que sí a algo que quedó "
        "propuesto antes, pedile que lo ordene en concreto (por ejemplo «aplicá el cambio»)."
    ),
    "researcher": (
        "Sos el investigador del equipo. Priorizá requisitos, hechos, riesgos, incertidumbres y criterios de éxito."
    ),
    "builder": (
        "Sos el constructor del equipo. Proponé una solución concreta, implementable y acompañada de verificaciones."
    ),
}


def _previous_turns_block(turns: object, thread_file: object = None) -> str:
    """Los pedidos anteriores de la sesión: la carpeta ya tiene sus cambios y el pedido nuevo sigue.

    Es un resumen corto. `thread_file` es dónde está el hilo entero dentro de la carpeta
    (`git_workflow.write_thread_file`), para quien necesite más.
    """
    if not isinstance(turns, list) or not turns:
        return ""
    lines = [
        "# Lo que ya se hizo en esta sesión",
        "Esta carpeta ya tiene los cambios de estos pedidos. El de ahora sigue sobre ellos: no los deshagas.",
    ]
    for number, turn in enumerate(turns, start=1):
        if not isinstance(turn, dict):
            continue
        lines.append(f"{number}. Pedido: {turn.get('objective', '')}")
        if turn.get("answer"):
            lines.append(f"   Respuesta: {turn['answer']}")
    if isinstance(thread_file, str) and thread_file:
        lines.append(
            f"Eso es un resumen de lo último. El hilo entero de la sesión —todos los pedidos y las "
            f"respuestas completas, los haya contestado el modelo que sea— está en `{thread_file}`, en "
            "esta carpeta: leelo si el pedido se apoya en algo que no está acá. No lo edites."
        )
    return "\n".join(lines)


def _fork_block(seed: object) -> str:
    """De dónde viene una sesión bifurcada. La carpeta es una copia nueva: no tiene lo de la otra."""
    if not isinstance(seed, dict) or not str(seed.get("answer") or "").strip():
        return ""
    lines = [
        "# De dónde viene esta sesión",
        "Se abrió a partir de una respuesta de otra sesión. Es contexto: esta carpeta es una copia "
        "nueva del repositorio y NO tiene los cambios que se hayan hecho allá.",
    ]
    if str(seed.get("objective") or "").strip():
        lines.append(f"Se había pedido: {str(seed['objective']).strip()}")
    lines.append(f"Se contestó:\n{str(seed['answer']).strip()}")
    return "\n".join(lines)


def _vault_block(context: dict[str, Any]) -> str:
    """Qué claves tiene guardadas el proyecto y cómo pedir otra. Sólo nombres: ver `project_vault`."""
    from ..mail.vault import VaultLocked
    from ..project_vault import ProjectVault, ProjectVaultError, project_folder

    # La carpeta de la sesión y no la de la corrida, que puede ser una copia de trabajo.
    workspace = str((context.get("session") or {}).get("workspace") or context["run"].get("workspace") or "")
    try:
        names = ProjectVault().names(project_folder(workspace))
    except (ProjectVaultError, VaultLocked, ImportError) as error:
        logger.warning("el agente trabaja sin saber qué claves tiene el proyecto: %s", error)
        return ""
    saved = f"Guardadas: {', '.join(names)}. " if names else ""
    return (
        f"\n\nClaves del proyecto (bóveda): {saved}El programa las recibe como variables de entorno cuando la "
        "persona lo corre en su Terminal; en tus comandos no están y no podés ver sus valores. No pidas una clave "
        "en el chat ni la escribas en un archivo: si falta una, escribí en tu respuesta final "
        "[[clave:NOMBRE_DE_LA_VARIABLE]] y la persona la carga en la bóveda."
    )


def _execution_prompt(context: dict[str, Any]) -> str:
    """Build one bounded hand-off contract shared by every coding adapter."""
    task = context["task"]
    run = context["run"]
    blocks: list[str] = []
    remaining = 24_000
    for dependency in context.get("dependencies") or []:
        serialized = json.dumps(dependency.get("result") or {}, ensure_ascii=False, sort_keys=True)
        serialized = serialized[: min(8_000, remaining)]
        if not serialized:
            continue
        blocks.append(f"Resultado de {dependency['title']}:\n{serialized}")
        remaining -= len(serialized)
        if remaining <= 0:
            break
    prompt = (
        f"Objetivo general: {run.get('objective') or task['title']}\n"
        f"Tu tarea: {task['title']}\n"
        f"Instrucciones: {task.get('instructions') or task['title']}"
    )
    if blocks:
        prompt += "\n\nResultados obligatorios de dependencias:\n" + "\n\n".join(blocks)
    policy = run.get("policy") or {}
    earlier = _previous_turns_block(policy.get("previous_turns"), policy.get("thread_file"))
    if earlier:
        prompt = f"{earlier}\n\n{prompt}"
    forked = _fork_block((run.get("policy") or {}).get("forked_from"))
    if forked:
        prompt = f"{forked}\n\n{prompt}"
    attachment_blocks: list[str] = []
    attachment_remaining = 24_000
    for attachment in context.get("attachments") or []:
        if attachment.get("kind") != "text":
            attachment_blocks.append(f"Imagen adjunta: {attachment['name']} ({attachment['content_type']})")
            continue
        text = attachment["data"].decode("utf-8")[:attachment_remaining]
        attachment_blocks.append(f"Archivo adjunto {attachment['name']}:\n{text}")
        attachment_remaining -= len(text)
        if attachment_remaining <= 0:
            break
    if attachment_blocks:
        prompt += "\n\nContexto adjunto por el usuario:\n" + "\n\n".join(attachment_blocks)
    return prompt + _vault_block(context)
