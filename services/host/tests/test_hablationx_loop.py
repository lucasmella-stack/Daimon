"""Bucle en vivo de Hablationx con dobles: captura continua, último cuadro, interrupciones, permisos."""

from __future__ import annotations

import asyncio
import base64
import json
import time
from typing import Any

from daimon_host.hablationx.capture import UnavailableSource
from daimon_host.hablationx.evidence import EvidenceLedger
from daimon_host.hablationx.input import ActionPlayer, NullHands
from daimon_host.hablationx.overlay import NullOverlay
from daimon_host.hablationx.policy import HablationxPolicy
from daimon_host.hablationx.protocol import (
    Frame,
    Shot,
    StreamDone,
    TextDelta,
    ToolCallDone,
    frame_from_shots,
    jpeg_size,
    map_point,
)
from daimon_host.hablationx.session import HablationxSession, SessionConfig


def fake_jpeg_b64(width: int, height: int) -> str:
    sof = b"\xff\xc0\x00\x11\x08" + height.to_bytes(2, "big") + width.to_bytes(2, "big") + b"\x03" + b"\x00" * 9
    return base64.b64encode(b"\xff\xd8" + sof + b"\xff\xd9").decode()


def make_frame(n: int = 0, image_w: int = 100, image_h: int = 50, desk_w: int = 200, desk_h: int = 100) -> Frame:
    shot = Shot(
        index=0,
        x=0,
        y=0,
        w=desk_w,
        h=desk_h,
        image_w=image_w,
        image_h=image_h,
        jpeg_b64=fake_jpeg_b64(image_w, image_h),
        ts=float(n),
    )
    frame = frame_from_shots([shot], ts=float(n))
    # el contenido cambia con n para que el digest sea distinto
    if n:
        shot2 = Shot(
            index=0,
            x=0,
            y=0,
            w=desk_w,
            h=desk_h,
            image_w=image_w,
            image_h=image_h,
            jpeg_b64=shot.jpeg_b64,
            ts=float(n),
        )
        frame = Frame(shots=(shot2,), ts=float(n), digest=f"d{n}", capture_ms=1.0)
    return frame


def test_jpeg_size_y_mapeo_de_coordenadas():
    raw = base64.b64decode(fake_jpeg_b64(640, 360))
    assert jpeg_size(raw) == (640, 360)
    frame = make_frame(image_w=100, image_h=50, desk_w=200, desk_h=100)
    assert map_point(frame, 0, 10, 20) == (20, 40)


class FakeSource:
    def __init__(self, frames: int | None = None) -> None:
        self.captures = 0
        self.frames = frames
        self.closed = False

    async def capture(self, *, max_width=1280, quality=82, fps=12.0) -> Frame:
        self.captures += 1
        if self.frames is not None and self.captures > self.frames:
            await asyncio.sleep(10)
        return make_frame(min(self.captures, 20) if self.frames is None else self.captures)

    async def close(self) -> None:
        self.closed = True


class ScriptedModel:
    """Cada turno consume una lista de eventos; si se acaba, contesta done."""

    def __init__(self, turns: list[list[Any]], *, delay: float = 0.0) -> None:
        self.turns = list(turns)
        self.seen: list[list[dict[str, Any]]] = []
        self.delay = delay
        self.cancelled = 0

    async def stream(self, messages, tools, *, model_speed="default"):
        self.seen.append(messages)
        events = self.turns.pop(0) if self.turns else [TextDelta("listo"), StreamDone(reason="stop")]
        try:
            for event in events:
                if self.delay:
                    await asyncio.sleep(self.delay)
                yield event
        except asyncio.CancelledError:
            self.cancelled += 1
            raise


class RecordingHands(NullHands):
    pass


async def wait_event(session: HablationxSession, predicate, timeout: float = 2.0) -> dict[str, Any]:
    history, queue = session.events.subscribe()
    try:
        for event in history:
            if predicate(event):
                return event
        while True:
            event = await asyncio.wait_for(queue.get(), timeout=timeout)
            if predicate(event):
                return event
    finally:
        session.events.unsubscribe(queue)


async def settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


def test_click_usa_el_ultimo_cuadro_y_ejecuta_la_herramienta_en_streaming():
    async def scenario():
        source = FakeSource()
        hands = RecordingHands()
        model = ScriptedModel(
            delay=0.01,
            turns=[
                [
                    TextDelta("Voy a tocar el botón. "),
                    ToolCallDone(call_id="c1", name="click", arguments='{"x": 10, "y": 20}'),
                    StreamDone(reason="tool_calls"),
                ],
                [
                    ToolCallDone(call_id="c2", name="done", arguments='{"summary": "Listo"}'),
                    StreamDone(reason="tool_calls"),
                ],
            ],
        )
        session = HablationxSession(
            config=SessionConfig(action_speed="fast", frame_settle_timeout_s=0.05, max_fps=100),
            model=model,
            source=source,
            hands=hands,
            overlay=NullOverlay(),
            ledger=EvidenceLedger(),
        )
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("apretá el botón")
        await wait_event(session, lambda e: e["kind"] == "done", timeout=3.0)
        await session.close()
        return session, source, hands, model

    session, source, hands, model = asyncio.run(scenario())
    # 100x50 imagen -> 200x100 escritorio: x10,y20 -> 20,40
    assert ("click", (20, 40, "left", 1)) in hands.calls
    assert source.captures > len(model.seen), "la captura siguió corriendo mientras el modelo hablaba"
    kinds = [e["kind"] for e in session.events.history()]
    assert "evidence" in kinds and "action.done" in kinds
    assert session.evidence() and session.evidence()[0]["operation"] == "click"
    assert session.status()["metrics"]["actions"]["total"] >= 2


def test_cuadros_viejos_se_descartan_y_el_modelo_ve_el_ultimo():
    async def scenario():
        source = FakeSource()
        hands = RecordingHands()
        model = ScriptedModel(
            [
                [
                    ToolCallDone(call_id="c1", name="click", arguments='{"x": 5, "y": 5}'),
                    StreamDone(reason="tool_calls"),
                ],
                [ToolCallDone(call_id="c2", name="done", arguments='{"summary": "ok"}'), StreamDone()],
            ],
            delay=0.03,
        )
        session = HablationxSession(
            config=SessionConfig(action_speed="fast", frame_settle_timeout_s=0.05, max_fps=20),
            model=model,
            source=source,
            hands=hands,
            overlay=NullOverlay(),
        )
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("hacé clic")
        await wait_event(session, lambda e: e["kind"] == "done", timeout=3.0)
        metrics = session.status()["metrics"]
        await session.close()
        return metrics, model

    metrics, model = asyncio.run(scenario())
    assert metrics["capture"]["skipped_while_busy"] >= 1, "hubo cuadros nuevos mientras el modelo estaba ocupado"
    assert metrics["capture"]["fps"] > 0
    assert metrics["model"]["turns"] >= 2
    # el segundo pedido lleva una imagen nueva y no varias viejas
    last_user = [m for m in model.seen[-1] if m["role"] == "user"][-1]
    images = [p for p in last_user["content"] if isinstance(p, dict) and p.get("type") == "image_url"]
    assert len(images) == 1


def test_una_instruccion_nueva_interrumpe_el_turno_en_curso():
    async def scenario():
        source = FakeSource()
        hands = RecordingHands()
        started = asyncio.Event()

        class SlowModel:
            def __init__(self):
                self.turns = 0

            async def stream(self, messages, tools, *, model_speed="default"):
                self.turns += 1
                if self.turns == 1:
                    started.set()
                    yield TextDelta("pensando...")
                    await asyncio.sleep(5)
                else:
                    yield ToolCallDone(call_id="n", name="done", arguments='{"summary": "nueva"}')
                    yield StreamDone()

        model = SlowModel()
        session = HablationxSession(
            config=SessionConfig(action_speed="fast"),
            model=model,
            source=source,
            hands=hands,
            overlay=NullOverlay(),
        )
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("hacé algo lento")
        await started.wait()
        await session.say("mejor hacé otra cosa")
        await wait_event(session, lambda e: e["kind"] == "done" and e.get("text") == "nueva", timeout=3.0)
        await wait_event(session, lambda e: e["kind"] == "turn.end", timeout=3.0)
        await session.close()
        return session, hands, model

    session, hands, model = asyncio.run(scenario())
    assert hands.calls == []
    assert any(e["kind"] == "interrupted" for e in session.events.history())
    assert model.turns == 2


def model_turns_done(session: HablationxSession) -> int:
    return sum(1 for e in session.events.history() if e["kind"] == "turn.end")


def test_lo_sensible_pide_confirmacion_y_respeta_el_no():
    async def scenario():
        source = FakeSource()
        hands = RecordingHands()
        model = ScriptedModel(
            [
                [
                    ToolCallDone(call_id="t1", name="type", arguments='{"text": "enviá el mail"}'),
                    StreamDone(reason="tool_calls"),
                ],
                [ToolCallDone(call_id="t2", name="done", arguments='{"summary": "no lo hice"}'), StreamDone()],
            ]
        )
        session = HablationxSession(
            config=SessionConfig(action_speed="fast", level="plan_then_act", confirm_timeout_s=5),
            model=model,
            source=source,
            hands=hands,
            overlay=NullOverlay(),
        )
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("mandale el mail")
        confirm = await wait_event(session, lambda e: e["kind"] == "confirm", timeout=3.0)
        assert "Escribir" in confirm["description"]
        assert await session.resolve_confirm(False, confirm["id"])
        await wait_event(session, lambda e: e["kind"] == "done", timeout=3.0)
        skipped = any(e["kind"] == "action.done" and e.get("status") == "skipped" for e in session.events.history())
        await session.close()
        return hands, skipped

    hands, skipped = asyncio.run(scenario())
    assert hands.calls == [] and skipped


def test_confirmar_si_escribe_y_queda_en_evidencia():
    async def scenario():
        source = FakeSource()
        hands = RecordingHands()
        model = ScriptedModel(
            [
                [
                    ToolCallDone(call_id="t1", name="type", arguments='{"text": "enviá el mail"}'),
                    StreamDone(reason="tool_calls"),
                ],
                [ToolCallDone(call_id="t2", name="done", arguments='{"summary": "hecho"}'), StreamDone()],
            ]
        )
        session = HablationxSession(
            config=SessionConfig(action_speed="fast", level="plan_then_act", confirm_timeout_s=5),
            model=model,
            source=source,
            hands=hands,
            overlay=NullOverlay(),
        )
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("mandalo")
        confirm = await wait_event(session, lambda e: e["kind"] == "confirm", timeout=3.0)
        assert await session.resolve_confirm(True, confirm["id"])
        await wait_event(session, lambda e: e["kind"] == "done", timeout=3.0)
        await session.close()
        return hands, session

    hands, session = asyncio.run(scenario())
    assert ("type_text", ("enviá el mail",)) in hands.calls
    assert any(r["operation"] == "type" for r in session.evidence())


def test_velocidad_de_modelo_cambia_los_fps_de_captura():
    async def scenario():
        source = FakeSource()
        session = HablationxSession(
            config=SessionConfig(max_fps=4, fastest_fps=20),
            model=ScriptedModel([]),
            source=source,
            hands=NullHands(),
            overlay=NullOverlay(),
        )
        assert session.config.fps == 4
        result = await session.set_speed(model_speed="fastest", action_speed="fast")
        assert result["model_speed"] == "fastest" and session.config.fps == 20
        assert session.player.action_speed == "fast"
        return session

    session = asyncio.run(scenario())
    assert session.config.model_speed == "fastest"


def test_stop_emite_cierre_y_cierra_la_fuente():
    async def scenario():
        source = FakeSource()
        session = HablationxSession(model=ScriptedModel([]), source=source, hands=NullHands(), overlay=NullOverlay())
        session.start()
        await session.close()
        return source

    source = asyncio.run(scenario())
    assert source.closed


def test_sin_captura_el_error_sale_como_evento_y_la_sesion_sigue():
    async def scenario():
        source = UnavailableSource("no hay pantalla")
        session = HablationxSession(
            config=SessionConfig(frame_settle_timeout_s=0.01),
            model=ScriptedModel(
                [[ToolCallDone(call_id="d", name="done", arguments='{"summary": "ok"}'), StreamDone()]]
            ),
            source=source,
            hands=NullHands(),
            overlay=NullOverlay(),
        )
        session.start()
        error = await wait_event(session, lambda e: e["kind"] == "source.error", timeout=2.0)
        await session.say("hola")
        await wait_event(session, lambda e: e["kind"] == "done", timeout=2.0)
        await session.close()
        return error

    assert asyncio.run(scenario())["kind"] == "source.error"


def test_action_player_dibuja_anotacion_y_dice_en_overlay():
    async def scenario():
        overlay = NullOverlay(record=True)
        player = ActionPlayer(
            NullHands(),
            overlay=overlay,
            policy=HablationxPolicy(),
            action_speed="fast",
        )
        frame = make_frame(image_w=100, image_h=50, desk_w=200, desk_h=100)
        await player.perform(
            "annotate", {"kind": "circle", "x": 10, "y": 20, "w": 30, "h": 10}, frame=frame, action_id="a1"
        )
        await player.perform("say", {"text": "mirá acá"}, frame=frame, action_id="a2")
        return overlay

    overlay = asyncio.run(scenario())
    kinds = [c["op"] for c in overlay.commands]
    # F2 (17/12): antes de marcar, el cursor de Daimon va hasta la marca.
    assert kinds == ["cursor", "annotate", "say"]
    annotation = overlay.commands[1]
    assert annotation["x"] == 20 and annotation["w"] == 60


def test_drag_usa_from_x_y_como_punto_de_inicio():
    async def scenario():
        hands = RecordingHands()
        player = ActionPlayer(hands, policy=HablationxPolicy(), action_speed="fast")
        frame = make_frame(image_w=100, image_h=50, desk_w=200, desk_h=100)
        outcome = await player.perform(
            "drag",
            {"from_x": 10, "from_y": 20, "to_x": 30, "to_y": 40},
            frame=frame,
            action_id="drag1",
        )
        return hands, outcome

    hands, outcome = asyncio.run(scenario())
    assert outcome["status"] == "done"
    assert ("drag", (20, 40, 60, 80, "left")) in hands.calls


def test_sin_callback_de_confirmacion_la_accion_sensible_no_se_ejecuta():
    async def scenario():
        hands = RecordingHands()
        player = ActionPlayer(hands, policy=HablationxPolicy("confirm_each"), action_speed="fast")
        outcome = await player.perform("type", {"text": "hola"}, frame=make_frame(), action_id="t1")
        return hands, outcome

    hands, outcome = asyncio.run(scenario())
    assert outcome["status"] == "skipped"
    assert hands.calls == []


def test_sesion_respeta_el_nivel_de_la_politica_inyectada():
    session = HablationxSession(
        config=SessionConfig(level="confirm_each"),
        model=ScriptedModel([]),
        source=FakeSource(),
        hands=NullHands(),
        overlay=NullOverlay(),
        policy=HablationxPolicy("act_silently"),
    )
    assert session.config.level == "act_silently"
    assert session.player.policy.level == "act_silently"


def test_history_messages_cero_no_pierde_el_pedido_actual():
    async def scenario():
        model = ScriptedModel([[TextDelta("ok"), StreamDone()]])
        session = HablationxSession(
            config=SessionConfig(history_messages=0),
            model=model,
            source=FakeSource(),
            hands=NullHands(),
            overlay=NullOverlay(),
        )
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("decime algo")
        await wait_event(session, lambda e: e["kind"] == "turn.end", timeout=2.0)
        await session.close()
        return model

    model = asyncio.run(scenario())
    first_call = model.seen[0]
    assert first_call[0]["role"] == "system"
    assert first_call[-1]["role"] == "user"
    text = str(first_call[-1]["content"])
    assert "decime algo" in text


def test_stop_cierra_fuente_y_emite_session_closed():
    async def scenario():
        source = FakeSource()
        session = HablationxSession(model=ScriptedModel([]), source=source, hands=NullHands(), overlay=NullOverlay())
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        session.stop("user")
        await wait_event(session, lambda e: e["kind"] == "session.closed", timeout=2.0)
        return source

    source = asyncio.run(scenario())
    assert source.closed


def test_confirmacion_que_vence_no_ejecuta_y_emite_confirm_expired():
    async def scenario():
        source = FakeSource()
        hands = RecordingHands()
        model = ScriptedModel(
            [
                [
                    ToolCallDone(call_id="t1", name="type", arguments='{"text": "enviá el mail"}'),
                    StreamDone(reason="tool_calls"),
                ],
            ]
        )
        session = HablationxSession(
            config=SessionConfig(action_speed="fast", level="plan_then_act", confirm_timeout_s=0.05),
            model=model,
            source=source,
            hands=hands,
            overlay=NullOverlay(),
        )
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("mandalo")
        await wait_event(session, lambda e: e["kind"] == "confirm.expired", timeout=2.0)
        await session.close()
        return hands

    hands = asyncio.run(scenario())
    assert hands.calls == []


# 17/12 (F0 en el escritorio del autor): «marcá el reloj y decí qué ventana está al frente» gastó dos vueltas
# del modelo (2,1 s cada una) y la segunda sólo dijo «terminé». Anotar y decir no cambian la pantalla: volver
# a mirarla no trae nada nuevo, así que el pedido termina ahí.
def test_un_turno_que_solo_anota_y_dice_no_llama_otra_vez_al_modelo():
    async def scenario():
        model = ScriptedModel(
            turns=[
                [
                    ToolCallDone(call_id="c1", name="annotate", arguments='{"kind": "circle", "x": 5, "y": 5}'),
                    ToolCallDone(call_id="c2", name="say", arguments='{"text": "Ahí está el reloj."}'),
                    StreamDone(reason="tool_calls"),
                ],
            ],
        )
        session = HablationxSession(
            config=SessionConfig(action_speed="fast", frame_settle_timeout_s=0.05, max_fps=100),
            model=model,
            source=FakeSource(),
            hands=RecordingHands(),
            overlay=NullOverlay(),
            ledger=EvidenceLedger(),
        )
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("marcá el reloj")
        await wait_event(session, lambda e: e["kind"] == "said", timeout=3.0)
        await asyncio.sleep(0.3)
        await session.close()
        return model

    model = asyncio.run(scenario())
    assert len(model.seen) == 1


def test_un_turno_con_un_gesto_sigue_mirando_la_pantalla():
    async def scenario():
        model = ScriptedModel(
            turns=[
                [
                    ToolCallDone(call_id="c1", name="say", arguments='{"text": "Abro el menú."}'),
                    ToolCallDone(call_id="c2", name="click", arguments='{"x": 10, "y": 20}'),
                    StreamDone(reason="tool_calls"),
                ],
            ],
        )
        session = HablationxSession(
            config=SessionConfig(action_speed="fast", frame_settle_timeout_s=0.05, max_fps=100),
            model=model,
            source=FakeSource(),
            hands=RecordingHands(),
            overlay=NullOverlay(),
            ledger=EvidenceLedger(),
        )
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("abrí el menú")
        await wait_event(session, lambda e: e["kind"] == "turn.end" and e.get("index") == 1, timeout=3.0)
        await session.close()
        return model

    model = asyncio.run(scenario())
    assert len(model.seen) == 2


# 17/12, segunda corrida real: el modelo mandó annotate sin coordenadas y el corte de arriba dejó el pedido
# mudo. Si algo del turno falló, el modelo tiene que ver el error y poder corregirse.
def test_una_anotacion_que_falla_le_da_otra_vuelta_al_modelo():
    async def scenario():
        model = ScriptedModel(
            turns=[
                [
                    ToolCallDone(call_id="c1", name="annotate", arguments='{"kind": "circle"}'),
                    StreamDone(reason="tool_calls"),
                ],
            ],
        )
        session = HablationxSession(
            config=SessionConfig(action_speed="fast", frame_settle_timeout_s=0.05, max_fps=100),
            model=model,
            source=FakeSource(),
            hands=RecordingHands(),
            overlay=NullOverlay(),
            ledger=EvidenceLedger(),
        )
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("marcá el reloj")
        await wait_event(session, lambda e: e["kind"] == "turn.end" and e.get("index") == 1, timeout=3.0)
        await session.close()
        return model

    model = asyncio.run(scenario())
    assert len(model.seen) == 2


# 17/12, en la app del autor: Muse Ember a veces se gasta todo el tope razonando por dentro y termina el turno
# en `length` sin texto ni herramientas. Daimon quedaba mudo, escuchando, y parecía congelado.
def _muted_session(model):
    return HablationxSession(
        config=SessionConfig(action_speed="fast", frame_settle_timeout_s=0.05, max_fps=100),
        model=model,
        source=FakeSource(),
        hands=RecordingHands(),
        overlay=NullOverlay(),
        ledger=EvidenceLedger(),
    )


def test_un_turno_mudo_se_reintenta_una_vez():
    async def scenario():
        model = ScriptedModel(
            [
                [StreamDone(reason="length")],
                [ToolCallDone(call_id="c1", name="say", arguments='{"text": "Veo el editor."}'), StreamDone()],
            ]
        )
        session = _muted_session(model)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("decime qué ves")
        said = await wait_event(session, lambda e: e["kind"] == "said", timeout=3.0)
        await session.close()
        return said, model

    said, model = asyncio.run(scenario())
    assert said["text"] == "Veo el editor."
    assert len(model.seen) == 2
    assert all(m.get("role") != "assistant" or m.get("content") or m.get("tool_calls") for m in model.seen[1])


def test_si_sigue_mudo_avisa_en_vez_de_quedar_callado():
    async def scenario():
        model = ScriptedModel([[StreamDone(reason="length")], [StreamDone(reason="length")]])
        session = _muted_session(model)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("decime qué ves")
        error = await wait_event(session, lambda e: e["kind"] == "error", timeout=3.0)
        said = await wait_event(session, lambda e: e["kind"] == "said", timeout=1.0)
        await session.close()
        return error, said, model

    error, said, model = asyncio.run(scenario())
    assert len(model.seen) == 2
    assert "repetís" in said["text"] and error["text"] == said["text"]


# 17/12, probado en el escritorio del autor: tras escribir, el modelo veía el editor vacío y escribía de nuevo.
# El primer cuadro distinto llegaba a los 0,02–0,07 s y sólo cambiaba la barra de arriba (CPU, reloj); el texto
# aparece en la captura a los 0,12–0,22 s. La espera tomaba ese primer cuadro como «ya cambió».
class LaggySource:
    """Antes del gesto, 100 px; justo después, un cuadro que sólo cambia la barra (102); a los 0,2 s, el efecto (104)."""

    def __init__(self) -> None:
        self.acted_at: float | None = None

    async def capture(self, *, max_width=1280, quality=82, fps=12.0) -> Frame:
        await asyncio.sleep(0.01)
        width = 100
        if self.acted_at is not None:
            width = 104 if time.monotonic() - self.acted_at >= 0.2 else 102
        frame = make_frame(width, image_w=width)
        # La hora de verdad: la espera compara contra el reloj de la sesión.
        return Frame(shots=frame.shots, ts=time.monotonic(), digest=frame.digest, capture_ms=0.0)

    async def close(self) -> None:
        return None


class TimedHands(NullHands):
    def __init__(self, source: LaggySource) -> None:
        super().__init__()
        self.source = source

    async def type_text(self, text: str) -> None:
        self.source.acted_at = time.monotonic()


def test_tras_un_gesto_el_modelo_ve_el_efecto_y_no_un_cuadro_de_antes():
    async def scenario():
        source = LaggySource()
        model = ScriptedModel(
            [
                [ToolCallDone(call_id="c1", name="type", arguments='{"text": "hola"}'), StreamDone()],
                [ToolCallDone(call_id="c2", name="done", arguments='{"summary": "ok"}'), StreamDone()],
            ]
        )
        session = HablationxSession(
            config=SessionConfig(action_speed="fast", frame_settle_timeout_s=1.0, max_fps=100, marks=False),
            model=model,
            source=source,
            hands=TimedHands(source),
            overlay=NullOverlay(),
            ledger=EvidenceLedger(),
        )
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("escribí hola")
        await wait_event(session, lambda e: e["kind"] == "done", timeout=4.0)
        await session.close()
        return model

    model = asyncio.run(scenario())
    second_turn = json.dumps(model.seen[1][-1], ensure_ascii=False)
    assert "imagen 104x50" in second_turn, second_turn[:300]


def test_si_el_portal_no_suelta_al_cerrar_la_sesion_cierra_igual(monkeypatch):
    # Un ayudante trabado no puede dejar la sesión sin cerrar: el gestor espera ese cierre para abrir la próxima
    # y Hablationx quedaba bloqueado hasta reiniciar el host (/optimus 17/12).
    from daimon_host.hablationx import session as session_mod

    monkeypatch.setattr(session_mod, "CLEANUP_STEP_TIMEOUT_S", 0.2)

    class StuckSource(FakeSource):
        async def close(self) -> None:
            await asyncio.sleep(30)

    async def scenario():
        session = HablationxSession(
            model=ScriptedModel([]), source=StuckSource(), hands=NullHands(), overlay=NullOverlay()
        )
        session.start()
        session.stop("user")
        return await wait_event(session, lambda e: e["kind"] == "session.closed", timeout=2.0)

    closed = asyncio.run(asyncio.wait_for(scenario(), 5))
    assert closed["reason"] == "user"


class StillSource(FakeSource):
    """La pantalla no cambia nunca: como apretar «Guardar» en una app que no muestra nada."""

    async def capture(self, *, max_width=1280, quality=82, fps=12.0) -> Frame:
        self.captures += 1
        await asyncio.sleep(0.01)
        return make_frame(0)


def _same_click_then_done(times: int) -> ScriptedModel:
    turns = [
        [ToolCallDone(call_id=f"c{i}", name="click", arguments='{"x": 50, "y": 25}'), StreamDone(reason="tool_calls")]
        for i in range(times)
    ]
    turns.append([ToolCallDone(call_id="fin", name="done", arguments='{"summary": "listo"}'), StreamDone()])
    return ScriptedModel(turns)


def _run_still(model: ScriptedModel) -> tuple[RecordingHands, ScriptedModel, list[dict[str, Any]]]:
    async def scenario():
        hands = RecordingHands()
        session = HablationxSession(
            config=SessionConfig(action_speed="fast", frame_settle_timeout_s=0.05, max_fps=20, marks=False),
            model=model,
            source=StillSource(),
            hands=hands,
            overlay=NullOverlay(),
        )
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("apretá guardar")
        await wait_event(session, lambda e: e["kind"] == "done", timeout=5.0)
        history, _queue = session.events.subscribe()
        await session.close()
        return hands, model, history

    return asyncio.run(scenario())


def test_si_la_pantalla_no_cambia_no_repite_el_mismo_clic():
    """18/12: con la pantalla quieta tras «Guardar», el modelo apretaba 16 veces seguidas (27 s)."""
    hands, _model, history = _run_still(_same_click_then_done(3))
    clicks = [call for call in hands.calls if call[0] == "click"]
    assert len(clicks) == 1, clicks
    refused = [e for e in history if e["kind"] == "action.done" and "No lo repito" in str(e.get("summary"))]
    assert len(refused) == 2


def test_le_dice_al_modelo_que_la_pantalla_no_cambio():
    _hands, model, _history = _run_still(_same_click_then_done(1))
    after_click = [m for m in model.seen[1] if m["role"] == "user"][-1]
    text = after_click["content"] if isinstance(after_click["content"], str) else after_click["content"][0]["text"]
    assert "no cambió" in text and "done" in text


def test_otro_clic_en_otro_lugar_si_se_hace():
    turns = [
        [ToolCallDone(call_id="a", name="click", arguments='{"x": 50, "y": 25}'), StreamDone(reason="tool_calls")],
        [ToolCallDone(call_id="b", name="click", arguments='{"x": 10, "y": 10}'), StreamDone(reason="tool_calls")],
        [ToolCallDone(call_id="fin", name="done", arguments='{"summary": "listo"}'), StreamDone()],
    ]
    hands, _model, _history = _run_still(ScriptedModel(turns))
    assert len([call for call in hands.calls if call[0] == "click"]) == 2


def test_alternar_otro_clic_no_esquiva_el_freno_y_al_insistir_lo_da_por_hecho():
    a = '{"x": 50, "y": 25}'
    b = '{"x": 10, "y": 10}'
    turns = [
        [ToolCallDone(call_id=f"c{i}", name="click", arguments=where), StreamDone(reason="tool_calls")]
        for i, where in enumerate([a, b, a, b, a, b])
    ]
    hands, model, history = _run_still(ScriptedModel(turns))
    assert len([call for call in hands.calls if call[0] == "click"]) == 2
    done = [e for e in history if e["kind"] == "done"]
    assert done and "lo doy por hecho" in str(done[-1])
    assert len(model.seen) == 4, "corta después del segundo freno, sin gastar más vueltas"
