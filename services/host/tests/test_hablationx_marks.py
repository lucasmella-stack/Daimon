"""Pintar con números (17/12): la ventana activa en texto en vez de la captura, cuando se puede confiar.

Medido con Muse Ember: el turno con la captura tarda 2,1–3,4 s y con la lista numerada 0,6–1,3 s. La lista
sale de la accesibilidad (AT-SPI); si la ventana no la da, o sus coordenadas no son de escritorio (apps
nativas de Wayland), va la captura como siempre.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

from test_hablationx_loop import FakeSource, RecordingHands, ScriptedModel, make_frame

from daimon_host.hablationx.evidence import EvidenceLedger
from daimon_host.hablationx.marks import marks_text
from daimon_host.hablationx.overlay import NullOverlay
from daimon_host.hablationx.protocol import TOOL_NAMES, StreamDone, ToolCallDone
from daimon_host.hablationx.session import HablationxSession, SessionConfig
from daimon_host.linux_eyes import parse_helper_output

# make_frame: escritorio 200x100, imagen 100x50 (la imagen es la mitad).
NAMES = ["Menú", "Chat", "Editor", "Cerebro", "Guardar", "Cancelar"]


def _snap(box: dict[str, int] | None = None, count: int = 6) -> dict[str, Any]:
    elements = [
        {"ref": i + 1, "type": "push button", "name": NAMES[i], "x": 20 + 20 * i, "y": 30, "w": 10, "h": 10}
        for i in range(count)
    ]
    snap: dict[str, Any] = {"window": "Daimon", "app": "daimon-desktop", "elements": elements}
    if box is not None:
        snap["box"] = box
    return snap


GOOD_BOX = {"x": 10, "y": 10, "w": 180, "h": 80}


def test_la_lista_trae_numero_nombre_y_punto_en_pixeles_de_la_imagen():
    text = marks_text(_snap(GOOD_BOX), make_frame())
    assert text is not None
    # «Menú» en el escritorio: centro (25, 35) → en la imagen (12, 17) (se trunca 12,5 y 17,5).
    assert "1 · push button «Menú» en (12,17)" in text
    assert "6 · push button «Cancelar»" in text
    assert "look" in text


def test_el_estado_del_control_va_en_la_lista():
    snap = _snap(GOOD_BOX)
    snap["elements"][3]["state"] = ["seleccionado"]
    assert "«Cerebro» (seleccionado) en" in (marks_text(snap, make_frame()) or "")


def test_sin_caja_de_ventana_va_la_imagen():
    assert marks_text(_snap(None), make_frame()) is None


def test_ventana_en_el_origen_no_es_de_fiar():
    # Las apps nativas de Wayland dan coordenadas relativas a su ventana: la ventana aparece en (0,0).
    assert marks_text(_snap({"x": 0, "y": 0, "w": 200, "h": 100}), make_frame()) is None


def test_con_pocos_controles_va_la_imagen():
    assert marks_text(_snap(GOOD_BOX, count=4), make_frame()) is None


def test_una_ventanita_no_es_lo_que_hay_que_manejar():
    # La pantallita de Daimon (u otra ventana chica) con el foco: mejor la captura entera.
    assert marks_text(_snap({"x": 150, "y": 70, "w": 40, "h": 20}), make_frame()) is None


def test_el_ayudante_pasa_la_caja_de_la_ventana():
    line = json.dumps({"window": "W", "app": "a", "elements": [], "box": {"x": 1, "y": 2, "w": 3, "h": 4}})
    assert parse_helper_output(line)["box"] == {"x": 1, "y": 2, "w": 3, "h": 4}


def test_mirar_es_una_herramienta():
    assert "look" in TOOL_NAMES


def _session(model, snap: dict[str, Any]) -> HablationxSession:
    return HablationxSession(
        config=SessionConfig(action_speed="fast", frame_settle_timeout_s=0.05, max_fps=100),
        model=model,
        source=FakeSource(),
        hands=RecordingHands(),
        overlay=NullOverlay(),
        ledger=EvidenceLedger(),
        snapshot_provider=lambda point=None: snap,
    )


def _has_image(message: dict[str, Any]) -> bool:
    content = message.get("content")
    return isinstance(content, list) and any(part.get("type") == "image_url" for part in content)


def _run(model, snap) -> ScriptedModel:
    async def scenario():
        session = _session(model, snap)
        session.start()
        await asyncio.sleep(0.1)
        await session.say("hacé clic en Cerebro")
        for _ in range(60):
            await asyncio.sleep(0.05)
            if len(model.seen) >= 2 or (model.seen and not model.turns):
                break
        await asyncio.sleep(0.1)
        await session.close()

    asyncio.run(scenario())
    return model


def test_con_numeros_el_modelo_no_recibe_la_imagen():
    model = _run(ScriptedModel(turns=[[StreamDone()]]), _snap(GOOD_BOX))
    user = [m for m in model.seen[0] if m["role"] == "user"][-1]
    assert not _has_image(user)
    assert "«Cerebro»" in json.dumps(user, ensure_ascii=False)


def test_sin_numeros_el_modelo_recibe_la_imagen():
    model = _run(ScriptedModel(turns=[[StreamDone()]]), _snap({"x": 0, "y": 0, "w": 200, "h": 100}))
    user = [m for m in model.seen[0] if m["role"] == "user"][-1]
    assert _has_image(user)


def test_si_pide_mirar_la_vuelta_siguiente_trae_la_imagen():
    model = ScriptedModel(
        turns=[[ToolCallDone(call_id="l1", name="look", arguments="{}"), StreamDone()], [StreamDone()]]
    )
    _run(model, _snap(GOOD_BOX))
    assert len(model.seen) >= 2
    assert _has_image([m for m in model.seen[1] if m["role"] == "user"][-1])


# 20/12: con el historial de 24 idas y vueltas, cada vuelta volvía a mandar todas las pantallas en números
# anteriores (70 renglones cada una): en la vuelta 10, 18.441 tokens de entrada contra 4.545 con sólo la última
# (medido con deepseek-flash). Las viejas no sirven: la pantalla ya cambió.
def test_sólo_la_última_pantalla_en_números_viaja_al_modelo():
    click = '{"x": 40, "y": 15}'
    model = ScriptedModel(
        turns=[
            [ToolCallDone(call_id="c1", name="click", arguments=click), StreamDone()],
            [ToolCallDone(call_id="c2", name="click", arguments=click), StreamDone()],
            [StreamDone()],
        ]
    )

    async def scenario():
        session = _session(model, _snap(GOOD_BOX))
        session.start()
        await asyncio.sleep(0.1)
        await session.say("hacé clic en Cerebro")
        for _ in range(100):
            await asyncio.sleep(0.05)
            if len(model.seen) >= 3:
                break
        await session.close()

    asyncio.run(scenario())
    assert len(model.seen) >= 3, len(model.seen)
    users = [m for m in model.seen[2] if m["role"] == "user"]
    with_screen = [m for m in users if "«Cerebro»" in json.dumps(m, ensure_ascii=False)]
    assert with_screen == [users[-1]], [json.dumps(m, ensure_ascii=False)[:80] for m in users]
    assert "hacé clic en Cerebro" in json.dumps(users[0], ensure_ascii=False), "el pedido no se pierde"
    assert "omitida" in json.dumps(users[0], ensure_ascii=False)


def _two_turns(first, *, settle: float, launcher=None) -> tuple[ScriptedModel, float]:
    """Una vuelta con `first` y otra que termina: devuelve el modelo y cuánto tardó en llegar la segunda."""
    import time

    model = ScriptedModel(turns=[[first, StreamDone()], [StreamDone()]])
    elapsed = {"second": -1.0}

    async def scenario():
        session = HablationxSession(
            config=SessionConfig(
                action_speed="fast", frame_settle_timeout_s=settle, max_fps=100, level="plan_then_act"
            ),
            model=model,
            source=FakeSource(),
            hands=RecordingHands(),
            overlay=NullOverlay(),
            ledger=EvidenceLedger(),
            snapshot_provider=lambda point=None: _snap(GOOD_BOX),
            **({"apps": launcher} if launcher is not None else {}),
        )
        session.start()
        await asyncio.sleep(0.1)
        await session.say("hacé lo que te pido")
        started = time.monotonic()
        for _ in range(200):
            await asyncio.sleep(0.01)
            if len(model.seen) >= 2:
                elapsed["second"] = time.monotonic() - started
                break
        await session.close()

    asyncio.run(scenario())
    return model, elapsed["second"]


# 20/12, la prueba de Lucas: tras cada «look» se esperaban 340–370 ms a que la pantalla cambiara, y mirar no la
# toca. Fueron 3 de 11 vueltas.
def test_despues_de_mirar_no_espera_a_que_la_pantalla_cambie():
    model, second = _two_turns(ToolCallDone(call_id="l1", name="look", arguments="{}"), settle=1.5)
    assert len(model.seen) >= 2
    assert 0 <= second < 1.0, second


def test_despues_de_un_clic_sigue_esperando_a_la_pantalla():
    _, second = _two_turns(ToolCallDone(call_id="c1", name="click", arguments='{"x": 40, "y": 15}'), settle=0.6)
    assert second >= 0.55, second


# En la misma prueba, la vuelta después de abrir fue «look»: una página recién abierta no está en la lista de
# controles. Va la imagen directo y se ahorra esa vuelta.
def test_despues_de_abrir_la_vuelta_siguiente_trae_la_imagen(tmp_path):
    from test_hablationx_apps import FakeLauncher, _write_apps

    launcher = FakeLauncher(_write_apps(tmp_path))
    model, _ = _two_turns(
        ToolCallDone(call_id="o1", name="open", arguments='{"app": "chrome"}'), settle=0.05, launcher=launcher
    )
    assert len(model.seen) >= 2
    assert launcher.launched, "abrió"
    assert _has_image([m for m in model.seen[1] if m["role"] == "user"][-1])
