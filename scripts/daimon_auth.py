"""Shared-secret auth header for scripts that call host-rs / host-python.

Both backends check ``X-Daimon-Key`` on every route except ``/health`` once ``DAIMON_API_KEY`` is set -- see ``services/host-rs/src/auth.rs``
and ``services/host/daimon_host/auth_middleware.py``.

Por que existe este modulo: los clientes (shell, PWA, daemon, Android) ya mandan
el header via su propio ``hostHeaders()``, pero los scripts se quedaron afuera de
ese arreglo y pegaban 401 apenas se generaba la key. Un 401 aca no es ruidoso: el
smoke test lo reporta como "el stack esta roto" y el sync de buzones lo traga en
un catch, asi que la causa real queda invisible. Centralizar el header evita que
el proximo script nazca con el mismo agujero.
"""

from __future__ import annotations

import os

API_KEY_HEADER = "X-Daimon-Key"


def host_headers(api_key: str | None = None, *, content_type: str | None = None) -> dict[str, str]:
    """Build the headers a host-rs/host-python call needs.

    Args:
        api_key: Shared secret. Defaults to the ``DAIMON_API_KEY`` env var.
        content_type: Optional ``Content-Type`` to include (e.g. ``application/json``).

    Returns:
        Headers including ``X-Daimon-Key`` when a non-empty key is available.
        Omitting the header when there is no key mirrors the backends' fail-open
        default, so unconfigured local dev keeps working.
    """
    key = api_key if api_key is not None else os.environ.get("DAIMON_API_KEY", "")
    headers: dict[str, str] = {}
    if content_type:
        headers["Content-Type"] = content_type
    # Una key en blanco (o solo espacios) es lo mismo que no tener key: mandar el
    # header vacio haria fallar la comparacion en constante de tiempo con un 401.
    if key and key.strip():
        headers[API_KEY_HEADER] = key.strip()
    return headers
