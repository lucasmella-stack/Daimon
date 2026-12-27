"""F2 de Hablationx: el cursor propio de Daimon y «cortá».

Lucas (17/12): al tocar el átomo aparece un cursor como el de la imagen, más grande que el normal, con los
circuitos del color de ojos de su Daimon; ese cursor es el que se mueve, no el suyo. Y si le dice «cortá»,
se cierra.
"""

from __future__ import annotations

import asyncio

import pytest
from test_hablationx_loop import FakeSource, RecordingHands, ScriptedModel, make_frame, wait_event

from daimon_host.hablationx.evidence import EvidenceLedger
from daimon_host.hablationx.input import ActionPlayer
from daimon_host.hablationx.overlay import NullOverlay
from daimon_host.hablationx.policy import HablationxPolicy
from daimon_host.hablationx.protocol import StreamDone, TextDelta, ToolCallDone
from daimon_host.hablationx.session import HablationxSession, SessionConfig, is_stop_phrase


def test_el_clic_desliza_el_cursor_de_daimon_y_mueve_el_puntero_real_una_sola_vez():
    async def scenario():
        hands = RecordingHands()
        overlay = NullOverlay(record=True)
        player = ActionPlayer(
            hands, overlay=overlay, policy=HablationxPolicy(), action_speed="balanced", accent="#7CFF6B"
        )
        player._cursor = (0, 0)
        frame = make_frame(image_w=100, image_h=50, desk_w=2000, desk_h=1000)
        outcome = await player.perform("click", {"x": 50, "y": 25}, frame=frame, action_id="c1")
        return hands, overlay, outcome

    hands, overlay, outcome = asyncio.run(scenario())
    assert outcome["status"] == "done"
    cursor = [c for c in overlay.commands if c["op"] == "cursor"]
    assert cursor and cursor[-1]["x"] == 1000 and cursor[-1]["y"] == 500
    assert cursor[-1]["color"] == "#7CFF6B" and cursor[-1]["glide_s"] > 0
    moves = [call for call in hands.calls if call[0] == "move_to"]
    assert len(moves) == 1, "el puntero real salta una vez; el que se desliza es el de Daimon"


def test_la_anotacion_lleva_el_cursor_hasta_lo_que_marca():
    async def scenario():
        overlay = NullOverlay(record=True)
        player = ActionPlayer(RecordingHands(), overlay=overlay, policy=HablationxPolicy(), action_speed="fast")
        frame = make_frame(image_w=100, image_h=50, desk_w=200, desk_h=100)
        await player.perform("annotate", {"kind": "circle", "x": 10, "y": 20}, frame=frame, action_id="a1")
        return overlay

    overlay = asyncio.run(scenario())
    ops = [c["op"] for c in overlay.commands]
    assert ops == ["cursor", "annotate"]
    assert overlay.commands[0]["x"] == 20 and overlay.commands[0]["y"] == 40


def _session(model, overlay, accent="#7CFF6B"):
    return HablationxSession(
        config=SessionConfig(action_speed="fast", frame_settle_timeout_s=0.05, max_fps=100, accent=accent),
        model=model,
        source=FakeSource(),
        hands=RecordingHands(),
        overlay=overlay,
        ledger=EvidenceLedger(),
    )


def test_al_abrir_aparece_el_cursor_en_el_centro_con_el_color_de_ojos():
    async def scenario():
        overlay = NullOverlay(record=True)
        session = _session(ScriptedModel(turns=[]), overlay)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await asyncio.sleep(0.05)
        await session.close()
        return overlay

    overlay = asyncio.run(scenario())
    first = next(c for c in overlay.commands if c["op"] == "cursor")
    assert first["color"] == "#7CFF6B"
    assert (first["x"], first["y"]) == (100, 50)


@pytest.mark.parametrize("text", ["cortá", "Cortá.", "corta", "pará", "basta", "listo, cortá", "Daimon, cortala"])
def test_frases_que_cortan(text):
    assert is_stop_phrase(text)


@pytest.mark.parametrize("text", ["cortá el párrafo de arriba", "pará la música de Spotify", "abrí el navegador", ""])
def test_un_pedido_con_cortar_adentro_no_corta(text):
    assert not is_stop_phrase(text)


def test_cortá_cierra_la_sesion_sin_llamar_al_modelo():
    async def scenario():
        model = ScriptedModel(turns=[[ToolCallDone(call_id="c", name="say", arguments='{"text": "x"}'), StreamDone()]])
        session = _session(model, NullOverlay())
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("cortá", source="voice")
        closed = await wait_event(session, lambda e: e["kind"] == "session.closed", timeout=3.0)
        return model, closed

    model, closed = asyncio.run(scenario())
    assert model.seen == []
    assert closed.get("reason") == "user"


def test_la_marca_y_el_texto_van_del_color_de_ojos():
    async def scenario():
        overlay = NullOverlay(record=True)
        player = ActionPlayer(
            RecordingHands(), overlay=overlay, policy=HablationxPolicy(), action_speed="fast", accent="#4fe08a"
        )
        frame = make_frame(image_w=100, image_h=50, desk_w=200, desk_h=100)
        await player.perform("annotate", {"kind": "circle", "x": 10, "y": 20}, frame=frame, action_id="a1")
        await player.perform("say", {"text": "acá"}, frame=frame, action_id="a2")
        return overlay

    overlay = asyncio.run(scenario())
    painted = {c["op"]: c.get("color") for c in overlay.commands}
    assert painted == {"cursor": "#4fe08a", "annotate": "#4fe08a", "say": "#4fe08a"}


# «que se corte moviendo el cursor o haciendo clic en la pantalla, además de pidiéndolo».
# La capa del overlay atrapa el mouse mientras Daimon espera; la baja sólo para sus propios gestos.
def test_el_gesto_baja_la_guardia_y_la_vuelve_a_subir_despues():
    async def scenario():
        overlay = NullOverlay(record=True)
        player = ActionPlayer(RecordingHands(), overlay=overlay, policy=HablationxPolicy(), action_speed="fast")
        frame = make_frame(image_w=100, image_h=50, desk_w=200, desk_h=100)
        await player.perform("click", {"x": 10, "y": 20}, frame=frame, action_id="c1")
        await player.perform("say", {"text": "listo"}, frame=frame, action_id="c2")
        return overlay

    overlay = asyncio.run(scenario())
    guards = [(i, c["on"]) for i, c in enumerate(overlay.commands) if c["op"] == "guard"]
    assert [on for _i, on in guards] == [False, True], "decir algo no toca la guardia"
    cursor_at = next(i for i, c in enumerate(overlay.commands) if c["op"] == "cursor")
    assert guards[0][0] < cursor_at < guards[1][0]


# 17/12, en la app del autor: tocaba el átomo, la mano seguía con el mouse y la guardia cortaba la sesión antes
# de que dijera nada («no me escucha»). La guardia se sube recién cuando la persona habla por primera vez.
def test_la_guardia_se_sube_recien_cuando_la_persona_habla():
    async def scenario():
        overlay = NullOverlay(record=True)
        session = _session(ScriptedModel(turns=[[StreamDone()]]), overlay)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await asyncio.sleep(0.05)
        before = [c for c in overlay.commands if c["op"] == "guard"]
        await session.say("qué hora es")
        await asyncio.sleep(0.05)
        after = [c for c in overlay.commands if c["op"] == "guard"]
        await session.close()
        return before, after

    before, after = asyncio.run(scenario())
    assert before == []
    assert after[0] == {"op": "guard", "on": True}


def test_mover_el_mouse_cierra_la_sesion():
    async def scenario():
        overlay = NullOverlay(record=True)
        session = _session(ScriptedModel(turns=[]), overlay)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        session.on_user_input("motion")
        closed = await wait_event(session, lambda e: e["kind"] == "session.closed", timeout=3.0)
        return closed

    closed = asyncio.run(scenario())
    assert closed["reason"] == "user"


def test_la_sesion_no_pide_parciales_a_whisper():
    session = _session(ScriptedModel(turns=[]), NullOverlay())
    assert session.ear.partial_interval_s is None


# 17/12, con Muse Ember de vista: a veces manda una herramienta sin argumentos. El «say» vacío dejaba el globo
# en blanco aunque la respuesta estaba en su texto, y la vuelta siguiente reenviaba `arguments: ""` (JSON
# inválido): el proveedor contestaba 400 y Hablationx no hacía nada más.
def test_una_herramienta_sin_argumentos_no_rompe_la_sesion():
    async def scenario():
        overlay = NullOverlay(record=True)
        model = ScriptedModel(
            turns=[
                [
                    TextDelta("Son las doce."),
                    ToolCallDone(call_id="s1", name="say", arguments=""),
                    ToolCallDone(call_id="a1", name="annotate", arguments=""),
                    StreamDone(),
                ],
                [StreamDone()],
            ]
        )
        session = _session(model, overlay)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("qué hora es")
        await wait_event(session, lambda e: e["kind"] == "turn.end", timeout=3.0)
        await asyncio.sleep(0.05)
        await session.close()
        return overlay, session

    overlay, session = asyncio.run(scenario())
    said = [c["text"] for c in overlay.commands if c["op"] == "say"]
    assert "Son las doce." in said
    calls = [m for m in session._history if getattr(m, "tool_calls", None)]
    assert calls and calls[-1].tool_calls[0]["function"]["arguments"] == '{"text": "Son las doce."}'
    assert calls[-1].tool_calls[1]["function"]["arguments"] == "{}"


def test_si_el_modelo_contesta_solo_con_texto_igual_se_ve():
    async def scenario():
        overlay = NullOverlay(record=True)
        model = ScriptedModel(turns=[[TextDelta("Marcando el reloj."), StreamDone()], [StreamDone()]])
        session = _session(model, overlay)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("qué hora es")
        await wait_event(session, lambda e: e["kind"] == "turn.end", timeout=3.0)
        await asyncio.sleep(0.05)
        await session.close()
        return overlay

    overlay = asyncio.run(scenario())
    assert "Marcando el reloj." in [c["text"] for c in overlay.commands if c["op"] == "say"]


class DeadPortal(FakeSource):
    """Como `PortalStream` cuando su ayudante se cerró: cada captura falla y ya no vuelve."""

    dead_reason = "el ayudante del portal se cerró"

    async def capture(self, **_kwargs):
        raise RuntimeError(self.dead_reason)


# Visto en el /optimus del 17/12: si el ayudante del portal se moría, la sesión seguía abierta para siempre sin
# ver ni actuar, y el shell ignoraba `source.error`: el átomo prendido y Daimon sordo y ciego.
def test_si_el_portal_murio_la_sesion_se_cierra():
    async def scenario():
        session = HablationxSession(
            config=SessionConfig(action_speed="fast", frame_settle_timeout_s=0.05, max_fps=100),
            model=ScriptedModel(turns=[]),
            source=DeadPortal(),
            hands=RecordingHands(),
            overlay=NullOverlay(),
            ledger=EvidenceLedger(),
        )
        session.start()
        closed = await wait_event(session, lambda e: e["kind"] == "session.closed", timeout=3.0)
        await session.close()
        return closed

    closed = asyncio.run(scenario())
    assert closed["reason"] == "source"


class DyingOverlay(NullOverlay):
    def set_input_listener(self, listener):
        self.listener = listener


def test_si_se_pierde_la_capa_la_sesion_se_cierra():
    async def scenario():
        overlay = DyingOverlay()
        session = _session(ScriptedModel(turns=[]), overlay)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        overlay.listener("overlay_lost")
        closed = await wait_event(session, lambda e: e["kind"] == "session.closed", timeout=3.0)
        await session.close()
        return closed

    assert asyncio.run(scenario())["reason"] == "overlay"


def test_escribir_baja_la_guardia_mientras_teclea():
    # El contador de inactividad ve también las teclas de Daimon: sin bajar la guardia, escribir cortaba.
    async def scenario():
        overlay = NullOverlay(record=True)
        session = _session(ScriptedModel(turns=[]), overlay)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.player.perform("type", {"text": "hola"}, frame=session._latest_frame, action_id="t1")
        await session.close()
        return [c for c in overlay.commands if c.get("op") == "guard"]

    guards = asyncio.run(scenario())
    assert guards[:2] == [{"op": "guard", "on": False}, {"op": "guard", "on": True}]


def test_mover_el_mouse_no_hace_clic():
    # «Mové el mouse al centro» hacía clic (18/12): no había gesto de sólo mover y el modelo usaba click.
    async def scenario():
        hands = RecordingHands()
        overlay = NullOverlay(record=True)
        player = ActionPlayer(hands, overlay=overlay, policy=HablationxPolicy(), action_speed="fast")
        frame = make_frame(image_w=100, image_h=50, desk_w=2000, desk_h=1000)
        outcome = await player.perform("move", {"x": 50, "y": 25}, frame=frame, action_id="m1")
        return hands, overlay, outcome

    hands, overlay, outcome = asyncio.run(scenario())
    assert outcome["status"] == "done"
    assert [call[0] for call in hands.calls] == ["move_to"]
    assert hands.calls[0][1] == (1000, 500)
    guard = [c["on"] for c in overlay.commands if c["op"] == "guard"]
    assert guard == [False, True]


def test_el_modelo_tiene_un_gesto_para_mover_sin_clic():
    from daimon_host.hablationx.protocol import ACTING_TOOLS, TOOL_NAMES, describe_action

    assert "move" in TOOL_NAMES and "move" in ACTING_TOOLS
    assert "clic" not in describe_action("move", {"x": 1, "y": 2}).lower()


def test_un_scroll_de_cero_no_desplaza():
    # El modelo usó scroll con dy=0 para «mover el mouse» y eso desplazaba un paso hacia arriba (18/12).
    async def scenario():
        hands = RecordingHands()
        player = ActionPlayer(hands, overlay=NullOverlay(record=True), policy=HablationxPolicy(), action_speed="fast")
        frame = make_frame(image_w=100, image_h=50, desk_w=2000, desk_h=1000)
        outcome = await player.perform("scroll", {"x": 50, "y": 25, "dy": 0}, frame=frame, action_id="s0")
        return hands, outcome

    hands, outcome = asyncio.run(scenario())
    assert outcome["status"] == "error"
    assert "move" in outcome["summary"]
    assert not [call for call in hands.calls if call[0] == "scroll"]
