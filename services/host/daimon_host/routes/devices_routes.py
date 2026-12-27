"""Push device registration + a manual test-send endpoint.

The Android app registers its FCM token here; `/v1/push/test` proves the
delivery pipeline end to end. Wiring the proactive scanners to auto-push is a
follow-up (who runs them periodically is still an open design decision — today
they only run on an explicit `/v1/proposals/scan`).
"""

from __future__ import annotations

from fastapi import APIRouter

from ..device_store import Device, DeviceStore
from ..push_sender import PushSender
from ..schemas import (
    DeviceRegisterRequest,
    DeviceUnregisterRequest,
    PushTestRequest,
)


def build_devices_router(
    store: DeviceStore | None = None,
    sender: PushSender | None = None,
) -> APIRouter:
    """Wire `/v1/devices*` and `/v1/push/test`. The store/sender are injectable
    so tests run against a temp file and a seamed sender."""
    router = APIRouter()
    device_store = store or DeviceStore()
    push_sender = sender or PushSender()

    @router.post("/v1/devices/register")
    def register_device(req: DeviceRegisterRequest) -> dict:
        added = device_store.register(Device(token=req.token, platform=req.platform, label=req.label))
        return {"registered": True, "new": added, "devices": len(device_store.list())}

    @router.post("/v1/devices/unregister")
    def unregister_device(req: DeviceUnregisterRequest) -> dict:
        removed = device_store.unregister(req.token)
        return {"removed": removed, "devices": len(device_store.list())}

    @router.get("/v1/devices")
    def list_devices() -> dict:
        # Tokens are opaque and not secret to the owner, but keep them short in
        # the listing — the count is what matters for debugging.
        devices = device_store.list()
        return {
            "count": len(devices),
            "devices": [{"platform": d.platform, "label": d.label, "token_suffix": d.token[-8:]} for d in devices],
            "push_configured": push_sender.is_configured(),
        }

    @router.post("/v1/push/test")
    def push_test(req: PushTestRequest) -> dict:
        result = push_sender.send_to_all(device_store.tokens(), req.title, req.body)
        # Prune any tokens FCM reported as stale so the list stays clean.
        for token in result.invalid_tokens:
            device_store.unregister(token)
        return {
            "sent": result.sent,
            "invalid_pruned": len(result.invalid_tokens),
            "skipped_reason": result.skipped_reason,
        }

    return router
