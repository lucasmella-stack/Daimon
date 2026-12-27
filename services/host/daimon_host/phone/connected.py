"""El bloque «Conectado» del Cerebro del teléfono.

Lo mismo que la barra del Cerebro del escritorio (`KernelSidebarStatus`): el modelo local, la nube, la
voz, Whisper y con qué contesta el chat. El escritorio sondea voz y Whisper directo en esta máquina; el
teléfono no llega a esos puertos, así que los sondea el host, con el mismo criterio y un tope corto.
"""

from __future__ import annotations

import asyncio
import os
from typing import Any

import httpx

VOICE_URL = os.environ.get("DAIMON_VOICE_URL", "http://127.0.0.1:7869")
WHISPER_URL = os.environ.get("DAIMON_WHISPER_URL", "http://127.0.0.1:8001")
#: Lo mismo que espera el escritorio (`probeWhisperServer`): un servicio que tarda más está caído.
PROBE_TIMEOUT_S = 1.5


def local_line(local: Any) -> dict[str, Any]:
    """El modelo local activo y si contesta, como `pingLocalModel` del escritorio.

    Con selector de modelos: el activo, listo si no está cambiando y está cargado (Ollama carga al
    pedir, así que cuenta como listo). Sin selector: lo que sirve llama-server.
    """
    models = local.local_models() if callable(getattr(local, "local_models", None)) else []
    active = next((m for m in models if m.get("active")), None)
    if active is not None:
        switch = getattr(getattr(local, "switch", None), "public", None)
        switching = callable(switch) and (switch() or {}).get("state") == "switching"
        up = not switching and (active.get("provider") == "ollama" or bool(active.get("loaded")))
        return {"status": "up" if up else "down", "model": active.get("label") or active.get("id")}
    served = local.served_status() if callable(getattr(local, "served_status", None)) else None
    if isinstance(served, dict):
        return {"status": "up" if served.get("ready") else "down", "model": served.get("served")}
    return {"status": "down", "model": None}


async def _voice_up(client: httpx.AsyncClient) -> bool:
    try:
        res = await client.get(f"{VOICE_URL}/v1/health")
    except httpx.HTTPError:
        return False
    return res.is_success


async def _whisper_up(client: httpx.AsyncClient) -> bool:
    # Un pedido vacío: Whisper contesta 4xx si está vivo (el mismo sondeo que el dictado).
    try:
        res = await client.post(f"{WHISPER_URL}/inference", files={"_": ("", b"")})
    except httpx.HTTPError:
        return False
    return res.status_code < 500


async def services_up(timeout_s: float = PROBE_TIMEOUT_S) -> tuple[bool, bool]:
    """Si la voz y Whisper contestan, sondeados a la vez."""
    async with httpx.AsyncClient(timeout=timeout_s) as client:
        voice, stt = await asyncio.gather(_voice_up(client), _whisper_up(client))
    return voice, stt


def team_line(local: Any) -> dict[str, Any] | None:
    """El equipo local (primario y auxiliar) y si está listo; `None` sin equipo local."""
    status = local.team_status() if callable(getattr(local, "team_status", None)) else None
    if not isinstance(status, dict):
        return None
    return {"ready": bool(status.get("ready")), "primary": status.get("primary"), "helper": status.get("helper")}


def cloud_line(cloud: dict[str, Any]) -> dict[str, Any]:
    """La nube sin lo que no hace falta afuera (URL, si hay clave)."""
    return {
        "configured": bool(cloud.get("configured")),
        "provider": cloud.get("provider") or cloud.get("backend"),
        "model": cloud.get("model"),
    }
