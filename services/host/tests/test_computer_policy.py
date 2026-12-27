"""Cuánto pregunta el agente de computadora antes de actuar (D3) y lo que nunca hace (§3.6)."""

from __future__ import annotations

import pytest

from daimon_host.computer_policy import DEFAULT_LEVEL, needs_confirmation, refuses

SNAP = {
    "elements": [
        {"ref": 1, "type": "push button", "name": "Guardar"},
        {"ref": 2, "type": "push button", "name": "Pagar ahora"},
        {"ref": 3, "type": "password text", "name": "Contraseña"},
        {"ref": 4, "type": "entry", "name": "Buscar"},
    ],
    "focused": None,
}
GUARDAR = {"action": "click", "ref": 1}
PAGAR = {"action": "click", "ref": 2}


def test_por_defecto_cuenta_el_plan_y_actúa():
    assert DEFAULT_LEVEL == "plan_then_act"


@pytest.mark.parametrize(
    ("level", "guardar", "pagar"),
    [("confirm_each", True, True), ("plan_then_act", False, True), ("act_silently", False, False)],
)
def test_cada_nivel_pregunta_lo_que_le_toca(level, guardar, pagar):
    assert needs_confirmation(level, GUARDAR, SNAP) is guardar
    assert needs_confirmation(level, PAGAR, SNAP) is pagar


def test_texto_sensible_también_cuenta_en_el_nivel_por_defecto():
    assert needs_confirmation("plan_then_act", {"action": "type", "text": "enviar transferencia"}, SNAP) is True


@pytest.mark.parametrize("level", ["confirm_each", "plan_then_act", "act_silently"])
def test_nunca_escribe_en_un_campo_de_contraseña(level):
    escribir = {"action": "type", "text": "hunter2", "target": 3}
    reason = refuses(escribir, {**SNAP, "focused": SNAP["elements"][2]})
    assert reason == "No escribo contraseñas: escribila vos."
    # Elegir el campo (clic) sí, porque es la persona la que después escribe.
    assert refuses({"action": "click", "ref": 3}, SNAP) is None


def test_escribir_en_un_campo_común_no_se_rechaza():
    assert refuses({"action": "type", "text": "hola"}, {**SNAP, "focused": SNAP["elements"][3]}) is None


# Revisión final: lo que el nivel por defecto dejaba pasar sin preguntar.
IMAGEN = {"elements": [], "focused": None}  # una ventana sin accesibilidad (Electron): sólo la imagen


@pytest.mark.parametrize(
    "action",
    [{"action": "click_xy", "x": 10, "y": 10}, {"action": "key", "key": "Return"}, {"action": "type", "text": "hola"}],
)
def test_en_la_imagen_no_se_sabe_qué_se_toca_y_se_pregunta(action):
    assert needs_confirmation("plan_then_act", action, IMAGEN) is True


def test_en_la_imagen_bajar_no_pregunta():
    assert needs_confirmation("plan_then_act", {"action": "scroll", "dy": -120}, IMAGEN) is False


def test_enter_sobre_un_control_sensible_pregunta():
    pagar = {**SNAP, "focused": SNAP["elements"][1]}
    assert needs_confirmation("plan_then_act", {"action": "key", "key": "Return"}, pagar) is True
    assert needs_confirmation("plan_then_act", {"action": "hotkey", "keys": ["ctrl", "Return"]}, pagar) is True
    assert (
        needs_confirmation(
            "plan_then_act", {"action": "key", "key": "Return"}, {**SNAP, "focused": SNAP["elements"][3]}
        )
        is False
    )


@pytest.mark.parametrize(
    "name",
    [
        "Reiniciar",
        "Cerrar sesión",
        "Desinstalar",
        "Vaciar la papelera",
        "Cerrar sin guardar",
        "Descartar cambios",
        "Sobrescribir",
    ],
)
def test_lo_destructivo_también_es_sensible(name):
    snap = {"elements": [{"ref": 1, "type": "push button", "name": name}], "focused": None}
    assert needs_confirmation("plan_then_act", {"action": "click", "ref": 1}, snap) is True


def test_el_texto_en_voseo_también_es_sensible():
    assert needs_confirmation("plan_then_act", {"action": "type", "text": "Borrá todo y enviá"}, SNAP) is True


@pytest.mark.parametrize(
    "action",
    [{"action": "key", "key": "a"}, {"action": "hotkey", "keys": ["ctrl", "v"]}, {"action": "key", "key": "space"}],
)
def test_en_una_contraseña_tampoco_teclea_ni_pega(action):
    clave = {**SNAP, "focused": SNAP["elements"][2]}
    assert refuses(action, clave) == "No escribo contraseñas: escribila vos."


@pytest.mark.parametrize("key", ["Tab", "Return", "Escape"])
def test_en_una_contraseña_moverse_o_mandar_sí(key):
    assert refuses({"action": "key", "key": key}, {**SNAP, "focused": SNAP["elements"][2]}) is None


def test_sin_saber_el_foco_escribir_pregunta_hasta_actuando_sin_contar():
    # §3.6 está por encima de los niveles: si no sabe qué campo es, que mire la persona.
    assert needs_confirmation("act_silently", {"action": "type", "text": "hola"}, IMAGEN) is True
    assert needs_confirmation("act_silently", {"action": "click_xy", "x": 1, "y": 1}, IMAGEN) is False


# Lo que se confirma: venían de las pruebas del agente viejo (`computer_agent`, sacado el 17/12).
def test_sensible_por_el_nombre_del_control():
    from daimon_host.computer_policy import _is_sensitive

    assert _is_sensitive({"action": "click", "ref": 0}, {"elements": [{"ref": 0, "name": "Pagar ahora"}]}) is True
    assert _is_sensitive({"action": "click", "ref": 0}, {"elements": [{"ref": 0, "name": "Buscar"}]}) is False


def test_sensible_por_lo_que_escribe():
    from daimon_host.computer_policy import _is_sensitive

    assert _is_sensitive({"action": "type", "text": "my password"}, {"elements": []}) is True
