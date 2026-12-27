"""Con qué modelos puede pensar un bot: lo que el selector del teléfono ofrece.

El local (el motor de esta PC o del servidor que corre el host) y, de cada
conexión de la nube con clave, los modelos que su API lista. Cada uno con los
esfuerzos que tiene de verdad (`reasoning_variants`); el local, ninguno.
"""

from __future__ import annotations

import os
import re
from collections.abc import Mapping
from typing import Any

from ..backends.llama_server import DEFAULT_LLAMA_MODEL
from ..local_model import active_model_id
from ..reasoning_variants import models_dev_name, reasoning_spec

#: Lo que una API de proveedor lista y no conversa: voz, transcripción, vectores, imágenes.
_NOT_CHAT = re.compile(r"tts|asr|whisper|voice|embed|rerank|image", re.IGNORECASE)


def model_catalog(connections: Any, environ: Mapping[str, str] | None = None) -> dict[str, Any]:
    """Los modelos que se le pueden elegir a un bot, con sus referencias.

    Returns:
        `local`: el modelo local; `cloud`: uno por modelo de cada conexión con
        clave; `cloud_default`: a qué modelo equivale la referencia `cloud` (la
        conexión activa con su modelo), o None si no hay.
    """
    env = environ if environ is not None else os.environ
    model = (env.get("DAIMON_LLM_MODEL") or DEFAULT_LLAMA_MODEL) if environ is not None else active_model_id()
    local = {"ref": "local", "model": model, "provider": None, "variants": []}
    cloud: list[dict[str, Any]] = []
    cloud_default: str | None = None
    for public in connections.list() if connections is not None else []:
        connection = connections.get(public["id"])
        if connection is None or not public["api_key_configured"]:
            continue
        listed = [connection.default_model, *connection.models]
        free = set(getattr(connection, "free_models", ()) or ())
        for model in dict.fromkeys(m for m in listed if m and not _NOT_CHAT.search(m)):
            # El nombre real, el mismo que muestra la charla: el id no dice qué versión es.
            name = models_dev_name(connection.provider, model)
            cloud.append(
                {
                    "ref": f"connection:{connection.id}/{model}",
                    "model": model,
                    "provider": connection.provider,
                    "variants": reasoning_spec(connection.provider, model).variants,
                    # Sólo en los gratis: el selector los junta bajo su título, con el aviso de los datos.
                    **({"free": True} if model in free else {}),
                    **({"name": name} if name else {}),
                }
            )
        if public["active"]:
            cloud_default = f"connection:{connection.id}/{connection.default_model}"
    # `cloud` equivale a la conexión activa con su modelo, sólo si ese modelo está en la lista.
    if cloud_default not in {option["ref"] for option in cloud}:
        cloud_default = None
    return {"local": local, "cloud": cloud, "cloud_default": cloud_default}
