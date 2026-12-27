"""Los modelos que el proveedor de la nube ofrece DE VERDAD, pedidos a su API.

La lista de Nube era una tabla escrita a mano (`presets._CLOUD_PROVIDER_MODEL_IDS`)
y envejecía sola: el 27/9/2026 DeepSeek ofrecía `deepseek-flash` y
`deepseek-v4-pro`, y la tabla listaba `deepseek-v4-flash`, que ya no existe.
Ahora se le pregunta al proveedor activo con su `GET /models` (el estándar
OpenAI-compatible), se guarda una hora y, si el proveedor no contesta, se
responde con la tabla, diciendo de dónde salió la lista.
"""

from __future__ import annotations

import logging
import re
import threading
import time
from collections.abc import Callable
from typing import Any

import httpx

from .presets import _CLOUD_PROVIDER_MODEL_IDS
from .provider_connections import free_model_ids, parse_model_catalog
from .reasoning_variants import models_dev_name

log = logging.getLogger(__name__)

CACHE_TTL_S = 3600
# Si el proveedor no contestó, no se le vuelve a preguntar por un minuto: cada
# consulta esperaría otra vez el timeout entero.
FAILURE_TTL_S = 60
FETCH_TIMEOUT_S = 8.0

# Lo que un /models de proveedor lista y no sirve para chatear (OpenAI, por
# ejemplo, mezcla embeddings, voz e imágenes en la misma lista).
_NOT_CHAT = ("embed", "tts", "whisper", "dall-e", "moderation", "transcribe", "audio", "image", "realtime")

# Por proveedor Y endpoint: dos backends con el mismo proveedor (un proxy, otra
# conexión) pueden ver listas distintas.
_cache: dict[tuple[str, str], tuple[float, list[str]]] = {}
_names: dict[tuple[str, str], dict[str, str]] = {}
_free: dict[tuple[str, str], list[str]] = {}
_failed: dict[tuple[str, str], float] = {}
_lock = threading.Lock()

Fetch = Callable[[str, dict[str, str]], Any]


def _default_fetch(url: str, headers: dict[str, str]) -> Any:
    response = httpx.get(url, headers=headers, timeout=FETCH_TIMEOUT_S)
    response.raise_for_status()
    return response.json()


def _chat_models(models: list[str]) -> list[str]:
    return [m for m in models if not any(word in m.lower() for word in _NOT_CHAT)]


def _comparable(name: str) -> str:
    return re.sub(r"[^a-z0-9.]+", " ", name.lower()).strip()


def _published_names(provider: str, payload: Any, models: list[str]) -> dict[str, str]:
    """El nombre real de cada modelo. El id no lo dice: `deepseek-flash` es V4.1 Flash.

    Manda el del proveedor. models.dev sólo lo completa si empieza igual
    ("DeepSeek-V4.1-Flash" -> "DeepSeek V4.1 Flash 1017"): si dice otra cosa, está viejo.
    """
    items = payload.get("data") if isinstance(payload, dict) else payload
    official = {
        item["id"]: item["name"]
        for item in (items if isinstance(items, list) else [])
        if isinstance(item, dict) and isinstance(item.get("name"), str) and item["name"].strip()
    }
    names = {}
    for model in models:
        own, full = official.get(model), models_dev_name(provider, model)
        if own and full and (_comparable(full) + " ").startswith(_comparable(own) + " "):
            names[model] = full
        elif own or full:
            names[model] = own or full
    return names


def _listed(provider: str, models: list[str], source: str, key_: tuple[str, str]) -> dict[str, Any]:
    """La respuesta con lo guardado para ese proveedor; `free` sólo si publicó alguno gratis."""
    listed: dict[str, Any] = {"provider": provider, "models": models, "source": source, "names": _names.get(key_, {})}
    if _free.get(key_):
        listed["free"] = _free[key_]
    return listed


def provider_models(backend: Any, *, fetch: Fetch | None = None, refresh: bool = False) -> dict[str, Any]:
    """Los modelos del proveedor de `backend`: de su API, del caché o de la tabla.

    Returns:
        `{provider, models, source, names}` con `source` en `provider` (recién
        pedidos), `cache` (pedidos hace menos de una hora) o `preset` (el
        proveedor no contestó: la tabla conocida).
    """
    provider = getattr(backend, "provider_id", None)
    if backend is None or not provider:
        return {"provider": provider, "models": [], "source": "none", "names": {}}
    now = time.monotonic()
    key_ = (provider, backend.base_url)
    with _lock:
        cached = _cache.get(key_)
    if cached and not refresh and now - cached[0] < CACHE_TTL_S:
        return _listed(provider, cached[1], "cache", key_)
    with _lock:
        failed_at = _failed.get(key_)
    if failed_at is not None and not refresh and now - failed_at < FAILURE_TTL_S:
        return _fallback(provider, cached, key_)
    key = getattr(backend, "_api_key", None)
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    try:
        payload = (fetch or _default_fetch)(f"{backend.base_url}/models", headers)
        models = _chat_models(parse_model_catalog(payload))
    except (httpx.HTTPError, TypeError, ValueError) as exc:
        log.warning("modelos de %s: el proveedor no contestó la lista (%s)", provider, type(exc).__name__)
        models = []
    if models:
        with _lock:
            _cache[key_] = (now, models)
            _names[key_] = _published_names(provider, payload, models)
            _free[key_] = free_model_ids(payload, models)
            _failed.pop(key_, None)
        return _listed(provider, models, "provider", key_)
    with _lock:
        _failed[key_] = now
    return _fallback(provider, cached, key_)


def _fallback(provider: str, cached: tuple[float, list[str]] | None, key_: tuple[str, str]) -> dict[str, Any]:
    """Sin respuesta: lo último que listó el proveedor o, si nunca contestó, la tabla."""
    if cached:
        return _listed(provider, cached[1], "cache", key_)
    return {
        "provider": provider,
        "models": sorted(_CLOUD_PROVIDER_MODEL_IDS.get(provider, ())),
        "source": "preset",
        "names": {},
    }


def is_listed(backend: Any, model: str | None) -> bool:
    """Si el proveedor de `backend` ofrece ese modelo.

    Sin lista guardada (p. ej. recién reiniciado el host) se le pregunta en el
    momento: si no, un modelo elegido que la tabla no conoce caía en silencio
    al modelo por defecto.
    """
    if backend is None or not model or not getattr(backend, "provider_id", None):
        return False
    return model in provider_models(backend)["models"]


def clear_cache() -> None:
    """Para los tests y al cambiar de proveedor."""
    with _lock:
        _cache.clear()
        _free.clear()
        _failed.clear()
