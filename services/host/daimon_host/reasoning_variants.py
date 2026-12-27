"""Las variantes de razonamiento de cada modelo, como las muestra opencode.

Una *variante* es un nivel de esfuerzo con nombre (`low`, `high`, `max`...) y
los parámetros que ese proveedor entiende para él. Cada modelo tiene las
suyas; un modelo que no razona no tiene ninguna, y "Default" (no mandar nada)
existe siempre.

De dónde sale la lista, en orden (igual que opencode, `provider/transform.ts`):
1. El catálogo de models.dev (`reasoning_options` de cada modelo), bajado en
   segundo plano y guardado en disco (`refresh_models_dev`).
2. Si ahí no figura, una tabla por proveedor (`_FALLBACK`).

Una variante que el modelo no tiene no se manda: el pedido sale con los
parámetros de siempre y queda en el log.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

log = logging.getLogger("daimon-host")

#: De menos a más esfuerzo: el orden de la pista del selector.
VARIANT_ORDER: tuple[str, ...] = ("none", "minimal", "low", "medium", "high", "xhigh", "max")

#: Proveedor de Daimon (presets.py) → id del proveedor en models.dev.
MODELS_DEV_PROVIDER: dict[str, str] = {
    "deepseek": "deepseek",
    "zhipu": "zhipuai",
    "xiaomi": "xiaomi",
    "anthropic": "anthropic",
    "openai": "openai",
    "gemini": "google",
    "dashscope": "alibaba",
    "openrouter": "openrouter",
}

MODELS_DEV_URL = "https://models.dev/api.json"
_MAX_AGE_SECONDS = 24 * 60 * 60

Kind = Literal["effort", "toggle", "none"]


@dataclass(frozen=True)
class ReasoningSpec:
    """Cómo razona un modelo: con niveles (`effort`), prendido/apagado (`toggle`) o nada."""

    kind: Kind
    values: tuple[str, ...] = ()
    source: Literal["models.dev", "table", "none"] = "none"

    @property
    def variants(self) -> list[str]:
        if self.kind == "effort":
            return [v for v in VARIANT_ORDER if v in self.values]
        if self.kind == "toggle":
            return ["none", "high"]
        return []


NO_REASONING = ReasoningSpec("none")

# Tabla de respaldo para lo que models.dev no trae, con las mismas listas que
# usa opencode para esos modelos. `(proveedor, prefijo del id) -> spec`.
_FALLBACK: tuple[tuple[str, str, ReasoningSpec], ...] = (
    ("deepseek", "deepseek-v4", ReasoningSpec("effort", ("low", "high", "max"), "table")),
    ("zhipu", "glm-5.2", ReasoningSpec("effort", ("high", "max"), "table")),
    ("zhipu", "glm-5", ReasoningSpec("toggle", source="table")),
    ("zhipu", "glm-4.7", ReasoningSpec("toggle", source="table")),
    ("zhipu", "glm-4.6", ReasoningSpec("toggle", source="table")),
    ("zhipu", "glm-4.5", ReasoningSpec("toggle", source="table")),
    ("dashscope", "qwen-plus", ReasoningSpec("toggle", source="table")),
    ("anthropic", "claude-sonnet-4-6", ReasoningSpec("effort", ("low", "medium", "high", "max"), "table")),
    ("openai", "gpt-5", ReasoningSpec("effort", ("minimal", "low", "medium", "high"), "table")),
)


def _cache_path() -> Path:
    base = os.environ.get("DAIMON_DATA_DIR") or str(Path.home() / ".cache" / "daimon")
    return Path(base) / "models-dev.json"


_catalog: dict[str, Any] | None = None
_catalog_lock = threading.Lock()


def _load_catalog() -> dict[str, Any]:
    global _catalog
    with _catalog_lock:
        if _catalog is None:
            try:
                loaded = json.loads(_cache_path().read_text())
            except (OSError, ValueError):
                loaded = {}
            # Un caché editado a mano o cortado puede ser JSON válido y no un objeto.
            _catalog = loaded if isinstance(loaded, dict) else {}
        return _catalog


def refresh_models_dev(fetch: Callable[[str], Any] | None = None, *, force: bool = False) -> bool:
    """Baja models.dev si el guardado tiene más de un día. Nunca tira: sin red, queda lo que había."""
    global _catalog
    path = _cache_path()
    try:
        if not force and path.exists() and time.time() - path.stat().st_mtime < _MAX_AGE_SECONDS:
            return False
        if fetch is None:
            import httpx

            def fetch(url: str) -> Any:
                response = httpx.get(url, timeout=10.0)
                response.raise_for_status()
                return response.json()

        data = fetch(MODELS_DEV_URL)
        if not isinstance(data, dict):
            raise ValueError("models.dev no devolvió un objeto")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data))
        with _catalog_lock:
            _catalog = data
        return True
    except Exception as exc:  # noqa: BLE001 -- sin red no hay catálogo nuevo, no es un error
        log.warning("models.dev: no se pudo actualizar el catálogo de razonamiento: %s", exc)
        return False


def start_background_refresh() -> None:
    """Actualiza el catálogo sin frenar el arranque del host."""
    if os.environ.get("DAIMON_MODELS_DEV_REFRESH", "1") == "0":
        return
    threading.Thread(target=refresh_models_dev, name="models-dev-refresh", daemon=True).start()


def _spec_from_models_dev(entry: dict[str, Any]) -> ReasoningSpec | None:
    """Traduce `reasoning_options` de models.dev. `None` = el modelo no lo declara."""
    options = entry.get("reasoning_options")
    if options is None:
        return None
    if not options:
        return NO_REASONING
    for option in options:
        if isinstance(option, dict) and option.get("type") == "effort":
            values = tuple("none" if v is None else str(v) for v in option.get("values") or ())
            return ReasoningSpec("effort", values, "models.dev")
    if any(isinstance(o, dict) and o.get("type") == "toggle" for o in options):
        return ReasoningSpec("toggle", source="models.dev")
    return None


#: Proveedores cuyo parámetro de prender/apagar el razonamiento se conoce. Un
#: modelo con sólo "toggle" en otro proveedor (ej. MiMo) no ofrece variantes:
#: mandar un parámetro que su API no entiende sería inventar (opencode hace igual).
_TOGGLE_PARAMS: dict[str, Callable[[bool], dict[str, Any]]] = {
    "zhipu": lambda on: {"thinking": {"type": "enabled" if on else "disabled"}},
    "dashscope": lambda on: {"enable_thinking": on},
}


def reasoning_spec(provider: str | None, model: str | None) -> ReasoningSpec:
    """Qué niveles de razonamiento tiene este modelo en este proveedor."""
    spec = _raw_spec(provider, model)
    if spec.kind == "toggle" and provider not in _TOGGLE_PARAMS:
        return NO_REASONING
    return spec


def models_dev_name(provider: str | None, model: str) -> str | None:
    """El nombre completo de un modelo según models.dev (con versión y fecha), si lo tiene."""
    dev_provider = MODELS_DEV_PROVIDER.get(provider or "")
    entry = (_load_catalog().get(dev_provider) or {}).get("models", {}).get(model) if dev_provider else None
    name = entry.get("name") if isinstance(entry, dict) else None
    return name.strip() if isinstance(name, str) and name.strip() else None


def _raw_spec(provider: str | None, model: str | None) -> ReasoningSpec:
    if not provider or not model:
        return NO_REASONING
    catalog = _load_catalog()
    dev_provider = MODELS_DEV_PROVIDER.get(provider)
    entry = (catalog.get(dev_provider) or {}).get("models", {}).get(model) if dev_provider else None
    if isinstance(entry, dict):
        if entry.get("reasoning") is False:
            return NO_REASONING
        spec = _spec_from_models_dev(entry)
        if spec is not None:
            return spec
    for fallback_provider, prefix, spec in _FALLBACK:
        if provider == fallback_provider and model.startswith(prefix):
            return spec
    return NO_REASONING


def variant_params(provider: str | None, model: str | None, variant: str | None) -> dict[str, Any]:
    """Los campos del pedido para esa variante; `{}` si no hay o el modelo no la tiene."""
    if not variant:
        return {}
    spec = reasoning_spec(provider, model)
    if variant not in spec.variants:
        log.warning("razonamiento: %s/%s no tiene la variante %r; sale sin ella", provider, model, variant)
        return {}
    if spec.kind == "toggle":
        return _TOGGLE_PARAMS[provider](variant != "none")
    return {"reasoning_effort": variant}
