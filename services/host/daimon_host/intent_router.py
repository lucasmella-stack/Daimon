"""Route a chat message to the right agent: chat | browser | computer | code.

This is what turns the tool-calling fine-tune into UX: instead of the user manually opening
the browser/computer/code panels, the chat classifies the message and dispatches. The
classifier is the local model with a tight JSON prompt (a task it's now good at — see the
agent-action fine-tune). The frontend keyword-prefilters so plain chat never pays the
round-trip; this endpoint only runs when a message plausibly wants an agent.
"""

from __future__ import annotations

import json
import re
from typing import Any

import httpx

from .local_model import local_endpoint

_SYSTEM = (
    "Clasificás el mensaje del usuario para decidir qué herramienta de Daimon usar. "
    "Respondé SOLO un JSON:\n"
    '{"intent":"chat|browser|computer|code","goal":"la tarea reformulada, imperativa y clara"}\n'
    "- browser: navegar/buscar/leer en una web o internet (ej. 'buscá el precio en tal sitio').\n"
    "- computer: manejar la PANTALLA/apps del sistema (ej. 'abrí el explorador', 'hacé click ahí').\n"
    "- code: leer/editar el REPO o correr tests/build (ej. 'arreglá el bug en X', 'corré los tests').\n"
    "- chat: cualquier otra cosa (preguntas, charla, crear web/canvas, generar texto).\n"
    "Ante la duda, chat. goal = el objetivo accionable para el agente (vacío si intent=chat)."
)

_VALID = {"chat", "browser", "computer", "code"}


def _parse(content: str) -> dict[str, Any]:
    match = re.search(r"\{.*\}", content, re.DOTALL)
    if not match:
        return {"intent": "chat", "goal": ""}
    try:
        data = json.loads(match.group(0))
    except json.JSONDecodeError:
        return {"intent": "chat", "goal": ""}
    intent = data.get("intent") if data.get("intent") in _VALID else "chat"
    return {"intent": intent, "goal": (data.get("goal") or "").strip()}


def route_intent(message: str, *, model: str | None = None) -> dict[str, Any]:
    """Classify one message. Best-effort: any failure falls back to plain chat."""
    # `model` queda por compatibilidad: contesta siempre el modelo local activo.
    endpoint = local_endpoint()
    try:
        with httpx.Client(timeout=30.0) as client:
            resp = client.post(
                endpoint.chat_url,
                json=endpoint.payload(
                    messages=[{"role": "system", "content": _SYSTEM}, {"role": "user", "content": message[:800]}],
                    temperature=0,
                    max_tokens=120,
                ),
            )
        content = resp.json()["choices"][0]["message"]["content"]
        result = _parse(content)
    except Exception:  # noqa: BLE001 — routing must never break the chat
        return {"intent": "chat", "goal": ""}
    # A goal is required for any agent dispatch; without one, stay in chat.
    if result["intent"] != "chat" and not result["goal"]:
        result = {"intent": "chat", "goal": ""}
    return result
