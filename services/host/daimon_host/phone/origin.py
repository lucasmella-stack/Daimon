"""Si un pedido llegó por la puerta del teléfono, y de qué teléfono.

La puerta (`door.py`) anota el aparato emparejado en el estado del pedido (`scope["state"]`), que
nadie puede mandar desde afuera: a diferencia de una cabecera, no viaja en el pedido HTTP.
"""

from __future__ import annotations

from typing import Any

PHONE_DEVICE = "daimon_phone_device"


def mark_phone(scope: dict[str, Any], device_id: str) -> dict[str, Any]:
    """El mismo pedido, anotado como del teléfono `device_id`."""
    return {**scope, "state": {**(scope.get("state") or {}), PHONE_DEVICE: device_id}}


def phone_device(request: Any) -> str | None:
    """El aparato que mandó el pedido por la puerta del teléfono, o None si no vino por ahí."""
    state = request.scope.get("state") or {}
    device = state.get(PHONE_DEVICE)
    return device if isinstance(device, str) and device else None
