"""Cuando el modelo local VE, la imagen le llega y nadie miente ni escala de más.

El pipeline se escribió cuando el local era un 1.5B de texto puro: le sacaba la
imagen, la describía con un VLM chico aparte y, si eso fallaba, le avisaba al
usuario que "este modelo local es solo texto". Con Qwen3-VL + mmproj ese
supuesto venció.
"""

from __future__ import annotations

from daimon_host.backends import ChatMessage
from daimon_host.routes.chat_routes import _text_only_for_local


def _img(text: str = "¿qué ves?") -> ChatMessage:
    return ChatMessage(
        role="user",
        content=[
            {"type": "text", "text": text},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
        ],
    )


def test_image_reaches_a_seeing_local_untouched():
    out, handled = _text_only_for_local([_img()], None, local_sees=True)
    assert handled is True
    assert out[0].content == _img().content, "la imagen tiene que llegar intacta"


def test_no_false_text_only_note_when_local_sees():
    out, _ = _text_only_for_local([_img()], None, local_sees=True)
    assert "solo texto" not in str(out[0].content)


def test_blind_local_still_gets_the_honest_note():
    """El camino viejo sigue intacto para backends ciegos."""
    out, handled = _text_only_for_local([_img()], None, local_sees=False)
    assert handled is False
    assert "no puede verla" in str(out[0].content).lower()


def test_text_only_messages_are_untouched_either_way():
    msgs = [ChatMessage(role="user", content="hola")]
    for sees in (True, False):
        out, handled = _text_only_for_local(msgs, None, local_sees=sees)
        assert out[0].content == "hola"
        assert handled is False
