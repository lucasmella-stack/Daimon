"""Lo que se ve en las fotos adjuntas a una corrida, en texto, para cualquier agente.

Los agentes de modelo ya las describían; el nativo (el de Work y el Editor) sólo veía «Imagen adjunta:
captura.png». Una sola definición para los dos.
"""

from __future__ import annotations

import asyncio
import base64
import logging
from typing import Any

logger = logging.getLogger(__name__)

CAPTION_LIMIT = 8000


async def describe_images(captioner: Any, attachments: list[dict[str, Any]] | None) -> str:
    """Un bloque con la descripción de cada imagen adjunta, o "" si no hay imágenes o no hay quién las mire.

    Una imagen que la visión no pudo mirar queda afuera con un aviso en el registro: no corta la corrida.
    """
    if captioner is None:
        return ""
    blocks: list[str] = []
    for attachment in attachments or []:
        if attachment.get("kind") != "image":
            continue
        encoded = base64.b64encode(attachment["data"]).decode("ascii")
        data_url = f"data:{attachment['content_type']};base64,{encoded}"
        try:
            caption = await asyncio.to_thread(captioner.caption, data_url)
        except Exception:  # noqa: BLE001 — sin visión la corrida sigue, con el nombre de la imagen.
            logger.warning("no se pudo describir la imagen adjunta %s", attachment.get("name"), exc_info=True)
            continue
        blocks.append(f"Transcripción visual de {attachment['name']}:\n{caption[:CAPTION_LIMIT]}")
    return "\n\n".join(blocks)
