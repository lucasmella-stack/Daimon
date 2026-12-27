"""Si el portal de la pantalla no abre, Hablationx no arranca una sesión ciega: en Wayland no hay respaldo."""

from __future__ import annotations

import asyncio

import pytest
from fastapi import HTTPException

from daimon_host.hablationx import manager as manager_mod
from daimon_host.hablationx.capture import ComputerSessionScreenSource
from daimon_host.hablationx.session import SessionConfig


class BrokenPortal(manager_mod.PortalStream):
    def __init__(self, *args, **kwargs) -> None:
        self.closed = False

    async def connect(self) -> None:
        raise RuntimeError("el portal no respondió")

    async def close(self) -> None:
        self.closed = True


@pytest.fixture
def broken_portal(monkeypatch):
    portal = BrokenPortal()
    monkeypatch.setattr(manager_mod, "default_source", lambda *a, **k: portal)
    return portal


def test_en_wayland_sin_portal_avisa_en_vez_de_abrir_a_ciegas(monkeypatch, broken_portal):
    monkeypatch.setenv("WAYLAND_DISPLAY", "wayland-0")
    manager = manager_mod.HablationxManager()

    with pytest.raises(HTTPException) as caught:
        asyncio.run(manager._open_default_capture(SessionConfig()))

    assert caught.value.status_code == 503
    assert "portal" in caught.value.detail
    assert broken_portal.closed


def test_sin_wayland_y_con_mss_cae_a_la_captura_de_respaldo(monkeypatch, broken_portal):
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    monkeypatch.setattr(manager_mod, "screenshot_backend_available", lambda: True)
    manager = manager_mod.HablationxManager()

    source, _hands = asyncio.run(manager._open_default_capture(SessionConfig()))

    assert isinstance(source, ComputerSessionScreenSource)


def test_sin_mss_tampoco_hay_respaldo(monkeypatch, broken_portal):
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    monkeypatch.setattr(manager_mod, "screenshot_backend_available", lambda: False)
    manager = manager_mod.HablationxManager()

    with pytest.raises(HTTPException):
        asyncio.run(manager._open_default_capture(SessionConfig()))
