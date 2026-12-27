"""«Agregá muse ember de aimlapi al selector» desde la Charla (16/12/2026).

Lo mismo que tildar en la cajita de Cerebro → Modelos (`model_choice.choose_models`). En la Charla
no hay agente que elija herramientas: la dispara un verbo de sumar o sacar («agregá», «sumá»,
«tildá», «sacá», «quitá») junto con «selector», «tildados» o el nombre de una API conectada. Los
nombres salen del mensaje; un nombre ambiguo no se tilda, se pregunta cuál.

En Work y el Editor el pedido pasa por el flujo híbrido: `might_be_work_request` filtra barato,
`interpret_work_request` le pide al modelo local un plan con esquema estricto y, si no contesta,
decide el detector de palabras; `apply_plan` lo aplica sin modelo (ver docs/ARCHITECTURE.md,
«Modelos del selector»).
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable

import httpx

from ..local_model import local_endpoint
from ..model_choice import (
    SELECTOR_VERB,
    asks_to_keep_only,
    choose_models,
    kept_from_request,
    phrases_from_request,
    request_verb,
)
from ..provider_connections import ProviderConnectionStore
from .registry import Tool

NAME = "elegir_modelos"

logger = logging.getLogger(__name__)

#: Un pedido sobre el selector: sumar, sacar o preguntar por los tildados.
_VERB = SELECTOR_VERB
#: Que hable del selector o de los tildados: «agregá un modelo de usuario a mi código» sigue de charla.
_ABOUT = re.compile(r"\b(?:selector|tildad[oa]s?)\b", re.IGNORECASE)


def _say(result: dict) -> str:
    if result.get("ok"):
        return (
            "Resultado de elegir los modelos del selector (dato del sistema, decíselo a la persona tal cual, "
            f"sin agregar modelos ni pasos): {result['said']}"
        )
    return f"No se cambió el selector. Explicale a la persona el motivo con estas palabras: {result['said']}"


#: Lo que delata un pedido de código: un archivo con extensión, una ruta o algo entre comillas invertidas.
_CODE = re.compile(r"`|\b[\w-]+\.(?:tsx?|jsx?|py|rs|json|css|md|toml|ya?ml)\b|\w/\w")


def _names(store: ProviderConnectionStore) -> list[str]:
    return [n for c in store.list() for n in (c["label"], c["provider"])]


def _names_an_api(store: ProviderConnectionStore, text: str) -> bool:
    lowered = text.lower()
    names = {n.lower() for n in _names(store) if n and len(n) > 2}
    return any(re.search(rf"(?<![\w.]){re.escape(n)}(?![\w.])", lowered) for n in names)


def answer_request(store: ProviderConnectionStore, text: str) -> dict:
    """Hace lo que pide el mensaje y dice cómo quedó: `{"ok": bool, "said": str}`."""
    names = _names(store)
    named = next((n for n in sorted(set(names), key=len, reverse=True) if n and n.lower() in text.lower()), "")
    if asks_to_keep_only(text):
        kept = kept_from_request(text, connection_names=names)
        said = choose_models(store, conexion=named, agregar=[], quitar=[], dejar_solo=kept)
    else:
        agregar, quitar = phrases_from_request(text, connection_names=names)
        said = choose_models(store, conexion=named, agregar=agregar, quitar=quitar)
    return {"ok": not said.startswith("error:"), "said": said.removeprefix("error: ")}


def is_chat_request(store: ProviderConnectionStore, text: str) -> bool:
    """¿El mensaje de la Charla pide sumar o sacar modelos del selector?"""
    # «conectate a…» es de `conectar_proveedor`: ésta no le pisa el pedido.
    if "conect" in text.lower() or _VERB.search(text) is None:
        return False
    # Del selector, de los tildados o de los modelos de una API conectada («muse ember de aimlapi»).
    return _ABOUT.search(text) is not None or _names_an_api(store, text)


def is_work_request(store: ProviderConnectionStore, text: str) -> bool:
    """Lo mismo en Work y en el Editor, más estricto: ahí «selector» también es código.

    Tiene que nombrar una API conectada y no nombrar archivos ni rutas («agregá un modelo al selector
    de ModelSelect.tsx» es programar). Sin el nombre de la API lo hace el agente, si sabe.
    """
    return is_chat_request(store, text) and _names_an_api(store, text) and _CODE.search(text) is None


# --- Work y el Editor: flujo híbrido (16/12) -------------------------------------------------
#
# Lucas: «que el modelo interprete el mensaje y se active la herramienta». Como la cuenta de un
# enunciado (`word_problem.py`): el modelo no corre un bucle ni elige entre herramientas, sólo lee
# el mensaje y devuelve un JSON restringido por esquema (¿es del selector?, ¿de qué API?, ¿qué sumar
# y qué sacar?). Lo hace la herramienta. Antes Daimon-O, como agente, buscaba cuatro minutos en
# Descargas sin elegirla. Si el modelo no contesta, decide el detector de palabras de arriba.

#: Segundos para que el modelo interprete; si no llega, decide el detector de palabras.
INTERPRET_TIMEOUT_S = 12.0
MAX_REQUEST_CHARS = 600

_WORK_ABOUT = re.compile(r"\b(?:selector|tildad[oa]s?|modelos?)\b", re.IGNORECASE)

_SCHEMA = {
    "type": "object",
    "properties": {
        "es_del_selector": {"type": "boolean"},
        "conexion": {"type": "string"},
        "agregar": {"type": "array", "items": {"type": "string"}},
        "quitar": {"type": "array", "items": {"type": "string"}},
        "dejar_solo": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["es_del_selector", "conexion", "agregar", "quitar", "dejar_solo"],
}

_INSTRUCTIONS = (
    "Daimon tiene, por cada API de modelos conectada, un selector con los modelos que la persona tildó "
    "para usar. APIs conectadas: {apis}. Leé el mensaje y decidí si pide sumar o sacar modelos de ese "
    "selector de Daimon (`es_del_selector`). Programar, editar código o archivos, o hablar de modelos de "
    "datos, NO es del selector. Si es del selector: en `conexion` la API que nombra (vacío si no nombra "
    "ninguna), y en `agregar` y `quitar` los modelos tal como los escribe la persona, uno por elemento, "
    "sin la API. Si pide dejar SÓLO algunos (que queden ésos y ningún otro), van en `dejar_solo` y "
    "`agregar` y `quitar` quedan vacíos. Si no es del selector, todo vacío."
)
_EXAMPLES: tuple[tuple[str, dict], ...] = (
    (
        "agregá muse ember y grok 4.5 de aimlapi al selector",
        {
            "es_del_selector": True,
            "conexion": "aimlapi",
            "agregar": ["muse ember", "grok 4.5"],
            "quitar": [],
            "dejar_solo": [],
        },
    ),
    (
        "sacame el gpt 6.3 astra de la lista de aimlapi",
        {"es_del_selector": True, "conexion": "aimlapi", "agregar": [], "quitar": ["gpt 6.3 astra"], "dejar_solo": []},
    ),
    (
        "dejá sólo el gpt 6.3 astra en los tildados de aimlapi",
        {"es_del_selector": True, "conexion": "aimlapi", "agregar": [], "quitar": [], "dejar_solo": ["gpt 6.3 astra"]},
    ),
    (
        "agregá un modelo Usuario con nombre y email a la base",
        {"es_del_selector": False, "conexion": "", "agregar": [], "quitar": [], "dejar_solo": []},
    ),
)

Ask = Callable[[str, str], str]


def might_be_work_request(store: ProviderConnectionStore, text: str) -> bool:
    """El filtro barato: sólo lo que pasa acá paga la consulta al modelo."""
    if not store.list() or len(text) > MAX_REQUEST_CHARS or "conect" in text.lower():
        return False
    if _VERB.search(text) is None or _CODE.search(text) is not None:
        return False
    return _WORK_ABOUT.search(text) is not None or _names_an_api(store, text)


def _ask_local_model(system: str, text: str) -> str:
    """El JSON del modelo local activo, con la salida restringida por esquema."""
    turns: list[dict[str, str]] = []
    for question, answer in _EXAMPLES:
        turns += [{"role": "user", "content": question}, {"role": "assistant", "content": json.dumps(answer)}]
    endpoint = local_endpoint()
    payload = endpoint.payload(
        max_tokens=200,
        temperature=0,
        reasoning_effort="none",
        response_format={"type": "json_schema", "json_schema": {"name": "selector", "strict": True, "schema": _SCHEMA}},
        messages=[{"role": "system", "content": system}, *turns, {"role": "user", "content": text}],
    )
    response = httpx.post(endpoint.chat_url, json=payload, timeout=INTERPRET_TIMEOUT_S)
    response.raise_for_status()
    return str(response.json()["choices"][0]["message"].get("content") or "")


def _strings(value: object) -> list[str]:
    return [str(v).strip() for v in value if str(v).strip()] if isinstance(value, list) else []


def interpret_work_request(store: ProviderConnectionStore, text: str, *, ask: Ask | None = None) -> dict | None:
    """Lo que pide el mensaje, `{"conexion", "agregar", "quitar"}`, o None si no es del selector.

    Interpreta el modelo (`ask`, por defecto el local). Si falla (caído, ocupado, JSON roto), decide el
    detector de palabras (`is_work_request`), que es más estricto.
    """
    if not might_be_work_request(store, text):
        return None
    apis = ", ".join(sorted({c["label"] for c in store.list()})) or "ninguna"
    try:
        data = json.loads((ask or _ask_local_model)(_INSTRUCTIONS.format(apis=apis), text))
        if not isinstance(data, dict):
            raise ValueError("no es un objeto")
    except Exception as exc:  # noqa: BLE001 — si el modelo no ayuda, decide el detector
        logger.info("elegir modelos: el modelo no interpretó el pedido (%s); decide el detector", exc)
        if not is_work_request(store, text):
            return None
        names = _names(store)
        named = next((n for n in sorted(set(names), key=len, reverse=True) if n and n.lower() in text.lower()), "")
        if asks_to_keep_only(text):
            kept = kept_from_request(text, connection_names=names)
            return {"conexion": named, "agregar": [], "quitar": [], "dejar_solo": kept, "via": "detector"}
        agregar, quitar = phrases_from_request(text, connection_names=names)
        return {"conexion": named, "agregar": agregar, "quitar": quitar, "dejar_solo": [], "via": "detector"}
    agregar, quitar = _strings(data.get("agregar")), _strings(data.get("quitar"))
    solo = _strings(data.get("dejar_solo"))
    if data.get("es_del_selector") is not True or not (agregar or quitar or solo):
        return None
    if solo and not asks_to_keep_only(text):
        # Daimon-O leía «sacá sólo X» como dejar sólo X (16/12): sin «dejá» ni «que quede», manda el verbo.
        verb = request_verb(text)
        if verb is None:
            return None
        agregar, quitar, solo = (agregar + solo, quitar, []) if verb == "add" else (agregar, quitar + solo, [])
    if solo and (agregar or quitar):
        return None  # mezclado: aplicar una parte y perder la otra sería peor que dejárselo al agente
    conexion = str(data.get("conexion") or "").strip()
    # Lo del modelo se cruza con el pedido (optimus 16/12): una API que no está conectada o un nombre
    # que la persona no escribió no se tildan.
    if conexion and conexion.lower() not in {n.lower() for n in _names(store) if n}:
        return None
    if not all(_written_in(text, phrase) for phrase in agregar + quitar + solo):
        return None
    return {"conexion": conexion, "agregar": agregar, "quitar": quitar, "dejar_solo": solo, "via": "modelo"}


def _written_in(text: str, phrase: str) -> bool:
    """Cada palabra y número del nombre aparece en el pedido (4.5 = 4-5, mayúsculas aparte)."""
    said = set(re.findall(r"[a-z]+|\d+", text.lower()))
    return all(token in said for token in re.findall(r"[a-z]+|\d+", phrase.lower()))


def apply_plan(store: ProviderConnectionStore, plan: dict) -> str:
    """Tilda o destilda lo interpretado y dice cómo quedó (las frases de `choose_models`)."""
    said = choose_models(
        store, conexion=str(plan.get("conexion") or ""), agregar=_strings(plan.get("agregar")),
        quitar=_strings(plan.get("quitar")), dejar_solo=_strings(plan.get("dejar_solo")),
    )  # fmt: skip
    return said.removeprefix("error: ")


def build_choose_models_tool(store: ProviderConnectionStore) -> Tool:
    """La herramienta de la Charla, atada al almacén de conexiones del host."""

    def run(params: dict) -> dict:
        return answer_request(store, str(params.get("query") or ""))

    def detect(text: str) -> dict | None:
        return run({"query": text}) if is_chat_request(store, text) else None

    return Tool(
        name=NAME,
        description="Suma o saca modelos del selector de una API conectada, nombrados como habla la persona.",
        parameters={"properties": {"query": {"type": "string"}}, "required": ["query"]},
        executor=run,
        detect=detect,
        say=_say,
    )
