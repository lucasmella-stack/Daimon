"""Hook bus minimal para extender el runtime sin tocar el loop principal."""

from __future__ import annotations

import inspect
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Literal

HookEvent = Literal["session_start", "turn_end", "session_end", "tool_called"]
HookPayload = dict[str, object]
HookHandler = Callable[[HookEvent, HookPayload], Awaitable[None] | None]


@dataclass
class HookBus:
    _handlers: dict[HookEvent, list[HookHandler]] = field(default_factory=dict)

    def on(self, event: HookEvent, handler: HookHandler) -> None:
        self._handlers.setdefault(event, []).append(handler)

    async def emit(self, event: HookEvent, **payload: object) -> None:
        for handler in list(self._handlers.get(event, [])):
            result = handler(event, payload)
            if inspect.isawaitable(result):
                await result
