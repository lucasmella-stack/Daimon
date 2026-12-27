"""Elegir los modelos del selector pidiéndoselo a Daimon (16/12/2026).

«Es fundamental que podamos tanto seleccionar en el contenedor como pidiéndoselo a Daimon en el
chat, en el editor o en Work». Es lo mismo que tildar en la cajita de Cerebro → Modelos
(`ProviderConnectionStore.set_chosen`): la Charla lo dispara por palabras, Work y el Editor con el
flujo híbrido (los dos en `tools/choose_models.py`) y los agentes con la herramienta `elegir_modelos`.

Los modelos se nombran como habla una persona («muse ember», «qwen 3.8 flash»): un nombre que
coincide con varios no se tilda a ciegas, se pregunta cuál.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Iterable
from typing import Any

from .provider_connections import ProviderConnectionStore, ProviderGateway

logger = logging.getLogger(__name__)

#: Cuántos candidatos se nombran cuando un pedido es ambiguo.
MAX_CANDIDATES = 6

#: Los verbos de un pedido del selector, los de sacar y los de sumar. Una sola lista para la Charla,
#: el filtro de Work y el detector de respaldo (`SELECTOR_VERB`): eran tres y no coincidían (optimus 16/12).
#: Por la raíz, para que entren «que agregues», «quitale» o «pongas»; «met[eé]» y no «met», porque
#: «meta/…» es el comienzo de nombres de modelos.
_REMOVE = re.compile(r"\b(?:sac[aáo]\w*|saqu\w*|quit\w*|destild\w*|ocult\w*|borr\w*|elimin\w*)\b", re.IGNORECASE)
_ADD = re.compile(
    r"\b(?:agreg\w*|sum[aáeé]\w*|tild[aáeé]\w*|pon[eéiíg]\w*|met[eé]\w*|mostr\w*|muestr\w*)\b", re.IGNORECASE
)
#: «Dejá sólo X»: reemplazar la lista entera de tildados (16/12).
_ONLY = re.compile(r"\b(?:s[oó]lo|solamente|[uú]nicamente)\b", re.IGNORECASE)
_KEEP = re.compile(r"\b(?:dej[aá]|qued[ea]n?|que|s[oó]lo|solamente|[uú]nicamente)\b", re.IGNORECASE)
#: Lo que hace de «sólo» un reemplazo: «dejá sólo X», «que quede sólo X». «Sacá sólo X» es sacar X.
_KEEP_VERB = re.compile(r"\b(?:dej[aá]|qued[ea]n?)\b", re.IGNORECASE)
#: Cualquier verbo de un pedido del selector: sumar, sacar, dejar sólo, o preguntar por los tildados.
SELECTOR_VERB = re.compile("|".join(p.pattern for p in (_REMOVE, _ADD, _KEEP_VERB)) + r"|\belegidos\b", re.IGNORECASE)
#: Lo que no es parte del nombre de un modelo en un pedido.
_FILLER = {
    "sólo",
    "solo",
    "solamente",
    "únicamente",
    "unicamente",
    "a",
    "al",
    "el",
    "la",
    "los",
    "las",
    "de",
    "del",
    "en",
    "que",
    "qué",
    "tengo",
    "me",
    "mi",
    "mis",
    "modelo",
    "modelos",
    "selector",
    "lista",
    "cajita",
    "contenedor",
    "por",
    "favor",
    "porfa",
    "también",
    "tildados",
    "tildado",
    "elegidos",
    "che",
    "daimon",
    "para",
    "con",
    "y",
    "e",
    "u",
    "o",
}


def _norm(text: str) -> str:
    """Minúsculas y separadores (/ - _ : espacios) como un espacio: «Muse-Ember» = «muse ember»."""
    return " ".join(re.sub(r"[/\-_:\s]+", " ", text.lower()).split())


def _tokens(text: str) -> list[str]:
    """Palabras y números por separado: «qwen3.8-flash» → qwen, 3, 8, flash (4.5 = 4-5)."""
    return re.findall(r"[a-z]+|\d+", text.lower())


def _runs_in(wanted: list[str], model: list[str]) -> bool:
    """Las palabras pedidas seguidas y en orden: un número va entero y una palabra puede ir empezada."""

    def same(asked: str, token: str) -> bool:
        if asked[0].isdigit():
            return asked == token
        return token == asked or (len(asked) >= 3 and token.startswith(asked))

    width = len(wanted)
    return width > 0 and any(
        all(same(a, t) for a, t in zip(wanted, model[i : i + width], strict=True))
        for i in range(len(model) - width + 1)
    )


def match_model(catalog: Iterable[str], phrase: str) -> list[str]:
    """Los modelos del catálogo que nombra `phrase`: uno si es claro, varios si es ambiguo, ninguno.

    Gana el nombre exacto (con o sin el proveedor adelante); si no, los que tienen las palabras de la
    frase seguidas y en orden, con los números enteros: «grok 5» no es grok-4-5.
    """
    wanted = _norm(phrase)
    if not wanted:
        return []
    models = list(dict.fromkeys(catalog))
    exact = [m for m in models if _norm(m) == wanted or _norm(m.rsplit("/", 1)[-1]) == wanted]
    if exact:
        return exact[:1]
    tokens = _tokens(phrase)
    return [m for m in models if _runs_in(tokens, _tokens(m))]


def phrases_from_request(text: str, *, connection_names: Iterable[str]) -> tuple[list[str], list[str]]:
    """Del pedido en la Charla, los nombres a sumar y a sacar: «agregá X y Y de aimlapi al selector»."""
    removing = _REMOVE.search(text) is not None
    rest = _REMOVE.sub(" ", _ADD.sub(" ", text.lower()))
    for name in sorted({n.lower() for n in connection_names if n}, key=len, reverse=True):
        rest = re.sub(rf"(?<![\w.]){re.escape(name)}(?![\w.])", " ", rest)
    rest = re.sub(r"[¿?¡!]", " ", rest)
    phrases: list[str] = []
    for chunk in re.split(r",|;|\s+y\s+|\s+e\s+", rest):
        words = [w for w in chunk.split() if w not in _FILLER]
        if words:
            phrases.append(" ".join(words))
    return ([], phrases) if removing else (phrases, [])


def asks_to_keep_only(text: str) -> bool:
    """«Dejá sólo X en los tildados»: pide reemplazar la lista, no sumar ni sacar."""
    return _ONLY.search(text) is not None and _KEEP_VERB.search(text) is not None


def request_verb(text: str) -> str | None:
    """«remove» si pide sacar, «add» si pide sumar, None si no dice o dice las dos."""
    removing, adding = _REMOVE.search(text) is not None, _ADD.search(text) is not None
    return "remove" if removing and not adding else "add" if adding and not removing else None


def kept_from_request(text: str, *, connection_names: Iterable[str]) -> list[str]:
    """Los nombres que tienen que quedar solos: «dejá sólo X y Y de aimlapi» → [X, Y]."""
    agregar, quitar = phrases_from_request(_KEEP.sub(" ", text), connection_names=connection_names)
    return agregar + quitar


def _find_connection(store: ProviderConnectionStore, name: str) -> dict[str, Any] | str:
    """La conexión que nombra `name` (por etiqueta o proveedor), o la activa sin nombre; si no, el error."""
    connections = store.list()
    if not connections:
        return "error: no hay ninguna API conectada; se conecta en Cerebro → Modelos o pidiéndome «conectate a…»"
    wanted = _norm(name)
    if not wanted:
        active = next((c for c in connections if c.get("active")), None)
        if active is None and len(connections) == 1:
            return connections[0]
        return active or "error: no hay una nube activa; decime de qué conexión son los modelos"
    found = [c for c in connections if wanted in (_norm(c["label"]), _norm(c["provider"]))]
    found = found or [c for c in connections if wanted in _norm(c["label"]) or _norm(c["label"]) in wanted]
    if len(found) == 1:
        return found[0]

    def quoted(items: list[dict[str, Any]]) -> str:
        return ", ".join("«" + str(c["label"]) + "»" for c in items)

    if not found:
        return f"error: no tengo una conexión «{name}»; las conectadas son {quoted(connections)}"
    return f"error: «{name}» puede ser {quoted(found)}; decime cuál"


def choose_models(
    store: ProviderConnectionStore,
    *,
    conexion: str,
    agregar: list[str],
    quitar: list[str],
    dejar_solo: list[str] | None = None,
) -> str:
    """Suma y saca modelos tildados de una conexión y dice, en una o dos frases, cómo quedó.

    Lo ambiguo o lo que no está no se toca: se nombran los candidatos para que la persona elija.
    `dejar_solo` reemplaza la lista entera, y sólo si todos los nombres son claros.
    """
    found = _find_connection(store, conexion)
    if isinstance(found, str):
        return found
    connection_id, label = found["id"], found["label"]
    record = store.get(connection_id)
    catalog = list(record.models) if record is not None else []
    if not catalog:
        # Nunca se trajo su lista: se le pide a la API ahora (si falla, se dice).
        try:
            catalog = list(ProviderGateway(store).models(connection_id).get("models") or [])
        except Exception as exc:  # noqa: BLE001 - la API no contestó: se dice abajo, no se cae el turno
            logger.warning("elegir modelos: «%s» no dio su lista de modelos (%s: %s)", label, type(exc).__name__, exc)
            catalog = []
    if not catalog:
        return f"error: «{label}» todavía no me dio su lista de modelos; probala en Cerebro → Modelos"

    chosen = list(found.get("chosen_models") or [])
    if dejar_solo:
        return _keep_only(store, connection_id, label, catalog, chosen, dejar_solo)
    added: list[str] = []
    removed: list[str] = []
    doubts: list[str] = []
    for phrase, into in [(p, True) for p in agregar] + [(p, False) for p in quitar]:
        hits = match_model(catalog if into else chosen or catalog, phrase)
        if len(hits) == 1:
            model = hits[0]
            if into and model not in chosen:
                chosen.append(model)
                added.append(model)
            elif not into and model in chosen:
                chosen.remove(model)
                removed.append(model)
        elif hits:
            shown = ", ".join(hits[:MAX_CANDIDATES]) + (
                f" y {len(hits) - MAX_CANDIDATES} más" if len(hits) > MAX_CANDIDATES else ""
            )
            doubts.append(f"«{phrase}» puede ser {shown}: ¿cuál?")
        else:
            doubts.append(f"no encuentro «{phrase}» en «{label}»")
    if added or removed:
        # En el orden de la API, igual que al tildar en la cajita.
        store.set_chosen(connection_id, [m for m in catalog if m in set(chosen)])

    parts: list[str] = []
    if added:
        parts.append(f"Sumé al selector de «{label}»: {', '.join(added)}.")
    if removed:
        parts.append(f"Saqué del selector de «{label}»: {', '.join(removed)}.")
    if not agregar and not quitar:
        tildados = ", ".join(chosen) if chosen else "ninguno (se ve sólo el que está en uso)"
        parts.append(f"«{label}» ofrece {len(catalog)} modelos; tildados: {tildados}.")
    parts.extend(doubts)
    return " ".join(parts) or f"No cambié nada en «{label}»: ya estaba así."


def _keep_only(
    store: ProviderConnectionStore,
    connection_id: str,
    label: str,
    catalog: list[str],
    chosen: list[str],
    wanted: list[str],
) -> str:
    """Deja tildados sólo los nombrados. Con uno dudoso no toca nada: reemplazar borraría lo que había."""
    kept: list[str] = []
    doubts: list[str] = []
    for phrase in wanted:
        hits = match_model(catalog, phrase)
        if len(hits) == 1:
            kept += [hits[0]] if hits[0] not in kept else []
        elif hits:
            shown = ", ".join(hits[:MAX_CANDIDATES]) + (
                f" y {len(hits) - MAX_CANDIDATES} más" if len(hits) > MAX_CANDIDATES else ""
            )
            doubts.append(f"«{phrase}» puede ser {shown}: ¿cuál?")
        else:
            doubts.append(f"no encuentro «{phrase}» en «{label}»")
    if doubts or not kept:
        return f"No cambié nada en «{label}»: " + " ".join(doubts)
    store.set_chosen(connection_id, [m for m in catalog if m in set(kept)])
    removed = [m for m in chosen if m not in kept]
    tail = f" (saqué {', '.join(removed)})" if removed else ""
    return f"Dejé en el selector de «{label}» sólo: {', '.join(kept)}{tail}."
