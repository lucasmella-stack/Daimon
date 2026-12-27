"""Orígenes de navegador confiables — la ÚNICA lista de este backend.

La consumen dos capas que tienen que estar de acuerdo sí o sí:

- el CORS de ``server.py`` (qué orígenes pueden leer respuestas): la lista de
  casa MÁS los nombres de tailnet, para la PWA y un navegador por Tailscale; y
- la loopback exemption de ``auth_middleware.py`` (quién pasa sin
  ``X-Daimon-Key``): SÓLO la lista de casa, y sólo si el ``Host`` es de esta
  máquina.

Las dos listas no son la misma a propósito. ``*.ts.net`` no es "de casa":
cualquiera publica una página ahí (Tailscale Funnel), y abierta en el navegador
de esta máquina llega por loopback. Mientras la exención aceptó esos orígenes,
esa página podía usar el host entero sin la key (2/10/2026).

Tener listas gemelas por servicio fue exactamente el bug que dejó a la app de
escritorio en Linux (esquema ``tauri://``) con todos los fetch muertos mientras
cada backend "ya estaba arreglado" por separado. Espeja
``services/host-rs/src/auth.rs::trusted_browser_origin`` — si agregás un origen
acá, agregalo allá.
"""

from __future__ import annotations

import os
import re

__all__ = [
    "ALLOWED_ORIGINS",
    "ALLOWED_ORIGIN_REGEX",
    "allowed_origin_regex",
    "local_browser_origin",
    "local_host_header",
    "trusted_browser_origin",
]

# Explicit local origins the Daimon shell is served from (no wildcard).
# The Capacitor Android WebView reports http(s)://localhost / capacitor://localhost.
ALLOWED_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    # Puerto del preview del shell servido por el lanzador (issue #265):
    # movido fuera del 5173, el default de Vite.
    "http://localhost:5273",
    "http://127.0.0.1:5273",
    "http://daimon.localhost",
    "https://daimon.localhost",
    "http://daimon.local",
    "https://daimon.local",
    # Tauri production windows are served from this WebView origin.
    "http://tauri.localhost",
    "https://tauri.localhost",
    # Linux (WebKitGTK) usa el ESQUEMA tauri://, no un subdominio http.
    "tauri://localhost",
    "http://localhost",
    "https://localhost",
    "capacitor://localhost",
]

# Tailscale MagicDNS hostnames (`host.tailnet-name.ts.net`), for the shell/PWA
# reaching the backend over a tailnet. Sólo CORS: quien llega desde ahí manda la
# key. Con `DAIMON_TAILNET` (p. ej. `tail1234.ts.net`) se acota al tailnet propio.
ALLOWED_ORIGIN_REGEX = r"https?://[a-z0-9-]+\.[a-z0-9.-]+\.ts\.net(:\d+)?"

# Los nombres con los que esta máquina se llama a sí misma. Un `Host` que no sea
# uno de estos y llegue por loopback es un dominio ajeno apuntado a 127.0.0.1
# (DNS rebinding) o un proxy que publica el host hacia afuera.
_LOCAL_HOSTNAMES = frozenset({"localhost", "127.0.0.1", "::1", "daimon.localhost", "daimon.local", "tauri.localhost"})


def allowed_origin_regex() -> str:
    """El patrón de CORS para tailnet: cualquiera, o sólo el de `DAIMON_TAILNET`."""
    tailnet = os.environ.get("DAIMON_TAILNET", "").strip().lower().strip(".")
    if not tailnet:
        return ALLOWED_ORIGIN_REGEX
    return rf"https?://[a-z0-9-]+\.{re.escape(tailnet)}(:\d+)?"


def local_browser_origin(origin: str) -> bool:
    """Si ``origin`` es una de las ventanas de casa (la lista exacta, sin tailnet)."""
    return origin in ALLOWED_ORIGINS


def trusted_browser_origin(origin: str) -> bool:
    """Si ``origin`` puede leer respuestas (CORS): de casa o un nombre de tailnet."""
    return origin in ALLOWED_ORIGINS or bool(re.fullmatch(allowed_origin_regex(), origin))


def local_host_header(host: str | None) -> bool:
    """Si el ``Host`` del pedido nombra a esta máquina (con o sin puerto).

    Sin ``Host`` (HTTP/1.0, algunos scripts) no hay navegador de por medio.
    """
    if not host:
        return True
    name = host.strip().lower()
    if name.startswith("["):  # [::1]:8082
        name = name[1:].split("]", 1)[0]
    elif name.count(":") == 1:
        name = name.split(":", 1)[0]
    return name in _LOCAL_HOSTNAMES
