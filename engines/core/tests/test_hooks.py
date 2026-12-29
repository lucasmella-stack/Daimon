"""Tests para HookBus."""

from __future__ import annotations

import pytest

from daimon_core.hooks import HookBus, HookEvent, HookPayload


@pytest.mark.asyncio
async def test_hook_bus_runs_sync_and_async_handlers() -> None:
    bus = HookBus()
    seen: list[tuple[str, str]] = []

    def sync_handler(event: HookEvent, payload: HookPayload) -> None:
        seen.append((event, str(payload["reply"])))

    async def async_handler(event: HookEvent, payload: HookPayload) -> None:
        seen.append((event, str(payload["reply"]).upper()))

    bus.on("turn_end", sync_handler)
    bus.on("turn_end", async_handler)

    await bus.emit("turn_end", reply="hola")

    assert seen == [("turn_end", "hola"), ("turn_end", "HOLA")]


@pytest.mark.asyncio
async def test_hook_bus_ignores_events_without_handlers() -> None:
    bus = HookBus()
    await bus.emit("session_end", history_len=3)
