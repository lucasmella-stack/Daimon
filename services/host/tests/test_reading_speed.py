"""El kernel va en el turno sólo si el motor lee rápido.

Medido el 28/12/2026 con Gemma 4 E4B sólo en procesador, 10 hilos: 4.169 tokens a 31 por segundo son
2 min 15 hasta la primera respuesta; sin el kernel, 501 tokens y 14 s. La beta.4 no lo notaba porque la
Charla instalada le hablaba al motor sin pasar por el host.
"""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from daimon_host import chat_pipeline as cp
from daimon_host import reading_speed
from daimon_host.backends import ChatMessage, OpenAICompatBackend

GEMMA = "gemma4-e4b"


def _timings(n: int, tps: float) -> dict:
    return {"prompt_n": n, "prompt_per_second": tps, "predicted_n": 20, "predicted_per_second": 8.0}


@pytest.fixture
def speeds(tmp_path, monkeypatch):
    """El archivo de este test, y una función para arrancar de nuevo como si se reabriera la app."""
    path = tmp_path / "run" / "lectura.json"
    monkeypatch.setattr(reading_speed, "speeds_file", lambda: path)
    reading_speed.forget()
    return path


@pytest.mark.parametrize(("vram_gb", "fast"), [(0.0, False), (2.0, False), (4.0, True), (24.0, True)])
def test_without_a_measure_the_card_decides(speeds, monkeypatch, vram_gb, fast):
    monkeypatch.setattr(reading_speed, "_card_gb", lambda: vram_gb)
    assert reading_speed.reads_fast(GEMMA) is fast


@pytest.mark.parametrize(("vram_gb", "tps", "fast"), [(8.0, 31.5, False), (0.0, 580.0, True), (4.0, 125.0, True)])
def test_what_was_measured_wins_over_the_card(speeds, monkeypatch, vram_gb, tps, fast):
    monkeypatch.setattr(reading_speed, "_card_gb", lambda: vram_gb)
    reading_speed.note(GEMMA, _timings(4169, tps))
    assert reading_speed.reads_fast(GEMMA) is fast


def test_reading_slowly_with_the_machine_busy_does_not_change_it(speeds, monkeypatch):
    monkeypatch.setattr(reading_speed, "_card_gb", lambda: 0.0)
    for tps in (580.0, 22.0, 31.0):
        reading_speed.note(GEMMA, _timings(4169, tps))
    assert reading_speed.reads_fast(GEMMA) is True


def test_each_model_has_its_own_speed(speeds, monkeypatch):
    monkeypatch.setattr(reading_speed, "_card_gb", lambda: 0.0)
    reading_speed.note("chico", _timings(4169, 900.0))
    assert (reading_speed.reads_fast("chico"), reading_speed.reads_fast(GEMMA)) == (True, False)


def test_it_holds_while_the_host_is_up(speeds, monkeypatch):
    """Cambiarlo a mitad de una charla mueve el prefijo y el motor relee todo."""
    monkeypatch.setattr(reading_speed, "_card_gb", lambda: 0.0)
    assert reading_speed.reads_fast(GEMMA) is False
    reading_speed.note(GEMMA, _timings(4169, 580.0))
    assert reading_speed.reads_fast(GEMMA) is False
    reading_speed.forget()  # la app se reabrió
    assert reading_speed.reads_fast(GEMMA) is True


@pytest.mark.parametrize(
    "timings",
    [None, {}, _timings(660, 197.6), _timings(4169, float("nan")), _timings(4169, 0.0), {"prompt_n": "x"}, "texto"],
)
def test_what_does_not_measure_the_kernel_is_not_noted(speeds, timings):
    """Lo corto engaña: en procesador, el mismo modelo leyó 660 tokens a 197 por segundo y 4.541 a 59."""
    reading_speed.note(GEMMA, timings)
    assert not speeds.exists()


def test_it_keeps_only_the_last_readings(speeds):
    for tps in range(100, 120):
        reading_speed.note(GEMMA, _timings(4169, float(tps)))
    assert json.loads(speeds.read_text(encoding="utf-8")) == {GEMMA: [117.0, 118.0, 119.0]}


@pytest.mark.parametrize("broken", ["{", "[]", '{"gemma4-e4b": "rápido"}', '{"gemma4-e4b": [null, "x"]}'])
def test_a_broken_file_counts_as_not_measured(speeds, monkeypatch, broken):
    speeds.parent.mkdir(parents=True)
    speeds.write_text(broken, encoding="utf-8")
    monkeypatch.setattr(reading_speed, "_card_gb", lambda: 8.0)
    assert reading_speed.reads_fast(GEMMA) is True
    reading_speed.note(GEMMA, _timings(4169, 31.0))
    assert json.loads(speeds.read_text(encoding="utf-8"))[GEMMA] == [31.0]


def test_a_full_disk_does_not_break_the_turn(speeds, monkeypatch):
    def no_space(*_args, **_kwargs):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(reading_speed.os, "replace", no_space)
    reading_speed.note(GEMMA, _timings(4169, 31.0))
    assert list(speeds.parent.iterdir()) == [], "no deja el temporal"


@pytest.mark.parametrize("streaming", [False, True])
def test_a_real_turn_notes_how_fast_it_read(speeds, streaming):
    text = {"content": "hola"}
    # Un llama-server contesta con el nombre que tiene cargado: se anota el que se le pidió, que es el que
    # después se consulta.
    reply = {"model": "otro.gguf", "choices": [{"message": text, "delta": text}], "timings": _timings(4169, 44.0)}
    backend = OpenAICompatBackend(
        "http://x/v1", GEMMA, post_fn=lambda *_args: reply, stream_fn=lambda *_args: iter([reply])
    )
    ask = [ChatMessage(role="user", content="hola")]
    if streaming:
        list(backend.generate_stream(ask))
    else:
        backend.generate(ask)
    assert json.loads(speeds.read_text(encoding="utf-8")) == {GEMMA: [44.0]}


# ── El pedido que se arma con esa respuesta ─────────────────────────────────

KERNEL = "- daimon.test.javascript = Vitest"
PERSONA = ChatMessage(role="system", content="Sos Hesper, hablás en voseo.")
QUESTION = ChatMessage(role="user", content="¿Qué framework de testing de JavaScript se usa?")


def _turn(monkeypatch, *messages, module=(None, None), **kwargs):
    monkeypatch.setattr(cp, "_fetch_tool_knowledge", lambda _q: module)
    monkeypatch.setattr(cp._MISMEM, "recall_hits", lambda _q, **_kw: [])
    monkeypatch.setattr(cp, "_kernel_text", lambda: KERNEL)
    state = SimpleNamespace(
        auto_router=None,
        tools=SimpleNamespace(match=lambda _q: None, detect=lambda _q: None),
        local=SimpleNamespace(model_id=GEMMA),
    )
    return cp.build_prompt_context(state, list(messages), stays_local=True, **kwargs).messages


@pytest.fixture
def slow_engine(speeds, monkeypatch):
    monkeypatch.delenv("DAIMON_KERNEL_RESIDENT", raising=False)
    monkeypatch.setattr(reading_speed, "_card_gb", lambda: 0.0)


def test_a_slow_engine_does_not_read_the_kernel_but_keeps_the_language_rule(slow_engine, monkeypatch):
    system = _turn(monkeypatch, PERSONA, QUESTION)[0]
    assert KERNEL not in system.content and "Manual interno" not in system.content
    assert system.content.startswith("Idioma:") and system.content.endswith("Sos Hesper, hablás en voseo.")


def test_a_slow_engine_still_gets_what_the_question_touches(slow_engine, monkeypatch):
    question = _turn(monkeypatch, PERSONA, QUESTION, module=("texto del manual de vitest", "vitest"))[-1]
    assert "texto del manual de vitest" in question.content


def test_a_greeting_and_what_follows_share_the_whole_prefix(slow_engine, monkeypatch):
    """«hola» no lleva la consigna del kernel: si acá cambiara el comienzo, el segundo mensaje releería todo."""
    greeting = ChatMessage(role="user", content="hola")
    first = _turn(monkeypatch, PERSONA, greeting)
    second = _turn(monkeypatch, PERSONA, greeting, ChatMessage(role="assistant", content="¡Hola!"), QUESTION)
    assert second[: len(first)] == first


def test_knowledge_off_leaves_the_system_as_it_came(slow_engine, monkeypatch):
    assert _turn(monkeypatch, PERSONA, QUESTION, knowledge=False)[0].content == PERSONA.content


@pytest.mark.parametrize(("forced", "goes"), [("1", True), ("0", False)])
def test_the_switch_wins_over_the_speed(slow_engine, monkeypatch, forced, goes):
    monkeypatch.setenv("DAIMON_KERNEL_RESIDENT", forced)
    assert (KERNEL in _turn(monkeypatch, PERSONA, QUESTION)[0].content) is goes
