"""El kernel de Daimon va al frente del prompt en cada turno local.

Medido el 16/10/2026 con las 48 preguntas del kernel, por el camino real de la
app: sin kernel en el prompt, una pregunta sobre Daimon que el ruteador no
mandaba a ningún módulo (19 de 48) quedaba sin kernel y el modelo adivinaba
(Gemma dijo "Jest" donde el stack usa Vitest). Con el kernel como texto los dos
modelos aciertan 96–98%. Va primero y sin cambios entre turnos para que
llama-server reuse ese prefijo: se lee una vez, después es gratis.
"""

from __future__ import annotations

from types import SimpleNamespace

from daimon_host import chat_pipeline as cp
from daimon_host.backends import ChatMessage

KERNEL = "- daimon.test.javascript = Vitest"


def _state():
    return SimpleNamespace(auto_router=None, tools=SimpleNamespace(match=lambda _q: None, detect=lambda _q: None))


def _wire(monkeypatch, *, knowledge=(None, None), memories=()):
    monkeypatch.setattr(cp, "_fetch_tool_knowledge", lambda _q: knowledge)
    monkeypatch.setattr(cp._MISMEM, "recall_hits", lambda _q, **_kw: [{"text": t, "scope": "daimon"} for t in memories])
    monkeypatch.setattr(cp, "_kernel_text", lambda: KERNEL)
    monkeypatch.delenv("DAIMON_KERNEL_RESIDENT", raising=False)


def _system(ctx) -> str:
    systems = [m for m in ctx.messages if m.role == "system"]
    assert len(systems) == 1, "sigue habiendo un solo system"
    return systems[0].content


QUESTION = ChatMessage(role="user", content="¿Qué framework de testing de JavaScript se usa?")
PERSONA = ChatMessage(role="system", content="Sos Hesper, hablás en voseo.")


def test_a_local_turn_starts_with_the_kernel_before_the_persona(monkeypatch):
    _wire(monkeypatch)
    ctx = cp.build_prompt_context(_state(), [PERSONA, QUESTION], stays_local=True)

    text = _system(ctx)
    assert KERNEL in text
    assert text.index(KERNEL) < text.index("Sos Hesper"), "el kernel va primero: es el prefijo que se reusa"


def test_a_local_turn_without_a_client_system_still_gets_the_kernel(monkeypatch):
    _wire(monkeypatch)
    ctx = cp.build_prompt_context(_state(), [QUESTION], stays_local=True)

    assert KERNEL in _system(ctx)
    assert [m.role for m in ctx.messages] == ["system", "user"]


def test_the_prefix_does_not_change_between_turns(monkeypatch):
    """Lo que varía por turno (memoria, conocimiento) va después: el comienzo es idéntico."""
    _wire(monkeypatch, memories=("le gusta el mate",))
    first = _system(cp.build_prompt_context(_state(), [PERSONA, QUESTION], stays_local=True))
    _wire(monkeypatch, knowledge=("texto del manual de uv", "uv"), memories=("toma café",))
    second = _system(
        cp.build_prompt_context(_state(), [PERSONA, ChatMessage(role="user", content="¿y uv?")], stays_local=True)
    )

    stable = first[: first.index("Sos Hesper, hablás en voseo.") + len("Sos Hesper, hablás en voseo.")]
    assert second.startswith(stable)


def test_a_turn_that_can_reach_the_cloud_does_not_carry_it(monkeypatch):
    _wire(monkeypatch)
    ctx = cp.build_prompt_context(_state(), [PERSONA, QUESTION], stays_local=False)

    assert KERNEL not in _system(ctx)


def test_with_knowledge_off_there_is_no_kernel(monkeypatch):
    _wire(monkeypatch)
    ctx = cp.build_prompt_context(_state(), [PERSONA, QUESTION], stays_local=True, knowledge=False)

    assert KERNEL not in _system(ctx)


def test_a_greeting_for_the_helper_stays_light(monkeypatch):
    """El saludo lo contesta el auxiliar chico en CPU: miles de tokens de kernel lo volverían lento."""
    _wire(monkeypatch)
    ctx = cp.build_prompt_context(_state(), [PERSONA, ChatMessage(role="user", content="hola")], stays_local=True)

    assert KERNEL not in _system(ctx)


def test_it_can_be_turned_off(monkeypatch):
    _wire(monkeypatch)
    monkeypatch.setenv("DAIMON_KERNEL_RESIDENT", "0")
    ctx = cp.build_prompt_context(_state(), [PERSONA, QUESTION], stays_local=True)

    assert KERNEL not in _system(ctx)


def test_without_a_kernel_file_the_turn_goes_on(monkeypatch):
    _wire(monkeypatch)
    monkeypatch.setattr(cp, "_kernel_text", lambda: None)
    ctx = cp.build_prompt_context(_state(), [PERSONA, QUESTION], stays_local=True)

    assert _system(ctx).startswith("Sos Hesper")


def test_the_module_goes_as_text_with_or_without_the_kernel(monkeypatch):
    """Hasta el 5/11 un turno sin kernel (el que puede ir a la nube) contestaba con un estado KV
    precompilado. Se sacó: no sumaba aciertos (47/48 en texto y en KV, 23/10) y su
    `--swa-full` no dejaba entrar la MTP. Ahora el módulo va como texto siempre."""
    _wire(monkeypatch, knowledge=("texto del manual de uv", "uv"))
    for stays_local in (True, False):
        ctx = cp.build_prompt_context(_state(), [PERSONA, QUESTION], stays_local=stays_local)
        assert ctx.knowledge_spore == "uv"
        # Delante de la pregunta, no en el system: test_prompt_prefix_stable.py.
        assert "texto del manual de uv" in ctx.messages[-1].content


def test_the_real_kernel_file_is_found():
    cp._kernel_text.cache_clear()
    text = cp._kernel_text()

    assert text and "daimon.host.python.port = 8082" in text
