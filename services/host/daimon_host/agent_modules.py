"""Módulos de tool calling: el manual del schema de cada agente, en su prompt.

Cada agente de acción (browser, computer, code) tiene un corpus en `corpora/`
que declara SU schema, sus convenciones y los casos que el modelo erraba por no
conocerlas. No es material del benchmark: sale de los agentes mismos
(`{browser,computer,code}_agent.py`) y de `package.json`.

Medido sobre qwen3-vl-30b-a3b, 50 casos INÉDITOS (generador con otra semilla,
descartando los que se repetían del set congelado):

    acción correcta   78% -> 98%
    campos correctos  64% -> 98%

Un solo corpus con los tres schemas NO sirve: el modelo los mezcla (aparecía
`back`, que es de browser, dentro de computer). Por eso hay uno por dominio, y
cada uno declara explícitamente qué acciones NO existen ahí.

Costo: ~870 tokens de prefijo. El primer turno tras arrancar el server paga el
prefill (~42s medidos a 20,4 tok/s); de ahí en más llama.cpp reusa el prefijo
cacheado y cuesta 0,11s (medido). `warm_modules()` paga ese primer turno en
background, fuera del camino del usuario.

Regla dura: si el corpus falta o no se puede leer, el agente sigue con su prompt
de siempre. Un módulo ausente nunca rompe un turno.
"""

from __future__ import annotations

import logging
from pathlib import Path

logger = logging.getLogger(__name__)

_REPO = Path(__file__).resolve().parents[3]
_CORPORA = _REPO / "corpora"
DOMAINS = ("browser", "computer", "code")

_cache: dict[str, str | None] = {}


def module_text(domain: str) -> str | None:
    """El corpus del dominio, o None si no está. Se lee una sola vez."""
    if domain in _cache:
        return _cache[domain]
    path = _CORPORA / f"toolcalling_{domain}_corpus.md"
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        logger.warning("módulo de %s no disponible (%s); el agente sigue sin él", domain, exc)
        text = None
    _cache[domain] = text
    return text


def system_with_module(domain: str, base_system: str) -> str:
    """El system prompt del agente con su módulo adelante.

    El módulo va PRIMERO para que el prefijo sea idéntico entre turnos y
    llama.cpp pueda reusar su KV; el prompt propio del agente queda en la cola,
    que es la parte barata de re-prefillear.
    """
    text = module_text(domain)
    return f"{text}\n\n{base_system}" if text else base_system


def warm_modules(post_fn, model: str) -> None:
    """Prefillea el prefijo de cada módulo, fuera del turno del usuario.

    `post_fn(messages)` manda un pedido mínimo. Cualquier fallo se loguea y se
    ignora: el warmup es una optimización, nunca un requisito.
    """
    for domain in DOMAINS:
        text = module_text(domain)
        if not text:
            continue
        try:
            post_fn([{"role": "system", "content": text}, {"role": "user", "content": "ok"}])
            logger.info("módulo de %s caliente", domain)
        except Exception as exc:  # noqa: BLE001 — nunca rompe el arranque
            logger.warning("warmup del módulo %s falló: %s", domain, exc)
