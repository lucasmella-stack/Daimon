"""Con qué modelo contesta una charla del teléfono: lo que ofrece su selector.

El chat de Daimon no usa las conexiones de los bots: corre en local o escala a la nube configurada
del chat (`state.cloud_backend`), como el del escritorio. Por eso la lista es otra, pero con la
misma forma que el catálogo de bots, así el teléfono la muestra con el mismo selector.

Referencias: `local` (Daimon-O, sólo local) y `cloud:<modelo>` (siempre la nube, con ese modelo).
"""

from __future__ import annotations

from typing import Any

from ..cloud_models import provider_models
from ..provider_connections import shown_models
from ..reasoning_variants import reasoning_spec

CLOUD_PREFIX = "cloud:"


def chat_catalog(local_model: str, cloud_backend: Any, connections: Any = None) -> dict[str, Any]:
    """El local, los modelos que lista la nube del chat y los gratis de las otras conexiones."""
    local = {"ref": "local", "model": local_model, "provider": None, "variants": []}
    provider = getattr(cloud_backend, "provider_id", None)
    cloud: list[dict[str, Any]] = []
    default = None
    if cloud_backend is not None and provider:
        default = getattr(cloud_backend, "model_id", None)
        offered = provider_models(cloud_backend)
        listed, free = offered["models"], set(offered.get("free") or ())
        chosen = connections.active_chosen() if connections is not None else None
        if chosen is not None:
            # Los tildados en Cerebro → Modelos y el que está en uso, como el escritorio (16/12).
            listed = shown_models(listed, chosen, default)
        cloud = [
            {
                "ref": f"{CLOUD_PREFIX}{model}",
                "model": model,
                "provider": provider,
                "variants": reasoning_spec(provider, model).variants,
                **({"free": True} if model in free else {}),
            }
            for model in dict.fromkeys(m for m in [default, *listed] if m)
        ]
    # Un gratis de otra conexión contesta sin cambiar la nube del chat (`chat_turn._free_backend`).
    elsewhere = connections.free_elsewhere(option["model"] for option in cloud) if connections is not None else []
    cloud += [
        {
            "ref": f"{CLOUD_PREFIX}{item['id']}",
            "model": item["id"],
            "provider": item["provider"],
            "variants": reasoning_spec(item["provider"], item["id"]).variants,
            "free": True,
        }
        for item in elsewhere
    ]
    # Y los tildados de las otras APIs, que contestan igual por su conexión (16/12).
    if connections is not None:
        cloud += [
            {
                "ref": f"{CLOUD_PREFIX}{item['id']}",
                "model": item["id"],
                "provider": item["provider"],
                "variants": reasoning_spec(item["provider"], item["id"]).variants,
            }
            for item in connections.chosen_elsewhere(option["model"] for option in cloud)
        ]
    return {"local": local, "cloud": cloud, "cloud_default": f"{CLOUD_PREFIX}{default}" if default else None}


def routing_for(ref: str | None, effort: str | None) -> dict[str, Any]:
    """Los campos del pedido del turno para esa elección. Sin elección, lo que diga la política.

    Raises:
        ValueError: Una referencia que no es `local` ni `cloud:<modelo>`.
    """
    if not ref:
        return {}
    if ref == "local":
        return {"routing_mode": "local"}
    if ref.startswith(CLOUD_PREFIX) and ref[len(CLOUD_PREFIX) :].strip():
        # Un modelo que el proveedor no ofrece no pasa: el turno lo descarta y usa el de siempre.
        fields: dict[str, Any] = {"routing_mode": "cloud", "cloud_model": ref[len(CLOUD_PREFIX) :]}
        if effort:
            fields["reasoning_variant"] = effort
        return fields
    raise ValueError("ese modelo no se puede elegir para una charla")
