"""Tus sesiones del navegador, llevadas al navegador de la computadora de un bot.

Las cookies son las que ya importaste al navegador de Daimon (`cookies_navegador.py`). Sólo van las de
los sitios que elegís para ese bot. Se cifran como lo hace Chromium en Linux sin llavero (v10, la clave
fija de Chromium; el Chromium del bot usa `--password-store=basic`), con el SHA-256 del dominio
adelante desde la versión 24 de la base. La API de la computadora cierra su navegador y las escribe en
su perfil: el modelo nunca las ve.

Las cookies de sesión (sin vencimiento) Chromium las borra al abrir: van con `DURACION_SESION`.
"""

from __future__ import annotations

import base64
import hashlib
import time
from typing import Any

import httpx

from .bot_computers import ComputadoraError, Computadoras
from .cookies_navegador import BovedaCookies, _clave_v10, _es_del_dominio

#: Segundos entre 1601-01-01 (el comienzo de los relojes de Chromium) y 1970-01-01.
_DESDE_1601 = 11_644_473_600
DURACION_SESION = 7 * 24 * 3600
_SAMESITE = {"None": 0, "Lax": 1, "Strict": 2}


def _reloj_chromium(segundos: float) -> int:
    return int((segundos + _DESDE_1601) * 1_000_000)


def cifrar_v10(valor: str, host_key: str, *, con_hash: bool) -> bytes:
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    from cryptography.hazmat.primitives.padding import PKCS7

    plano = (hashlib.sha256(host_key.encode()).digest() if con_hash else b"") + valor.encode("utf-8")
    relleno = PKCS7(128).padder()
    plano = relleno.update(plano) + relleno.finalize()
    cifrador = Cipher(algorithms.AES(_clave_v10()), modes.CBC(b" " * 16)).encryptor()
    return b"v10" + cifrador.update(plano) + cifrador.finalize()


def filas(cookies: list[dict[str, Any]], version: int, *, ahora: float | None = None) -> list[dict[str, Any]]:
    """Las cookies (formato de Playwright) como filas de la base de Chromium, ya cifradas."""
    ahora = time.time() if ahora is None else ahora
    salida = []
    for c in cookies:
        expira = float(c.get("expires", -1) or -1)
        if 0 < expira < ahora:
            continue
        if expira <= 0:
            expira = ahora + DURACION_SESION
        segura = bool(c.get("secure"))
        host = str(c["domain"])
        salida.append(
            {
                "host_key": host,
                "name": str(c["name"]),
                "encrypted_value": base64.b64encode(
                    cifrar_v10(str(c.get("value", "")), host, con_hash=version >= 24)
                ).decode("ascii"),
                "path": str(c.get("path") or "/"),
                "expires_utc": _reloj_chromium(expira),
                "has_expires": 1,
                "is_persistent": 1,
                "is_secure": int(segura),
                "is_httponly": int(bool(c.get("httpOnly"))),
                "samesite": _SAMESITE.get(str(c.get("sameSite")), -1),
                "source_scheme": 2 if segura else 1,
                "source_port": 443 if segura else 80,
                "creation_utc": _reloj_chromium(ahora),
                "last_access_utc": _reloj_chromium(ahora),
                "last_update_utc": _reloj_chromium(ahora),
                "priority": 1,
            }
        )
    return salida


def llevar(
    computadoras: Computadoras,
    cookies: BovedaCookies,
    bot_id: str,
    dominios: list[str],
    *,
    transport: httpx.BaseTransport | None = None,
) -> dict[str, int]:
    """Lleva al navegador del bot las cookies de esos sitios. Devuelve cuántas por sitio."""
    importados = {d["domain"] for d in cookies.importados()}
    if not dominios or not set(dominios) <= importados:
        raise ComputadoraError("Elegí sitios que ya hayas traído a Daimon en Conexiones → Navegador.")
    if computadoras.control(bot_id) == "persona":
        raise ComputadoraError("Devolvele el control antes: para guardar las sesiones se cierra su navegador.")
    todas = cookies.todas()
    elegidas = [c for c in todas if any(_es_del_dominio(str(c.get("domain", "")).lstrip("."), d) for d in dominios)]
    direccion, token = computadoras.api(bot_id)
    with httpx.Client(
        base_url=direccion, timeout=60, trust_env=False, follow_redirects=False, transport=transport
    ) as cliente:
        cabeceras = {"Authorization": f"Bearer {token}"}
        respuesta = cliente.get("/cookies/version", headers=cabeceras)
        if respuesta.status_code != 200:
            raise ComputadoraError("El navegador de la computadora no está listo. Probá de nuevo.")
        version = int(respuesta.json().get("version", 0))
        respuesta = cliente.post("/cookies", json={"rows": filas(elegidas, version)}, headers=cabeceras)
        if respuesta.status_code == 409:
            raise ComputadoraError("Devolvele el control antes: para guardar las sesiones se cierra su navegador.")
        if respuesta.status_code != 200:
            raise ComputadoraError("No se pudieron guardar las sesiones en su navegador.")
    return {d: sum(1 for c in elegidas if _es_del_dominio(str(c.get("domain", "")).lstrip("."), d)) for d in dominios}
