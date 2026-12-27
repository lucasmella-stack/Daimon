"""El cuadro explicativo: cuando la persona pide que le expliquen algo, la charla le pide al modelo un
bloque ```cuadro que el chat dibuja.

La consigna va al final del último mensaje de la persona y no en el system: así el prefijo que
llama-server reusa queda igual en todos los turnos.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from daimon_host import chat_pipeline as cp
from daimon_host.backends import ChatMessage


def _state():
    return SimpleNamespace(auto_router=None, tools=SimpleNamespace(match=lambda _q: None, detect=lambda _q: None))


@pytest.fixture(autouse=True)
def _quiet(monkeypatch):
    monkeypatch.setattr(cp, "_fetch_tool_knowledge", lambda _q: (None, None))
    monkeypatch.setattr(cp._MISMEM, "recall_hits", lambda _q, **_kw: [])


@pytest.mark.parametrize(
    "text",
    [
        "¿Cómo funciona un embalse?",
        "explicame la fotosíntesis",
        "Explícame qué es un transformador",
        "¿Qué es una API?",
        "¿cuál es la diferencia entre RAM y disco?",
        "dibujame cómo viaja un mail",
        "hacé un cuadro con las partes de una célula",
    ],
)
def test_un_pedido_de_explicacion_pide_el_cuadro(text):
    assert cp.wants_cuadro(text)


@pytest.mark.parametrize(
    "text",
    ["hola", "escribime un mail para mi jefe", "¿qué hora es?", "pasame la receta de ñoquis", ""],
)
def test_lo_demas_no_pide_cuadro(text):
    assert not cp.wants_cuadro(text)


def test_la_consigna_va_al_final_de_la_pregunta_y_no_toca_el_system():
    ctx = cp.build_prompt_context(
        _state(),
        [
            ChatMessage(role="system", content="Sos Daimon."),
            ChatMessage(role="user", content="¿Cómo funciona un embalse?"),
        ],
    )
    question = ctx.messages[-1].content
    assert question.startswith("¿Cómo funciona un embalse?")
    assert "```cuadro" in question and '"tipo"' in question
    assert "cuadro" not in ctx.messages[0].content


def test_sin_pedido_de_explicacion_la_pregunta_queda_igual():
    ctx = cp.build_prompt_context(_state(), [ChatMessage(role="user", content="escribime un mail para mi jefe")])
    assert ctx.messages[-1].content == "escribime un mail para mi jefe"


def test_con_foto_la_consigna_va_como_otra_parte_de_texto():
    content = [
        {"type": "text", "text": "¿qué es esto?"},
        {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
    ]
    ctx = cp.build_prompt_context(_state(), [ChatMessage(role="user", content=content)])
    parts = ctx.messages[-1].content
    assert parts[:2] == content
    assert parts[-1]["type"] == "text" and "```cuadro" in parts[-1]["text"]
