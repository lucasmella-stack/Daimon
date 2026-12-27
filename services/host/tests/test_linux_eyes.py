"""Los ojos afuera en Linux: la ventana activa por AT-SPI, leída por un ayudante del Python del sistema."""

from __future__ import annotations

import json

import pytest

from daimon_host import linux_eyes

SALIDA = json.dumps(
    {
        "window": "Documento sin título - Editor de texto",
        "app": "gnome-text-editor",
        "elements": [
            {"type": "push button", "name": "Guardar", "x": 100, "y": 50, "w": 80, "h": 30},
            {"type": "entry", "name": "Buscar", "x": 300, "y": 50, "w": 200, "h": 30},
        ],
        "pointed": {"type": "entry", "name": "Buscar", "x": 300, "y": 50, "w": 200, "h": 30},
    }
)


def test_la_salida_del_ayudante_numera_los_elementos_en_orden():
    snap = linux_eyes.parse_helper_output(SALIDA)

    assert snap["window"].startswith("Documento sin título")
    assert [(e["ref"], e["name"]) for e in snap["elements"]] == [(1, "Guardar"), (2, "Buscar")]
    assert snap["pointed"]["name"] == "Buscar"
    assert "error" not in snap


@pytest.mark.parametrize("salida", ["", "no es json", "[]"])
def test_una_salida_vacía_o_rota_dice_por_qué_y_no_inventa_elementos(salida):
    snap = linux_eyes.parse_helper_output(salida)

    assert snap["elements"] == [] and snap["pointed"] is None
    assert snap["error"]


def test_snapshot_le_pasa_el_punto_señalado_al_ayudante(monkeypatch):
    seen: list[list[str]] = []

    def fake_run(args):
        seen.append(args)
        return SALIDA

    monkeypatch.setattr(linux_eyes, "_run_helper", fake_run)

    snap = linux_eyes.snapshot(point=(320, 60))

    assert seen == [["--point", "320", "60"]]
    assert snap["app"] == "gnome-text-editor"


def test_sin_pygobject_en_el_sistema_lo_dice(monkeypatch):
    monkeypatch.setattr(linux_eyes, "_run_helper", lambda args: "ERROR falta PyGObject (gi) en el Python del sistema")

    snap = linux_eyes.snapshot()

    assert snap["elements"] == [] and "PyGObject" in snap["error"]


def test_si_el_ayudante_no_arranca_o_vence_vuelve_como_error(monkeypatch):
    def boom(args):
        raise OSError("no existe /usr/bin/python3")

    monkeypatch.setattr(linux_eyes, "_run_helper", boom)

    snap = linux_eyes.snapshot()

    assert snap["elements"] == [] and "python3" in snap["error"]


def test_el_control_con_el_foco_viaja_para_no_escribir_contraseñas():
    salida = json.dumps(
        {
            "window": "w",
            "app": "a",
            "elements": [],
            "pointed": None,
            "focused": {"type": "password text", "name": "Clave"},
        }
    )
    assert linux_eyes.parse_helper_output(salida)["focused"] == {"type": "password text", "name": "Clave"}
    assert linux_eyes.parse_helper_output(SALIDA)["focused"] is None
