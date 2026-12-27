"""Single source of truth for the ``DAIMON_API_KEY`` shared secret.

Every place that *checks* the key (HTTP middleware, WebSocket handshakes) and
every place that *sends* it (outbound calls to host-rs) reads it from here.

El porqué: el bug recurrente de este repo es "existe un helper que hace lo
correcto pero nadie está obligado a usarlo" — así se colaron 46 llamadas sin
auth. Concentrar el secreto en un módulo con un único `outbound_headers()` hace
que agregar una llamada saliente sin auth sea un acto deliberado y visible en el
diff, no un olvido.

``DAIMON_API_KEY`` unset -> auth disabled (fail-open), igual que
``services/host-rs/src/auth.rs``: olvidarse de generar la clave nunca deja a
Lucas afuera de su propia máquina. Recién empieza a exigirla cuando existe, que
es exactamente el momento en que el host se expone más allá de localhost.
"""

from __future__ import annotations

import hmac
import ipaddress
import os

API_KEY_HEADER = "x-daimon-key"

# Query param / WS subprotocol fallbacks: a browser's `new WebSocket()` no puede
# mandar headers, así que el handshake acepta la clave por estos canales.
API_KEY_QUERY_PARAM = "key"


def local_bootstrap_allowed(client_host: str | None) -> bool:
    """Whether a loopback browser may retrieve the key locally.

    The endpoint is disabled unless setup explicitly opts in. It never trusts
    hostnames or forwarded headers: only the socket peer must be loopback.
    """
    if os.environ.get("DAIMON_LOCAL_BOOTSTRAP", "").lower() not in {
        "1",
        "true",
        "yes",
        "on",
    }:
        return False
    try:
        return ipaddress.ip_address(client_host or "").is_loopback
    except ValueError:
        return False


def expected_key() -> str:
    """The configured shared secret, or ``""`` when auth is disabled.

    Read per call (not cached at import) so tests can monkeypatch the env var
    without rebuilding the app.

    Returns:
        The trimmed ``DAIMON_API_KEY``, or an empty string when unset.
    """
    return os.environ.get("DAIMON_API_KEY", "").strip()


def auth_enabled() -> bool:
    """Whether a shared secret is configured (i.e. the host enforces auth)."""
    return bool(expected_key())


def key_matches(supplied: str | None) -> bool:
    """Constant-time check of a supplied key against the configured one.

    Args:
        supplied: The key presented by the caller (header, query param, or
            subprotocol). ``None`` is treated as an empty string.

    Returns:
        True when auth is disabled, or when ``supplied`` matches the secret.
    """
    expected = expected_key()
    if not expected:
        return True
    return hmac.compare_digest(supplied or "", expected)


def outbound_headers(base: dict[str, str] | None = None) -> dict[str, str]:
    """Headers for a call *from* this host *to* another Daimon service.

    host-rs enforces the same shared secret on everything except ``/health`` and
    ``/api/auth/*``. Sin este header, cada llamada saliente al host-rs (spores,
    correcciones, routing) devuelve 401 apenas se configura la clave — y como
    todas son best-effort, el fallo es SILENCIOSO.

    Args:
        base: Headers to extend (e.g. ``{"Content-Type": "application/json"}``).

    Returns:
        A new dict with the API key added when one is configured.
    """
    headers = dict(base or {})
    key = expected_key()
    if key:
        headers[API_KEY_HEADER] = key
    return headers
