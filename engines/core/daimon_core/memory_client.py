"""Cliente fino a misMEM.

Compone `McpToolHub` para las llamadas MCP (sin duplicar la mecánica de
`streamable_http_client`). Mantiene healthcheck HTTP (/healthz) y atajos
tipados para `capture` y `recall` que el chat usa en su path auto.
"""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import httpx

from .config import MemoryEndpoint
from .mcp_tools import McpToolHub


@dataclass
class RecallHit:
    scope: str
    body: str
    score: float


ToolCaller = Callable[[str, dict[str, Any]], Awaitable[str]]
"""Recibe (tool_name, args) y devuelve el texto del primer content.

Inyectable en tests.
"""


class MemoryClient:
    def __init__(
        self,
        endpoint: MemoryEndpoint,
        timeout: float = 10.0,
        tool_caller: ToolCaller | None = None,
    ) -> None:
        self.endpoint = endpoint
        self.timeout = timeout
        headers = endpoint.auth_headers()
        self._http = httpx.AsyncClient(
            timeout=timeout, base_url=endpoint.url, headers=headers
        )
        self._hub = McpToolHub(endpoint.url, timeout=timeout, headers=headers)
        self._tool_caller: ToolCaller = tool_caller or self._hub.call

    async def aclose(self) -> None:
        await self._http.aclose()

    async def healthy(self) -> bool:
        try:
            r = await self._http.get("/healthz")
            if r.status_code != 200:
                return False
            return r.json().get("status") == "ok"
        except (httpx.HTTPError, ValueError):
            return False

    async def capture(self, scope: str, body: str) -> bool:
        try:
            await self._tool_caller("capture", {"scope": scope, "body": body})
            return True
        except Exception:
            return False

    async def recall(
        self,
        query: str,
        scope: str | None = None,
        limit: int = 5,
    ) -> list[RecallHit]:
        args: dict[str, Any] = {"query": query, "limit": limit}
        if scope:
            args["scope"] = scope
        try:
            text = await self._tool_caller("recall", args)
        except Exception:
            return []
        return _parse_recall_hits(text)


def _parse_recall_hits(text: str) -> list[RecallHit]:
    """Parsea `{ hits: [{scope, body, score}, ...] }` JSON. Robust ante shapes raros."""
    if not text:
        return []
    try:
        payload = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        return []
    hits_raw = payload.get("hits") if isinstance(payload, dict) else None
    if not isinstance(hits_raw, list):
        return []
    out: list[RecallHit] = []
    for h in hits_raw:
        if not isinstance(h, dict):
            continue
        out.append(
            RecallHit(
                scope=str(h.get("scope", "")),
                body=str(h.get("text", h.get("body", ""))),
                score=float(h.get("score", 0.0)),
            )
        )
    return out
