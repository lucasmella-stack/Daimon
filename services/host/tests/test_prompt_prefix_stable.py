"""Lo que cambia con cada pregunta va pegado a la pregunta, no en el system.

Medido el 20/11/2026 con la charla del núcleo (Gemma E2B, ventana deslizante) y el prompt
armado por este mismo código: con el conocimiento y la memoria dentro del system, una pregunta
que trae otro módulo (o ninguno) cambia el texto en el medio y llama-server tira todo lo que
venía después. El segundo turno en frío releía 4171 tokens (24–31 s antes de la primera
palabra). Con esos bloques en el último mensaje de usuario leyó 71 (0,6 s): el system y el
historial quedan idénticos de un turno al siguiente.
"""

from __future__ import annotations

from types import SimpleNamespace

from daimon_host import chat_pipeline as cp
from daimon_host.backends import ChatMessage

KERNEL = "- daimon.test.javascript = Vitest"
PERSONA = ChatMessage(role="system", content="Sos Hesper, hablás en voseo.")


def _state():
    return SimpleNamespace(auto_router=None, tools=SimpleNamespace(match=lambda _q: None, detect=lambda _q: None))


def _wire(monkeypatch, *, knowledge=(None, None), memories=()):
    monkeypatch.setattr(cp, "_fetch_tool_knowledge", lambda _q: knowledge)
    monkeypatch.setattr(cp._MISMEM, "recall_hits", lambda _q, **_kw: [{"text": t, "scope": "daimon"} for t in memories])
    monkeypatch.setattr(cp, "_kernel_text", lambda: KERNEL)
    monkeypatch.delenv("DAIMON_KERNEL_RESIDENT", raising=False)


def test_knowledge_and_memory_ride_with_the_question_not_in_the_system(monkeypatch):
    _wire(monkeypatch, knowledge=("UV_HTTP_TIMEOUT = 30 segundos.", "uv"), memories=("le gusta el mate",))

    ctx = cp.build_prompt_context(
        _state(), [PERSONA, ChatMessage(role="user", content="¿el timeout de uv?")], stays_local=True
    )

    system, question = ctx.messages[0], ctx.messages[-1]
    assert [m.role for m in ctx.messages] == ["system", "user"]
    assert "30 segundos." not in system.content and "le gusta el mate" not in system.content
    assert "Sos Hesper" in system.content and KERNEL in system.content
    text = question.content
    assert (
        text.index("Conocimiento verificado")
        < text.index("Notas guardadas de conversaciones anteriores")
        < text.index("¿el timeout de uv?")
    )
    assert text.endswith("¿el timeout de uv?"), "la pregunta queda última, como la escribió la persona"


def test_a_new_question_with_another_module_keeps_everything_before_it_identical(monkeypatch):
    """El caso medido: el turno 2 trae otro conocimiento. Nada de lo ya leído puede cambiar."""
    first_q = ChatMessage(role="user", content="¿qué framework de tests usa?")
    _wire(monkeypatch, knowledge=("texto del manual de vitest", "vitest"), memories=("le gusta el mate",))
    first = cp.build_prompt_context(_state(), [PERSONA, first_q], stays_local=True).messages

    answer = ChatMessage(role="assistant", content="Vitest.")
    _wire(monkeypatch, knowledge=(None, None), memories=("toma café",))
    second = cp.build_prompt_context(
        _state(),
        [PERSONA, first_q, answer, ChatMessage(role="user", content="¿y cuánto tarda?")],
        stays_local=True,
    ).messages

    assert second[0] == first[0], "el system es el mismo texto en los dos turnos"
    assert second[1] == first_q, "el historial viaja tal cual lo mandó el cliente"
    assert second[2] == answer
    assert "toma café" in second[-1].content


def test_a_locked_profile_is_stable_and_stays_in_the_system(monkeypatch):
    _wire(monkeypatch, memories=("le gusta el mate",))
    private = "Lo que sé de la persona: cría alpacas."

    ctx = cp.build_prompt_context(
        _state(), [PERSONA, ChatMessage(role="user", content="¿qué crío?")], stays_local=True, private_context=private
    )

    assert "cría alpacas" in ctx.messages[0].content
    assert "cría alpacas" not in ctx.messages[-1].content
    assert "le gusta el mate" in ctx.messages[-1].content


def test_a_question_with_an_image_keeps_its_image(monkeypatch):
    _wire(monkeypatch, memories=("le gusta el mate",))
    image = {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}
    question = ChatMessage(role="user", content=[{"type": "text", "text": "¿qué ves?"}, image])

    ctx = cp.build_prompt_context(_state(), [PERSONA, question], stays_local=True)

    parts = ctx.messages[-1].content
    assert image in parts
    texts = [p["text"] for p in parts if p.get("type") == "text"]
    assert "le gusta el mate" in texts[0] and texts[-1] == "¿qué ves?"
