"""Con qué modelo trabaja una sesión de Código pedida desde el teléfono.

La caja de Código del teléfono es la del escritorio: el selector ofrece el Equipo, el
modelo local y los de cada conexión con clave. Tiene la forma del catálogo del chat (`chats/models.py`)
para que el teléfono lo muestre con el mismo selector, pero las referencias son las de una corrida de
código (`agents/endpoints.resolve_agent_endpoint`): `local` y `connection:<id>/<modelo>`.
"""

from __future__ import annotations

from typing import Any

from ..provider_connections import ProviderConnectionStore

#: Lo que el teléfono manda como `team: true` en vez de una referencia.
TEAM_REF = "team"


def code_catalog(local_model: str, connections: ProviderConnectionStore | None) -> dict[str, Any]:
    """El Equipo, el local y los modelos de las conexiones que tienen clave (las demás no andarían)."""
    local = {"ref": "local", "model": local_model, "provider": None, "variants": []}
    cloud: list[dict[str, Any]] = []
    default: str | None = None
    for public in connections.list() if connections is not None else []:
        if not public.get("api_key_configured"):
            continue
        connection = connections.get(str(public["id"])) if connections is not None else None
        if connection is None:
            continue
        for model in dict.fromkeys(m for m in [connection.default_model, *connection.models] if m):
            ref = f"connection:{connection.id}/{model}"
            option = {"ref": ref, "model": model, "provider": connection.provider, "variants": []}
            if model in connection.free_models:
                option["free"] = True
            cloud.append(option)
            if public.get("active") and model == connection.default_model:
                default = ref
    return {"local": local, "cloud": cloud, "cloud_default": default, "team": TEAM_REF}
