"""La voz de Hablationx (/optimus 17/12): contestar «sí» por voz, no cortar con «listo», no creerle a Whisper.

- Con una confirmación abierta, decir «sí» cancelaba la acción: la voz interrumpía el turno que esperaba el Sí.
- «ya, listo», «para eso» o «bueno, listo» cerraban la sesión, por ejemplo al contestar una pregunta.
- Lo que Whisper inventa con silencio («Subtítulos realizados por…») cortaba el turno como si fuera un pedido.
"""

from __future__ import annotations

import asyncio
import logging
import re
from pathlib import Path

import pytest
from test_hablationx_loop import FakeSource, RecordingHands, ScriptedModel, wait_event

from daimon_host.hablationx.evidence import EvidenceLedger
from daimon_host.hablationx.overlay import NullOverlay
from daimon_host.hablationx.phrases import SUBTITLE_FILLERS, confirm_answer, is_likely_hallucination, is_stop_phrase
from daimon_host.hablationx.protocol import StreamDone, ToolCallDone
from daimon_host.hablationx.session import HablationxSession, SessionConfig


@pytest.mark.parametrize(
    "text", ["ya, listo", "para eso", "para todo", "bueno, listo", "listo", "termina eso", "ya salí"]
)
def test_frases_comunes_no_cortan(text):
    assert not is_stop_phrase(text)


@pytest.mark.parametrize("text", ["cortá", "basta", "frená", "stop", "pará", "Daimon, cortala", "listo, cortá"])
def test_las_ordenes_de_corte_siguen_cortando(text):
    assert is_stop_phrase(text)


# Lo que Whisper small devolvió el 19/12 al pasarle órdenes de corte dichas con tres voces de Daimon: entendía la
# orden, pero la regla no aceptaba el infinitivo, el «para» repetido ni a «Daimon» mal oído.
@pytest.mark.parametrize(
    "text",
    [
        "cortar",
        "listo, cortad",
        "Deimos cortar.",
        "frenar",
        "para para",
        "¿Para? ¿Para?",
        "Para para...",
        "para dengón.",
        "Taiman, cortá",
        "Brena.",
        "Masta.",
        "Sto.",
        "Para demon.",
    ],
)
def test_corta_con_lo_que_whisper_oye_de_una_orden(text):
    assert is_stop_phrase(text)


# /optimus 19/12: a una letra de «corta» o «basta» hay palabras de todos los días. «Hasta ya» o «la carta» cerraban
# la sesión a mitad de un pedido.
@pytest.mark.parametrize("text", ["hasta", "hasta ya", "carta", "la costa", "pasta", "torta", "ya, la porta"])
def test_palabras_comunes_a_una_letra_de_cortar_no_cortan(text):
    assert not is_stop_phrase(text)


@pytest.mark.parametrize(
    "text",
    [
        "para para mañana",
        "cortar el párrafo",
        "para ver",
        "frenar el auto",
        "para eso para",
        "hasta mañana",
        "y esto",
        "pasta con tuco",
        "esto",
    ],
)
def test_las_variantes_nuevas_no_cortan_pedidos(text):
    assert not is_stop_phrase(text)


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("sí", True),
        ("Sí, dale.", True),
        ("hacelo", True),
        ("no", False),
        ("No, mejor no.", False),
        ("abrí Gmail", None),
    ],
)
def test_respuestas_a_una_confirmacion(text, expected):
    assert confirm_answer(text) is expected


@pytest.mark.parametrize(
    "text",
    [
        "Subtítulos realizados por la comunidad de Amara.org",
        "¡Suscríbete!",
        "Gracias por ver el video.",
        "paz paz paz paz",
    ],
)
def test_lo_que_whisper_inventa(text):
    assert is_likely_hallucination(text)


@pytest.mark.parametrize("text", ["abrí el navegador", "gracias", "marcá el reloj de arriba"])
def test_lo_que_se_dice_de_verdad(text):
    assert not is_likely_hallucination(text)


def test_la_lista_de_muletillas_es_la_misma_que_la_del_core():
    """Una sola verdad: el core (TS) filtra el escritorio y el teléfono; Hablationx usa la misma lista."""
    core = Path(__file__).resolve().parents[3] / "packages" / "core" / "src" / "transcript.ts"
    block = core.read_text().split("const SUBTITLE_FILLERS = new RegExp(")[1].split("].join")[0]
    patterns = [p.replace("\\\\", "\\") for p in re.findall(r'^\s*"(.*)",\s*$', block, re.M)]
    assert patterns == list(SUBTITLE_FILLERS)


def _session(model) -> HablationxSession:
    return HablationxSession(
        config=SessionConfig(level="confirm_each", action_speed="fast", frame_settle_timeout_s=0.05, max_fps=100),
        model=model,
        source=FakeSource(),
        hands=RecordingHands(),
        overlay=NullOverlay(),
        ledger=EvidenceLedger(),
    )


def test_decir_si_por_voz_confirma_la_accion():
    async def scenario():
        model = ScriptedModel(
            turns=[
                [ToolCallDone(call_id="k1", name="key", arguments='{"keys": "ctrl+s"}'), StreamDone()],
                [StreamDone()],
            ]
        )
        session = _session(model)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("guardá el archivo")
        await wait_event(session, lambda e: e["kind"] == "confirm", timeout=3.0)
        await session._on_ear_event({"kind": "heard", "text": "Sí, dale.", "final": True})
        done = await wait_event(session, lambda e: e["kind"] == "action.done", timeout=3.0)
        kinds = [e["kind"] for e in session.events._history]
        await session.close()
        return done, kinds

    done, kinds = asyncio.run(scenario())
    assert done["status"] == "done"
    assert "confirm.cancelled" not in kinds


def test_lo_que_whisper_inventa_no_llega_al_modelo():
    async def scenario():
        model = ScriptedModel(turns=[[StreamDone()]])
        session = _session(model)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session._on_ear_event({"kind": "heard", "text": "Subtítulos realizados por la comunidad de Amara.org"})
        await asyncio.sleep(0.2)
        await session.close()
        return model, [e["kind"] for e in session.events._history]

    model, kinds = asyncio.run(scenario())
    assert model.seen == []
    assert "user.text" not in kinds


def test_para_un_pedido_largo_espera_mas_pausa_que_mientras_trabaja():
    """Con 0,65 s una pausa para pensar partía el pedido por la mitad (19/12). Mientras Daimon trabaja, la pausa
    sigue corta: ahí lo que se dice es «cortá» y tiene que llegar rápido."""

    async def scenario():
        model = ScriptedModel(
            turns=[
                [ToolCallDone(call_id="k1", name="key", arguments='{"keys": "ctrl+s"}'), StreamDone()],
                [StreamDone()],
            ]
        )
        session = _session(model)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        idle = session.ear.silence_s
        await session.say("guardá el archivo")
        await wait_event(session, lambda e: e["kind"] == "confirm", timeout=3.0)
        busy = session.ear.silence_s
        await session.resolve_confirm(True)
        for _ in range(100):
            if session._turn is None:
                break
            await asyncio.sleep(0.02)
        after = session.ear.silence_s
        await session.close()
        return idle, busy, after

    idle, busy, after = asyncio.run(scenario())
    assert idle >= 1.2
    assert busy <= 0.65
    assert after == idle


def test_el_registro_dice_que_hizo_y_por_que_cerro(caplog):
    caplog.set_level(logging.INFO, logger="daimon-host.hablationx")

    async def scenario():
        model = ScriptedModel(
            turns=[
                [ToolCallDone(call_id="k1", name="key", arguments='{"keys": "ctrl+s"}'), StreamDone()],
                [StreamDone()],
            ]
        )
        session = _session(model)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("guardá el archivo")
        await wait_event(session, lambda e: e["kind"] == "confirm", timeout=3.0)
        await session.resolve_confirm(True)
        await wait_event(session, lambda e: e["kind"] == "action.done", timeout=3.0)
        await session.say("cortá")
        await wait_event(session, lambda e: e["kind"] == "session.closed", timeout=5.0)

    asyncio.run(scenario())
    lines = [record.getMessage() for record in caplog.records]
    assert any("key" in line and "done" in line for line in lines), lines
    assert any("cerré" in line and "user" in line for line in lines), lines
    assert not any("guardá" in line for line in lines), "lo que dijo la persona no va al registro"


def test_el_host_muestra_el_registro_de_hablationx(capfd):
    from daimon_host.hablationx.manager import show_log

    log = logging.getLogger("daimon-host.hablationx")
    before = list(log.handlers), log.level
    # Si otra prueba ya armó la app, su registro apunta a una salida que ya no es la de esta.
    log.handlers[:] = []
    try:
        show_log()
        show_log()
        log.info("hablationx: prueba del registro")
    finally:
        log.handlers[:], log.level = before[0], before[1]
    err = capfd.readouterr().err
    assert err.count("prueba del registro") == 1


def test_el_registro_dice_que_camino_tomo_cada_pedido(caplog):
    """19/12: «no hizo nada» y el registro no decía si el pedido llegó ni por dónde fue."""
    caplog.set_level(logging.INFO, logger="daimon-host.hablationx")

    async def scenario():
        session = _session(ScriptedModel(turns=[[StreamDone()]]))
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("contame qué hay en la pantalla")
        for _ in range(100):
            if any("vuelta 1" in record.getMessage() for record in caplog.records):
                break
            await asyncio.sleep(0.02)
        await session.close()

    asyncio.run(scenario())
    lines = [record.getMessage() for record in caplog.records]
    assert any("6 palabras al modelo" in line for line in lines), lines
    assert any("vuelta 1 del modelo en" in line for line in lines), lines
    assert not any("pantalla" in line for line in lines), "lo que dijo la persona no va al registro"


def test_el_registro_dice_en_que_se_fue_cada_vuelta(caplog):
    """20/12: «va muy lento». El modelo suelto tarda 0,6 s y en la sesión 1,5 s: el registro tiene que decir
    cuánto es modelo, cuánto texto le llega y cuánto se espera entre vueltas, para atacar lo que pesa."""
    from daimon_host.hablationx.protocol import Usage

    caplog.set_level(logging.INFO, logger="daimon-host.hablationx")
    click = ToolCallDone(call_id="l1", name="look", arguments="{}")

    async def scenario():
        model = ScriptedModel(turns=[[click, StreamDone(usage=Usage(input_tokens=4321))], [StreamDone()]])
        session = _session(model)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("hacé clic arriba a la izquierda")
        for _ in range(100):
            if any("vuelta 2" in record.getMessage() for record in caplog.records):
                break
            await asyncio.sleep(0.02)
        await session.close()

    asyncio.run(scenario())
    lines = [record.getMessage() for record in caplog.records]
    first = next((line for line in lines if "vuelta 1 del modelo" in line), str(lines))
    assert "4321 tokens" in first, first
    assert "primer dato -1" not in first, "una vuelta con sólo herramientas también tiene primer token"
    assert any(re.search(r"entre vueltas: espera \d+ ms, ventana en números \d+ ms", line) for line in lines), lines
