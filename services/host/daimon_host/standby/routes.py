"""Las rutas del servidor que contesta con la PC apagada, y las de la PC que lo enlaza."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field

from ..chats.models import CLOUD_PREFIX, routing_for
from ..chats.store import ChatStore
from ..phone.routes import relay_for_qr
from ..phone.store import PhoneStore
from .link import StandbySync
from .relay_client import RelayError
from .wire import MirrorSync, PhoneCode


class StandbyConnect(BaseModel):
    code: str = Field(max_length=2000)
    #: Copiar también las charlas que ya había; si no, sólo las que se muevan desde ahora.
    history: bool = False


def server_routing(ref: str | None, effort: str | None) -> dict[str, Any]:
    """En el servidor contesta siempre la nube: no hay modelo local, aunque el teléfono lo tenga elegido."""
    if ref and ref.startswith(CLOUD_PREFIX):
        return routing_for(ref, effort)
    return {"routing_mode": "cloud"}


def server_speech(_text: str) -> bytes:
    """La voz corre en la PC."""
    raise RuntimeError("la voz necesita la PC prendida.")


def server_code(phones: PhoneStore, *, owner: bool = False, phone: str | None = None) -> dict[str, Any]:
    """Un código de un uso para este servidor; `owner`, el de la PC que lo enlaza. Sólo por el relevo: no tiene una casa a dónde ir.

    Raises:
        RuntimeError: Si el servidor todavía no salió al relevo.
    """
    relay = relay_for_qr()
    if relay is None:
        raise RuntimeError("Este servidor todavía no tiene su identidad en el relevo.")
    code, expires_at = phones.new_code(now=datetime.now(UTC), owner=owner, phone=phone)
    qr = json.dumps({"daimon": 2, "code": code, **relay}, separators=(",", ":"))
    return {"qr": qr, "expires_at": expires_at}


def build_mirror_router(chats: ChatStore, phones: PhoneStore) -> APIRouter:
    """Lo que el servidor le contesta a la PC. La puerta sólo se lo deja pedir a ella (`PhoneDoor`)."""
    router = APIRouter()

    @router.post("/v1/mirror/sync")
    def mirror_sync(body: MirrorSync) -> dict[str, Any]:
        if body.phones is not None:
            phones.keep_phones(body.phones, now=datetime.now(UTC))
        chats.merge([chat.model_dump() for chat in body.chats], body.gone)
        return {"changes": chats.changes(body.since)}

    @router.post("/v1/mirror/phone-code")
    def phone_code(body: PhoneCode) -> dict[str, Any]:
        try:
            return server_code(phones, phone=body.phone)
        except RuntimeError as exc:
            raise HTTPException(409, str(exc)) from exc

    return router


def build_standby_router(sync: StandbySync) -> APIRouter:
    """En la PC: ver, enlazar y soltar el servidor; y el código que pide un teléfono ya emparejado."""
    router = APIRouter()

    def _status() -> dict[str, Any]:
        link = sync.link()
        return {
            "connected": link is not None,
            "relay": link.relay if link else None,
            "synced_at": datetime.fromtimestamp(sync.synced_at, UTC).isoformat() if sync.synced_at else None,
            "error": sync.error,
        }

    @router.get("/v1/standby")
    def standby_status() -> dict[str, Any]:
        return _status()

    @router.post("/v1/standby")
    def standby_connect(body: StandbyConnect) -> dict[str, Any]:
        try:
            sync.connect(body.code.strip(), history=body.history)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except RelayError as exc:
            raise HTTPException(502, str(exc)) from exc
        return _status()

    @router.delete("/v1/standby")
    def standby_disconnect() -> dict[str, Any]:
        sync.disconnect()
        return _status()

    @router.get("/v1/phone/standby")
    def phone_standby_id() -> dict[str, Any]:
        """Qué servidor tiene esta PC: el teléfono pide un código sólo si no es el que ya conoce."""
        link = sync.link()
        return {"pc": link.pc if link else None}

    @router.post("/v1/phone/standby")
    def phone_standby(x_daimon_device: Annotated[str | None, Header()] = None) -> dict[str, Any]:
        # La puerta dice qué teléfono pregunta (`PhoneDoor`); él no lo puede elegir.
        if not x_daimon_device:
            raise HTTPException(403, "Esto lo pide un teléfono emparejado.")
        try:
            code = sync.phone_code(x_daimon_device)
        except RelayError as exc:
            raise HTTPException(502, str(exc)) from exc
        if code is None:
            raise HTTPException(404, "Esta PC no tiene un servidor que conteste por ella.")
        return code

    return router
