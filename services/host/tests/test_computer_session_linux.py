"""ComputerSession en Linux: los ojos por AT-SPI, con el mismo contrato que en Windows."""

from __future__ import annotations

from fastapi.testclient import TestClient

from daimon_host import computer_session, linux_eyes
from daimon_host.computer_session import ComputerSession

SNAP = {
    "window": "Editor de texto",
    "app": "gnome-text-editor",
    "elements": [
        {"ref": 1, "type": "push button", "name": "Guardar", "x": 100, "y": 50, "w": 80, "h": 30},
        {"ref": 2, "type": "entry", "name": "Buscar", "x": 300, "y": 50, "w": 200, "h": 30},
    ],
    "pointed": None,
}


def linux_session(monkeypatch, snap=SNAP):
    monkeypatch.setattr(computer_session.sys, "platform", "linux")
    seen: list = []

    def fake_snapshot(point=None):
        seen.append(point)
        return snap

    monkeypatch.setattr(linux_eyes, "snapshot", fake_snapshot)
    return ComputerSession(), seen


def test_en_linux_lee_por_atspi_y_le_pasa_el_punto(monkeypatch):
    session, seen = linux_session(monkeypatch)

    snap = session.snapshot(point=(320, 60))

    assert seen == [(320, 60)]
    assert snap["window"] == "Editor de texto" and len(snap["elements"]) == 2


def test_el_centro_de_un_control_sale_de_su_caja(monkeypatch):
    session, _ = linux_session(monkeypatch)
    session.snapshot()

    assert session.center_of(1) == (140, 65)
    assert session.center_of(2) == (400, 65)
    assert session.center_of(9) is None
    assert session.element(2)["name"] == "Buscar"


def test_la_ruta_del_snapshot_devuelve_el_texto_de_la_ventana(monkeypatch):
    from daimon_host.server import create_app

    session, _ = linux_session(monkeypatch)
    monkeypatch.setattr(computer_session, "_singleton", session)

    response = TestClient(create_app()).get("/v1/computer/snapshot")

    assert response.status_code == 200
    assert response.json()["elements"][0]["name"] == "Guardar"
