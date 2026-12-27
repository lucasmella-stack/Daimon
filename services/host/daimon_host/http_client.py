"""Shared JSON-over-HTTP transport for host-rs clients.

:class:`CreAllucinationClient` es un wrapper fino sobre este transporte: POST de un
payload JSON a una ruta de host-rs y parseo de la respuesta, con un seam ``post_fn``
para que el flujo se pruebe sin host-rs vivo. El transporte vive acá para que cada
cliente sólo declare sus endpoints.
"""

from __future__ import annotations

import json
import urllib.request
from collections.abc import Callable

from .api_key import outbound_headers

# El puerto donde el stack levanta host-rs (`scripts/daimon` exporta
# DAIMON_HOST_PORT=8180). Estaba escrito a mano en cinco archivos con el valor
# 8080, que es el default histórico del binario de Rust y no el que se usa:
# cualquier script que no pasara por `scripts/daimon` hablaba con un puerto
# vacío y, como los errores se tragan para no romper el chat, fallaba en
# silencio. Esta constante es la única fuente; la variable de entorno manda.
DEFAULT_HOST_RS_PORT = 8180
DEFAULT_HOST_RS_URL = f"http://127.0.0.1:{DEFAULT_HOST_RS_PORT}"


def host_rs_url() -> str:
    """URL de host-rs: DAIMON_HOST_RS_URL si está, si no el default del stack."""
    import os

    return os.environ.get("DAIMON_HOST_RS_URL", DEFAULT_HOST_RS_URL).rstrip("/")


DEFAULT_TIMEOUT_SECS = 5.0

# Transport seam: (url, json_payload) -> parsed json response.
PostFn = Callable[[str, dict], dict]


class HostRsJsonClient:
    """Base for host-rs JSON clients: shared transport plus a test seam.

    Args:
        base_url: host-rs base URL (no trailing slash needed).
        post_fn: Test seam — callable(url, payload) -> dict that replaces the
            real HTTP transport. When provided, no socket is opened.
        timeout: Per-request timeout in seconds for the default transport.
    """

    def __init__(
        self,
        base_url: str = DEFAULT_HOST_RS_URL,
        *,
        post_fn: PostFn | None = None,
        timeout: float = DEFAULT_TIMEOUT_SECS,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._post = post_fn or self._http_post
        self._timeout = timeout

    def _http_post(self, url: str, payload: dict) -> dict:
        body = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=body,
            # host-rs exige X-Daimon-Key en TODO salvo /health y /api/auth/*. Sin
            # este header, correcciones y routing de spores devolvían 401 apenas se
            # configuraba la clave — y como los dos callers son best-effort, el
            # fallo era silencioso (se degradaba al modelo base sin avisar).
            headers=outbound_headers({"Content-Type": "application/json"}),
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=self._timeout) as resp:  # noqa: S310
            return json.loads(resp.read().decode("utf-8"))
