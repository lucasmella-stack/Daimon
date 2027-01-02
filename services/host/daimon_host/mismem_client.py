"""Best-effort misMEM client — Daimon's persistent memory over MCP (HTTP).

misMEM is an MCP server reachable over streamable HTTP. Daimon recalls relevant
memories before answering and saves the exchange after, so it remembers across
sessions. Recall searches the whole memory (every project, not just Daimon's
chats); saving stays in the ``daimon`` scope. The client is:

  - Disabled (no-op) unless DAIMON_MISMEM_URL and DAIMON_MISMEM_AUTH are set, so
    nothing breaks when memory isn't configured.
  - Local first: with ``start_local`` the copy in this computer (``local_memory``) answers,
    in milliseconds and without internet; the server is the fallback.
  - Best-effort: every call swallows errors and returns empty/None. Memory must
    never block or break a chat turn.

Config (never hardcode the token — it's a secret):
  DAIMON_MISMEM_URL   e.g. https://memoria.example.com/mcp
  DAIMON_MISMEM_AUTH  the full Authorization header value (e.g. "Basic <b64>")
  DAIMON_MISMEM_PRIVATE_SCOPES  comma-separated scopes that hold personal things;
                      they are recalled only for a prompt that cannot reach a cloud model

SEGUNDO CLIENTE DE misMEM EN EL REPO — Y DIVERGEN
=================================================
`engines/core/daimon_core/memory_client.py::MemoryClient` (+ `mcp_tools.py`)
habla con el MISMO servidor misMEM, pero por otro camino:

    acá (host)                      engines/core
    ----------                      ------------
    JSON-RPC a mano sobre urllib    SDK oficial de MCP (streamablehttp_client)
    parsea frames SSE a mano        lo hace el SDK
    recall() -> list[str]           recall() -> list[RecallHit]
    lee  hit["text"]                lee  hit["body"]   <-- ¡MISMO campo, otro nombre!
    sin healthcheck                 healthcheck HTTP /healthz

El `text` vs `body` es la divergencia concreta y la trampa: si el formato de
respuesta de misMEM cambia, UNO de los dos se rompe en silencio (acá el fallo se
traga en un `except` y la memoria simplemente deja de recordar, sin un log).

No los unifiqué a propósito: este cliente es síncrono y stdlib-only (el host
declara `dependencies = []`), y `MemoryClient` es async y depende del SDK de MCP.
Unificar implica volver async el turno de chat del host — demasiado radio de
explosión para un servicio que Lucas usa todos los días.

Regla: **si tocás el contrato de recall/save acá, tocá también
`engines/core/daimon_core/memory_client.py`** — y viceversa. Verificá el nombre
del campo (`text`/`body`) en los dos.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .local_memory import LocalMemory
from .mcp_http import McpHttpClient, parse_mcp_response

logger = logging.getLogger(__name__)

# Cuánto de la pregunta viaja a misMEM: lo que sigue ya no cambia qué se encuentra.
_MAX_QUERY_CHARS = 300

# Ámbitos de misMEM que guardan cosas de la persona y no de un proyecto. El recuerdo busca
# en toda la memoria, y un prompt que puede terminar en un modelo de nube no los lleva.
_DEFAULT_PRIVATE_SCOPES = ("personal",)
# Cuánto se saltea al servidor después de una falla, si la copia puede contestar: en un túnel cada
# pregunta esperaba el tope entero.
_OFFLINE_S = 60.0
# Al dejar afuera lo personal se piden más resultados, para no devolver menos de lo pedido.
_PRIVATE_OVERFETCH = 3


def _saved_on(created_at: object) -> str | None:
    """La fecha de un recuerdo; misMEM la da en milisegundos o en ISO según su edad."""
    try:
        if isinstance(created_at, (int, float)):
            return datetime.fromtimestamp(created_at / 1000, tz=UTC).date().isoformat()
        if isinstance(created_at, str):
            return datetime.fromisoformat(created_at.replace("Z", "+00:00")).date().isoformat()
    except (ValueError, OverflowError, OSError):
        pass  # una fecha con otra forma: el recuerdo se muestra igual, sin fecha
    return None


def private_scopes() -> tuple[str, ...]:
    """Los ámbitos personales: `DAIMON_MISMEM_PRIVATE_SCOPES` (separados por coma) o los de fábrica."""
    raw = os.environ.get("DAIMON_MISMEM_PRIVATE_SCOPES")
    if raw is None:
        return _DEFAULT_PRIVATE_SCOPES
    return tuple(part.strip().rstrip("/") for part in raw.split(",") if part.strip())


def is_private_scope(scope: str | None) -> bool:
    """`personal` cubre `personal` y `personal/diario`, no `personalizado`."""
    if not scope:
        return False
    return any(scope == prefix or scope.startswith(prefix + "/") for prefix in private_scopes())


_VIEWER_ENDPOINTS = frozenset({"stats", "recent", "search"})
_MAX_VIEWER_RESPONSE_BYTES = 2 * 1024 * 1024


class MisMemViewerError(RuntimeError):
    """Safe, non-secret failure raised by the read-only viewer proxy."""

    def __init__(self, message: str, *, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


def load_mismem_mcp_config(path: str | Path | None = None) -> bool:
    """Load misMEM URL/auth from Claude's MCP config without exposing secrets.

    Explicit ``DAIMON_MISMEM_*`` variables always win. This gives Linux and
    direct ``python -m daimon_host.server`` launches the same behavior that the
    PowerShell production launcher already had.
    """
    if os.environ.get("DAIMON_MISMEM_URL") and os.environ.get("DAIMON_MISMEM_AUTH"):
        return True

    target = Path(path) if path is not None else Path.home() / ".claude.json"
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False

    server = (data.get("mcpServers") or {}).get("mismem") or {}
    url = str(server.get("url") or "").strip()
    auth = str((server.get("headers") or {}).get("Authorization") or "").strip()
    if not url or not auth:
        return False
    os.environ.setdefault("DAIMON_MISMEM_URL", url)
    os.environ.setdefault("DAIMON_MISMEM_AUTH", auth)
    return True


# El protocolo vive en `mcp_http`; el nombre viejo queda porque lo usan los tests.
_parse_mcp_response = parse_mcp_response


class MisMemClient:
    """Minimal MCP-over-HTTP client for misMEM's recall/mem_save tools."""

    def __init__(
        self,
        url: str | None = None,
        auth: str | None = None,
        *,
        scope: str = "daimon",
        timeout: float = 5.0,
    ) -> None:
        # Keep ``None`` as "read the environment when used", instead of eagerly
        # resolving it here.  The host imports this module before ``run()`` loads
        # services/host/.env; eager resolution left the module-level client
        # disabled for the lifetime of the process even after the env was loaded.
        self._url_override = url.strip() if url is not None else None
        self._auth_override = auth.strip() if auth is not None else None
        self.scope = scope
        self.timeout = timeout
        self._status_lock = threading.Lock()
        self._last_probe_at = 0.0
        self._reachable: bool | None = None
        self._last_error: str | None = None
        self._failed_at = 0.0
        self.local: LocalMemory | None = None

    def start_local(self) -> bool:
        """Prende la copia de esta compu; desde ahí se busca y se guarda primero en ella."""
        if not self.enabled:
            return False
        local = LocalMemory(self.url, self.auth)
        self.local = local if local.start() else None
        return self.local is not None

    @property
    def url(self) -> str:
        if self._url_override is not None:
            return self._url_override
        return os.environ.get("DAIMON_MISMEM_URL", "").strip()

    @property
    def auth(self) -> str:
        if self._auth_override is not None:
            return self._auth_override
        return os.environ.get("DAIMON_MISMEM_AUTH", "").strip()

    @property
    def enabled(self) -> bool:
        return bool(self.url and self.auth)

    def _rpc(self, method: str, params: dict[str, Any]) -> dict:
        # misMEM no tiene sesión: cada pedido va solo, sin `initialize`.
        client = McpHttpClient(self.url, headers={"Authorization": self.auth}, timeout=self.timeout)
        try:
            parsed = client.rpc(method, params)
        except (urllib.error.URLError, OSError, ValueError) as exc:
            with self._status_lock:
                self._failed_at = time.monotonic()
                self._reachable = False
                self._last_error = f"{type(exc).__name__}: {exc}"[:240]
            raise

        with self._status_lock:
            self._reachable = True
            self._last_error = None
        return parsed

    def _local_call(self, params: dict[str, Any]) -> dict | None:
        """La respuesta de la copia de esta compu, o `None` si no pudo contestar."""
        local = self.local
        if local is None:
            return None
        try:
            client = McpHttpClient(local.url, headers={"Authorization": local.auth}, timeout=self.timeout)
            answer = client.rpc("tools/call", params)
        except (urllib.error.URLError, OSError, ValueError) as exc:
            logger.warning("la copia local de misMEM no contestó: %s", exc)
            return None
        if "result" not in answer or answer["result"].get("isError"):
            logger.warning("la copia local de misMEM contestó con un error")
            return None
        return answer

    def _tool_call(self, name: str, arguments: dict) -> dict:
        """Primero la copia de esta compu, y el servidor de respaldo.

        Mientras la copia no sabe buscar por significado (la primera vez tarda) es al revés: el
        servidor encuentra más, y la copia contesta si no hay red. Guardar va siempre a la copia, que
        lo sube sola.
        """
        params = {"name": name, "arguments": arguments}
        local = self.local
        if local is None:
            return self._rpc("tools/call", params)
        local.revive()
        ready = local.ready()
        offline = self._reachable is False and time.monotonic() - self._failed_at < _OFFLINE_S
        first = local.alive if name == "mem_save" else ready and (local.semantic or offline)
        if first and (answer := self._local_call(params)) is not None:
            return answer
        try:
            return self._rpc("tools/call", params)
        except (urllib.error.URLError, OSError, ValueError):
            answer = self._local_call(params) if ready and not first else None
            if answer is None:
                raise
            return answer

    def viewer_json(self, endpoint: str, params: dict[str, str | int | None] | None = None) -> dict[str, Any]:
        """Fetch one allow-listed, read-only endpoint from the misMEM viewer.

        Authentication remains server-side.  Callers cannot provide a URL or
        path, which prevents this convenience method from becoming an SSRF
        proxy when it is exposed through the Daimon host.
        """
        if endpoint not in _VIEWER_ENDPOINTS:
            raise ValueError(f"unsupported misMEM viewer endpoint: {endpoint}")
        if not self.enabled:
            raise MisMemViewerError("misMEM is not configured", status_code=503)

        parts = urllib.parse.urlsplit(self.url)
        query = urllib.parse.urlencode(
            {key: value for key, value in (params or {}).items() if value is not None and value != ""}
        )
        viewer_url = urllib.parse.urlunsplit((parts.scheme, parts.netloc, f"/api/{endpoint}", query, ""))
        request = urllib.request.Request(
            viewer_url,
            headers={
                "Accept": "application/json",
                "Authorization": self.auth,
                "User-Agent": "daimon-host",
            },
            method="GET",
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read(_MAX_VIEWER_RESPONSE_BYTES + 1)
            if len(raw) > _MAX_VIEWER_RESPONSE_BYTES:
                raise MisMemViewerError("misMEM viewer response is too large")
            payload = json.loads(raw.decode("utf-8", "replace"))
            if not isinstance(payload, dict):
                raise TypeError("expected a JSON object")
            return payload
        except urllib.error.HTTPError as exc:
            # Do not forward upstream bodies: they may contain implementation
            # details.  A 4xx here is a bad server-side credential/config.
            status = 503 if exc.code in {401, 403} else 502
            raise MisMemViewerError(
                "misMEM viewer authentication failed" if status == 503 else "misMEM viewer request failed",
                status_code=status,
            ) from exc
        except MisMemViewerError:
            raise
        except (
            urllib.error.URLError,
            OSError,
            TypeError,
            UnicodeError,
            ValueError,
        ) as exc:
            raise MisMemViewerError("misMEM viewer is unavailable") from exc

    def healthcheck(self, *, force: bool = False, cache_seconds: float = 30.0) -> bool:
        """Verify the configured MCP server without reading or writing memories."""
        if not self.enabled:
            with self._status_lock:
                self._reachable = False
                self._last_error = "misMEM is not configured"
            return False
        if self.local is not None and self.local.alive and self.local.probe() and self.local.ready():
            return True

        now = time.monotonic()
        with self._status_lock:
            if not force and self._reachable is not None and now - self._last_probe_at < cache_seconds:
                return self._reachable
            self._last_probe_at = now

        try:
            response = self._rpc("tools/list", {})
            tools = (response.get("result") or {}).get("tools") or []
            ok = any(tool.get("name") == "recall" for tool in tools)
            with self._status_lock:
                self._reachable = ok
                if ok:
                    self._last_error = None
                else:
                    self._reachable = False
                    self._last_error = "misMEM does not expose the recall tool"
            return ok
        except (urllib.error.URLError, OSError, ValueError, KeyError) as exc:
            with self._status_lock:
                self._reachable = False
                self._last_error = f"{type(exc).__name__}: {exc}"[:200]
            return False

    def status(self) -> dict[str, object]:
        """Return non-secret configuration and the last observed reachability."""
        local = self.local is not None and self.local.ready()
        with self._status_lock:
            return {
                "configured": self.enabled,
                "reachable": True if local else self._reachable,
                "last_error": self.local.sync_error if local else self._last_error,
                "local": local,
                "unsent": self.local.unsent if local else 0,
                "copy_error": self.local.sync_error if self.local is not None else None,
            }

    @staticmethod
    def _result_text(response: dict) -> str:
        content = (response.get("result") or {}).get("content") or []
        if content and isinstance(content[0], dict):
            return content[0].get("text", "")
        return ""

    def recall_hits(self, query: str, limit: int = 5, *, private: bool = False) -> list[dict[str, Any]]:
        """Memories relevant to `query` across the whole memory ([] if disabled/failed).

        Each hit keeps ``via``: ``"semantic"`` means misMEM matched it by meaning and
        it already passed misMEM's similarity cutoff; ``None`` means it shares the
        query's words.

        ``private`` lets personal scopes through (see ``private_scopes``). Pass it only
        when the prompt cannot leave the machine; left out, personal memories stay out.
        """
        if not self.enabled or not query.strip():
            return []
        try:
            response = self._tool_call(
                "recall",
                {"query": query.strip()[:_MAX_QUERY_CHARS], "limit": limit if private else limit * _PRIVATE_OVERFETCH},
            )
            data = json.loads(self._result_text(response) or "{}")
            hits = [hit for hit in data.get("hits", []) if private or not is_private_scope(hit.get("scope"))]
            return [
                {
                    "text": hit["text"],
                    "via": hit.get("via"),
                    "scope": hit.get("scope"),
                    "layer": hit.get("layer"),
                    "saved": _saved_on(hit.get("created_at")),
                }
                for hit in hits
                if hit.get("text")
            ][:limit]
        except (urllib.error.URLError, OSError, ValueError, KeyError) as exc:
            logger.warning("misMEM recall failed: %s", exc)
            return []

    def recall(self, query: str, limit: int = 5, *, private: bool = False) -> list[str]:
        """Texts of the memories relevant to `query` ([] if disabled/failed)."""
        return [hit["text"] for hit in self.recall_hits(query, limit, private=private)]

    def remember(self, title: str, content: str, *, scope: str | None = None) -> None:
        """Persist a memory (best-effort, synchronous).

        ``scope`` saves somewhere other than this client's scope: each bot keeps its
        own (``daimon/bot/<id>``) so its notes do not mix with Daimon's.
        """
        if not self.enabled or not content.strip():
            return
        try:
            self._tool_call(
                "mem_save",
                {
                    "title": title[:120] or "conversación",
                    "content": content[:4000],
                    "scope": (scope or "").strip() or self.scope,
                },
            )
        except (urllib.error.URLError, OSError, ValueError) as exc:
            logger.warning("misMEM remember failed: %s", exc)

    def remember_async(self, title: str, content: str, *, scope: str | None = None) -> None:
        """Fire-and-forget save so the chat turn never waits on memory."""
        if not self.enabled or not content.strip():
            return
        threading.Thread(target=self.remember, args=(title, content), kwargs={"scope": scope}, daemon=True).start()
