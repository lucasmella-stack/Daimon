"""Daimon drives the browser: snapshot -> LLM picks an action -> execute -> repeat.

A non-vision agentic loop: the model sees the page as structured text (Playwright's
accessibility tree with refs, see `browser_tree`) and replies with one JSON action per step,
so a small local model can act without screenshots.

Qué cambió el 3/11 («navegador-mejoras», PR 1), mirando cómo lo
resuelven browser-use, Stagehand y nanobrowser:
- `search` va directo a la página de resultados en vez de pasar por google.com y su cartel.
- `press` aprieta Enter: antes una búsqueda escrita no se podía enviar.
- Cada paso vuelve al modelo con su resultado (error, o si la página no cambió).
- Una respuesta que no es JSON se reintenta; antes se tomaba como «terminé».
- Tres veces lo mismo sin efecto corta la corrida, y siempre hay una respuesta al final.
- Contesta la nube cuando el chat la usa (`model="cloud"`), y el local si no.

PR 2: la página se lee como el árbol de accesibilidad (diálogos e iframes incluidos, el diálogo
abierto primero) y los clicks van por referencia, con la espera y el control de Playwright.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote_plus

import httpx

from .agent_modules import system_with_module
from .agents.endpoints import AgentEndpoint, resolve_agent_endpoint
from .backends.cloud import rejects_temperature
from .browser_session import BrowserSession

logger = logging.getLogger(__name__)

#: Bing, porque es el que contesta. Medido el 3/11 desde esta PC con el navegador del host:
#: DuckDuckGo (las tres versiones), Brave y Startpage lo bloquean como bot, y Google pide captcha
#: («tráfico inusual»). browser-use usa DuckDuckGo por defecto, pero acá no devuelve resultados.
SEARCH_URL = "https://www.bing.com/search?q={query}"

#: Tres veces la misma acción sin que cambie la página es una traba (nanobrowser corta en 3).
REPEAT_LIMIT = 3
#: Respuestas que no son una acción válida, seguidas, antes de darse por vencido.
INVALID_LIMIT = 2

_ACTIONS = ("search", "navigate", "click", "fill", "press", "scroll", "back", "read", "done")
#: El tope de cada respuesta: la acción en JSON con sus `notes`. La nube razona antes de contestar y
#: eso también cuenta: con 1500, DeepSeek dejaba el JSON cortado (15/11, «acción inválida»).
LOCAL_MAX_TOKENS = 800
CLOUD_MAX_TOKENS = 4_000
#: Un tramo de `read`: ~1500–2000 tokens, entra holgado en la ventana del local.
READ_CHARS = 6_000
#: Lo anotado en `notes` que viaja en cada pedido; si se pasa, quedan las últimas notas.
NOTES_CHARS = 3_000
_KEYS = ("Enter", "Escape", "Tab")

_SYSTEM = (
    "Sos el navegador autónomo de Daimon. En cada paso recibís el objetivo, la página "
    "actual (elementos interactivos con su ref + texto visible) y lo que pasó en los pasos "
    "anteriores. Respondé SOLO con un objeto JSON de esta forma:\n"
    '{"thought":"...","action":"search|navigate|click|fill|press|scroll|back|read|done",'
    '"query":"...","url":"...","ref":"e12","text":"...","key":"Enter","dy":<n>,"page":<n>,'
    '"notes":"...","answer":"..."}\n'
    "- Para buscar en internet usá search con query. No entres a google.com.\n"
    '- navigate requiere url. click/fill requieren ref, la de la página: [ref=e12] es "e12". fill además text.\n'
    "- Después de escribir en un buscador, press con key Enter para enviarlo.\n"
    "- scroll usa dy: POSITIVO baja, negativo sube (convención de la web).\n"
    "- Para LEER una página (un artículo, una documentación, un README) usá read: te llega el "
    "texto entero en tramos; page=2 trae el siguiente. Para leer, read es mejor que scroll.\n"
    "- En notes anotá los datos que te sirvan, con su URL: lo leído se va en el paso siguiente, "
    "lo anotado queda hasta el final.\n"
    "- Si hay un «Diálogo abierto» (cookies, un aviso), cerralo primero: preferí «Rechazar».\n"
    "- No inicies sesión ni escribas contraseñas: si la página lo pide, terminá y explicalo.\n"
    "- Si una acción no cambió la página, no la repitas: probá otra cosa.\n"
    "- Cuando el dato está en la página: action='done' y en answer la respuesta completa, en "
    "castellano, con el dato.\n"
    "- Un solo JSON, sin markdown ni texto extra."
)

_FINAL_SYSTEM = (
    "Sos el navegador de Daimon y se terminaron los pasos. Con lo que anotaste y lo que hay en la página actual, "
    "contestá el objetivo en castellano. Si el dato no está, decí en una frase qué faltó. "
    'Respondé SOLO con un JSON: {"answer":"..."}'
)

_ACTION_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "thought": {"type": "string"},
        "action": {"type": "string", "enum": list(_ACTIONS)},
        "query": {"type": "string"},
        "url": {"type": "string"},
        "ref": {"type": "string"},
        "text": {"type": "string"},
        "key": {"type": "string", "enum": list(_KEYS)},
        "dy": {"type": "integer"},
        "page": {"type": "integer"},
        "notes": {"type": "string"},
        "answer": {"type": "string"},
    },
    "required": ["thought", "action"],
}

_ANSWER_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"answer": {"type": "string"}},
    "required": ["answer"],
}


def _render_snapshot(snap: dict[str, Any]) -> str:
    below = snap.get("screens_below") or 0
    above = snap.get("screens_above") or 0
    position = f"Hay {below} pantallas más abajo" if below else "Es el final de la página"
    if above:
        position += f" y {above} arriba"
    return (
        f"URL: {snap.get('url', '')}\n"
        f"Título: {snap.get('title', '')}\n"
        f"Página (lo que está a la vista; {position}):\n{snap.get('tree') or '(vacía)'}"
    )


def _parse_action(content: str) -> dict[str, Any] | None:
    """La acción del modelo, o None si no es una acción que se pueda ejecutar.

    Tolera que la envuelva en markdown o le ponga texto delante (los modelos chicos lo hacen),
    pero no inventa: un texto suelto ya no se toma como «terminé» (era el «Listo.» vacío).
    """
    match = re.search(r"\{.*\}", content, re.DOTALL)
    if not match:
        return None
    try:
        action = json.loads(match.group(0))
    except json.JSONDecodeError:
        return None
    if not isinstance(action, dict) or action.get("action") not in _ACTIONS:
        return None
    return action


async def _read_page(session: BrowserSession) -> dict[str, Any]:
    """La página en texto. Si navegaba justo en ese momento («Execution context was destroyed»),
    espera un segundo y la vuelve a leer: antes eso tiraba la corrida entera sin respuesta."""
    try:
        return await session.snapshot()
    except Exception as exc:  # noqa: BLE001 — se reintenta una vez; si vuelve a fallar, sube
        logger.info("navegador: releo la página tras %s", exc)
        await asyncio.sleep(1)
        return await session.snapshot()


def _page_signature(snap: dict[str, Any]) -> tuple[str, str, str]:
    """Lo que alcanza para saber si una acción cambió algo: URL, título y lo que se ve.

    El árbol sólo trae lo que está cerca de la pantalla, así que un scroll que mueve la página
    también cuenta como cambio (antes se comparaba el comienzo del texto y no se notaba).
    """
    return (str(snap.get("url", "")), str(snap.get("title", "")), str(snap.get("tree", "")))


def _action_key(action: dict[str, Any]) -> tuple[Any, ...]:
    return tuple(action.get(field) for field in ("action", "ref", "url", "query", "text", "key", "dy", "page"))


def _chunks(text: str) -> list[str]:
    """El texto en tramos de hasta `READ_CHARS`, cortados en un espacio si hay uno cerca del borde."""
    parts: list[str] = []
    rest = text.strip()
    while rest:
        if len(rest) <= READ_CHARS:
            parts.append(rest)
            break
        cut = rest.rfind(" ", READ_CHARS - 300, READ_CHARS)
        cut = cut if cut > 0 else READ_CHARS
        parts.append(rest[:cut].rstrip())
        rest = rest[cut:].lstrip()
    return parts


async def _read(session: BrowserSession, action: dict[str, Any]) -> str:
    """El tramo pedido del texto de la página, con cuántos hay, para el próximo pedido."""
    parts = _chunks(await session.page_text())
    if not parts:
        return "La página no tiene texto para leer."
    try:
        page = max(1, int(action.get("page") or 1))
    except (TypeError, ValueError):
        page = 1
    if page > len(parts):
        plural = "tramo" if len(parts) == 1 else "tramos"
        return f"La página tiene {len(parts)} {plural}: no hay tramo {page}."
    more = f" (page={page + 1} trae el siguiente)" if page < len(parts) else " (es el último)"
    return f"Texto de la página, tramo {page} de {len(parts)}{more}:\n{parts[page - 1]}"


def _remember(notes: list[str], action: dict[str, Any]) -> None:
    """Suma lo anotado; si se pasa de `NOTES_CHARS`, se van las notas más viejas."""
    note = str(action.get("notes") or "").strip()
    if note and note not in notes:
        notes.append(note)
    while len(notes) > 1 and sum(len(n) for n in notes) > NOTES_CHARS:
        notes.pop(0)


def _notes_block(notes: list[str]) -> str:
    return "Lo que anotaste:\n" + "\n".join(f"- {n}" for n in notes) if notes else ""


@dataclass
class _Brain:
    """El modelo que maneja el navegador."""

    endpoint: AgentEndpoint
    local: bool
    #: Si se pidió la nube y contestó el local: se dice, nunca en silencio.
    note: str | None = None
    #: La nube rechazó la temperatura una vez: no se vuelve a mandar en esta corrida.
    no_temperature: bool = False


def _brain(model: str | None, connections: Any) -> _Brain:
    if model and model.startswith("connection:"):
        # El modelo elegido en el chat maneja el navegador (20/12): nunca la nube activa en su lugar.
        try:
            return _Brain(resolve_agent_endpoint(model, connections=connections), local=False)
        except ValueError as exc:
            logger.warning("navegador: el modelo elegido no está disponible, uso el local: %s", exc)
            return _Brain(
                resolve_agent_endpoint("local"),
                local=True,
                note="El modelo elegido no estaba disponible: usé el modelo local.",
            )
    if model == "cloud":
        try:
            return _Brain(resolve_agent_endpoint("cloud", connections=connections), local=False)
        except ValueError as exc:
            logger.warning("navegador: la nube no está disponible, uso el local: %s", exc)
            return _Brain(
                resolve_agent_endpoint("local"), local=True, note="La nube no estaba disponible: usé el modelo local."
            )
    return _Brain(resolve_agent_endpoint("local"), local=True)


async def _ask(client: httpx.AsyncClient, brain: _Brain, system: str, user: str, schema: dict[str, Any]) -> str:
    endpoint = brain.endpoint
    # llama-server obliga el esquema; a la nube se le pide JSON, que es lo que todas aceptan.
    response_format = (
        {"type": "json_schema", "json_schema": {"name": "accion", "schema": schema}}
        if brain.local
        else {"type": "json_object"}
    )
    body: dict[str, Any] = {
        "model": endpoint.model,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        "temperature": 0,
        endpoint.max_tokens_param: LOCAL_MAX_TOKENS if brain.local else CLOUD_MAX_TOKENS,
        "response_format": response_format,
    }
    for key, value in (endpoint.extra_body or {}).items():
        body.setdefault(key, value)
    url = f"{endpoint.base_url.rstrip('/')}/chat/completions"
    if brain.no_temperature:
        body.pop("temperature")
    resp = await client.post(url, json=body, headers=endpoint.auth_headers())
    if not brain.no_temperature and rejects_temperature(resp.status_code, resp.text[:2_000]):
        # SubQ y los que razonan exigen la suya: se manda sin temperatura, y desde ahí siempre así.
        brain.no_temperature = True
        body.pop("temperature")
        resp = await client.post(url, json=body, headers=endpoint.auth_headers())
    resp.raise_for_status()
    return str(resp.json()["choices"][0]["message"]["content"] or "")


async def _execute(session: BrowserSession, action: dict[str, Any]) -> None:
    kind = action["action"]
    if kind == "search":
        query = str(action.get("query") or action.get("text") or "").strip()
        if not query:
            raise ValueError("search necesita query")
        await session.navigate(SEARCH_URL.format(query=quote_plus(query)))
    elif kind == "navigate":
        await session.navigate(str(action.get("url", "")))
    elif kind == "click":
        await session.click_ref(str(action["ref"]))
    elif kind == "fill":
        await session.fill_ref(str(action["ref"]), str(action.get("text", "")))
    elif kind == "press":
        key = action.get("key") or "Enter"
        if key not in _KEYS:
            raise ValueError(f"tecla no permitida: {key}")
        await session.key(key)
    elif kind == "scroll":
        await session.scroll(action.get("dy", 400))
    elif kind == "back":
        await session.back()


def _history_line(step: int, action: dict[str, Any]) -> str:
    target = action.get("ref", action.get("query", action.get("url", action.get("key", ""))))
    result = f"error: {action['error']}" if action.get("error") else "ok"
    return f"\n{step}: {action['action']} {target} -> {result}. {(action.get('thought') or '')[:80]}"


async def run_browser_agent(
    session: BrowserSession,
    goal: str,
    *,
    start_url: str | None = None,
    max_steps: int = 8,
    model: str | None = None,
    connections: Any = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    """Run the snapshot->decide->act loop until the model says done or it has to stop.

    Returns:
        `answer` siempre (lo que encontró, o por qué no pudo), `finished` si el modelo dijo
        que terminó, `stopped` con el motivo si no, `steps`, `url` y `model`.
    """
    brain = _brain(model, connections)
    if start_url:
        await session.navigate(start_url)

    steps: list[dict[str, Any]] = []
    history = ""
    answer: str | None = None
    stopped: str | None = None
    invalid = 0
    repeats = 0
    last_key: tuple[Any, ...] | None = None
    last_signature: tuple[str, str, str] | None = None
    snap: dict[str, Any] = {}
    notes: list[str] = []
    #: El tramo que trajo `read`: va en el próximo pedido y nada más.
    reading = ""
    async with httpx.AsyncClient(timeout=120.0, transport=transport) as client:
        for i in range(max_steps):
            try:
                snap = await _read_page(session)
            except Exception as exc:  # noqa: BLE001 — sin página no hay paso, pero sí respuesta
                steps.append({"action": "error", "error": f"página: {str(exc)[:200]}"})
                stopped = "No pude leer la página."
                break
            signature = _page_signature(snap)
            unchanged = last_key is not None and signature == last_signature
            if unchanged and not steps[-1].get("error") and steps[-1].get("action") != "read":
                # La acción anterior no hizo nada: se le dice, y se cuenta para el freno.
                history += " (la página no cambió)"
            last_signature = signature
            extra = "\n\n".join(part for part in (reading, _notes_block(notes)) if part)
            reading = ""
            user = (
                f"Objetivo: {goal}\n\n{_render_snapshot(snap)}\n\n"
                + (f"{extra}\n\n" if extra else "")
                + f"Pasos anteriores:{history or ' (ninguno)'}\n\nPróxima acción (JSON):"
            )
            try:
                content = await _ask(client, brain, system_with_module("browser", _SYSTEM), user, _ACTION_SCHEMA)
            except Exception as exc:  # noqa: BLE001 — el modelo caído se cuenta como motivo, no revienta
                steps.append({"action": "error", "error": f"modelo: {exc}"})
                stopped = "El modelo no contestó."
                break

            action = _parse_action(content)
            if action is None:
                invalid += 1
                steps.append({"action": "invalid", "error": "la respuesta no era una acción", "raw": content[:200]})
                history += f"\n{i}: (tu respuesta no fue una acción JSON válida: devolvé sólo el objeto)"
                if invalid >= INVALID_LIMIT:
                    stopped = "El modelo no devolvió acciones válidas."
                    break
                continue
            invalid = 0
            steps.append(action)
            _remember(notes, action)
            if action["action"] == "done":
                answer = str(action.get("answer") or "").strip() or None
                break

            key = _action_key(action)
            repeats = repeats + 1 if key == last_key and unchanged else 1
            last_key = key
            if repeats >= REPEAT_LIMIT:
                stopped = "Repetí la misma acción sin que la página cambiara."
                break
            try:
                if action["action"] == "read":
                    reading = await _read(session, action)
                else:
                    await _execute(session, action)
            except Exception as exc:  # noqa: BLE001 — una acción mala vuelve al modelo como error
                action["error"] = str(exc)[:200]
            history += _history_line(i, action)
        else:
            stopped = f"Se terminaron los {max_steps} pasos."

        if answer is None:
            answer = await _final_answer(client, brain, goal, session, snap, stopped, notes)

    result: dict[str, Any] = {
        "goal": goal,
        "url": session.url(),
        "steps": steps,
        "answer": answer,
        "finished": stopped is None,
        "stopped": stopped,
        "model": brain.endpoint.model,
        "notes": notes,
    }
    if brain.note:
        result["model_note"] = brain.note
    return result


async def _final_answer(
    client: httpx.AsyncClient,
    brain: _Brain,
    goal: str,
    session: BrowserSession,
    snap: dict[str, Any],
    stopped: str | None,
    notes: list[str] | None = None,
) -> str:
    """Si no terminó, igual contesta con lo que vio: el dato puede estar en la página."""
    reason = stopped or "No llegué a una respuesta."
    try:
        current = await session.snapshot()
    except Exception:  # noqa: BLE001 — sin página nueva, sirve la última que se vio
        current = snap
    try:
        content = await _ask(
            client,
            brain,
            _FINAL_SYSTEM,
            "\n\n".join(
                part for part in (f"Objetivo: {goal}", _notes_block(notes or []), _render_snapshot(current)) if part
            ),
            _ANSWER_SCHEMA,
        )
        match = re.search(r"\{.*\}", content, re.DOTALL)
        said = str(json.loads(match.group(0)).get("answer", "")).strip() if match else ""
    except Exception as exc:  # noqa: BLE001 — sin modelo queda el motivo
        logger.warning("navegador: no pude pedir la respuesta final: %s", exc)
        said = ""
    return f"{said} ({reason})" if said else reason
