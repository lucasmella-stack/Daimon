"""Lo que ve la computadora del emparejamiento: el QR, los teléfonos y quitarlos.

Viven en el host de siempre (sólo esta máquina), no en la puerta del teléfono: un teléfono
emparejado no puede pedir un código nuevo ni ver o quitar a los otros.
"""

from __future__ import annotations

import json
import os
import socket
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException

from ..paths import data_dir
from .store import PhoneStore

DEFAULT_PORT = 8190
_LOOPBACK = {"127.0.0.1", "::1", "localhost"}
_TRUE = {"1", "true", "yes", "on"}


def door_enabled() -> bool:
    return os.environ.get("DAIMON_PHONE_DOOR", "").strip().lower() in _TRUE


def door_port() -> int:
    return int(os.environ.get("DAIMON_PHONE_PORT", str(DEFAULT_PORT)))


def door_bind() -> str:
    """Sólo esta máquina si nadie eligió otra cosa: el teléfono entra por el relevo. Abrirla a una red se escribe."""
    return os.environ.get("DAIMON_PHONE_BIND", "").strip() or "127.0.0.1"


def _default_interface(route_table: str) -> str | None:
    """La interfaz de la ruta por defecto en la tabla principal de Linux (`/proc/net/route`).

    Una VPN como Cloudflare WARP se lleva el tráfico de salida con su propia tabla, pero la
    principal sigue diciendo por dónde está la red de casa.
    """
    for line in route_table.splitlines()[1:]:
        fields = line.split()
        if len(fields) > 3 and fields[1] == "00000000" and int(fields[3], 16) & 0x2:
            return fields[0]
    return None


def _ipv4_of(interface: str) -> str | None:
    try:
        import fcntl  # sólo Linux/macOS; en Windows queda el respaldo de `lan_address`
        import struct
    except ImportError:
        return None

    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        packed = fcntl.ioctl(probe.fileno(), 0x8915, struct.pack("256s", interface[:15].encode()))  # SIOCGIFADDR
    except OSError:
        return None
    finally:
        probe.close()
    return socket.inet_ntoa(packed[20:24])


def lan_address() -> str | None:
    """La dirección de esta computadora en la red de casa.

    Primero, la de la interfaz de la ruta por defecto (Linux). Si no se puede leer, la de
    salida que elige un socket UDP «conectado», que no manda ningún paquete; con una VPN
    prendida esa puede ser la del túnel (9/11: daba la de WARP en vez de la del wifi).
    """
    try:
        with open("/proc/net/route", encoding="utf-8") as table:
            interface = _default_interface(table.read())
    except OSError:
        interface = None
    if interface:
        address = _ipv4_of(interface)
        if address and not address.startswith("127."):
            return address
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("192.0.2.1", 9))
        address = probe.getsockname()[0]
    except OSError:
        return None
    finally:
        probe.close()
    return None if address.startswith("127.") else address


def door_url() -> str | None:
    """Adónde le habla el teléfono: `DAIMON_PHONE_URL` si está, si no la red de casa.

    Una puerta que escucha sólo en esta máquina no se alcanza por la red: ahí se entra por el relevo.
    """
    explicit = os.environ.get("DAIMON_PHONE_URL", "").strip().rstrip("/")
    if explicit:
        return explicit
    if door_bind().strip() in _LOOPBACK:
        return None
    address = lan_address()
    return f"http://{address}:{door_port()}" if address else None


def relay_for_qr() -> dict[str, str] | None:
    """El relevo para el QR: `https://<servidor>`, el id de la PC y su llave pública.

    Hace falta `DAIMON_RELAY_URL` (la que usa host-rs, `wss://…/v1/relay/pc`) y la identidad que host-rs crea en
    `<datos>/relay/identity.json`. Sin las dos, `None`: el QR de siempre. De ese archivo sólo se leen las partes
    públicas.
    """
    raw = os.environ.get("DAIMON_RELAY_URL", "").strip()
    parsed = urlsplit(raw)
    if parsed.scheme not in ("ws", "wss") or not parsed.netloc:
        return None
    try:
        identity = json.loads((data_dir() / "relay" / "identity.json").read_text(encoding="utf-8"))
        pc, pk = identity["pc_id"], identity["public_key"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if not (isinstance(pc, str) and isinstance(pk, str) and pc and pk):
        return None
    scheme = "https" if parsed.scheme == "wss" else "http"
    return {"relay": f"{scheme}://{parsed.netloc}", "pc": pc, "pk": pk}


def allow_relay() -> None:
    """Deja que host-rs se conecte al relevo: lo espera en `<datos>/relay/enabled` (`services/host-rs/src/relay.rs`).

    Hasta que alguien quiere usar el teléfono, esta PC no sale a ningún servidor.
    """
    folder = data_dir() / "relay"
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    (folder / "enabled").touch()


def build_phone_router(store: PhoneStore) -> APIRouter:
    router = APIRouter()
    if store.devices():
        allow_relay()

    @router.get("/v1/phone")
    def phone_status() -> dict[str, Any]:
        return {
            "enabled": door_enabled(),
            "url": door_url(),
            "devices": store.devices(),
            "permissions": store.permissions(),
        }

    @router.put("/v1/phone/permissions")
    def set_permissions(body: dict[str, Any]) -> dict[str, Any]:
        """Lo que el teléfono puede hacer. Sólo desde esta máquina: la puerta no deja pasar esta ruta."""
        try:
            return store.set_permissions(body)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.post("/v1/phone/pairing-code")
    def pairing_code() -> dict[str, Any]:
        if not door_enabled():
            raise HTTPException(409, "La puerta del teléfono está apagada (DAIMON_PHONE_DOOR=1 en services/host/.env).")
        url = door_url()
        relay = relay_for_qr()
        if url is None and relay is None:
            if door_bind().strip() in _LOOPBACK:
                raise HTTPException(
                    409,
                    "Falta por dónde entrar: DAIMON_RELAY_URL o DAIMON_PHONE_BIND en services/host/.env (docs/guides).",
                )
            raise HTTPException(409, "No encuentro la red de casa: ¿la computadora está conectada al wifi?")
        if relay is not None:
            allow_relay()
        code, expires_at = store.new_code(now=datetime.now(UTC))
        # Lo que lleva el QR: versión, adónde ir y el código. Con el relevo, además, adónde ir desde afuera y la
        # llave pública con que el teléfono le cifra a esta PC. Nada más.
        data: dict[str, Any] = {"daimon": 2 if relay else 1}
        if url is not None:
            data["url"] = url
        data["code"] = code
        if relay:
            data.update(relay)
        qr = json.dumps(data, separators=(",", ":"))
        return {"url": url, "expires_at": expires_at, "qr": qr}

    @router.delete("/v1/phone/devices/{device_id}")
    def remove_device(device_id: str) -> dict[str, Any]:
        if not store.revoke(device_id, now=datetime.now(UTC)):
            raise HTTPException(404, "Ese teléfono ya no está emparejado.")
        return {"ok": True}

    return router
