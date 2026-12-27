"""La nota honesta cuando el modelo local no puede ver una imagen.

El portón de calidad del modo híbrido (escalar a la nube si el local dudaba)
se quitó con el modo el 26/9/2026; queda lo que no dependía de él.
"""

from __future__ import annotations

from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.escalation import _resolve_action
from daimon_host.policy import EscalationAction


def _image_message() -> ChatMessage:
    return ChatMessage(
        role="user",
        content=[
            {"type": "text", "text": "qué ves en pantalla?"},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64,xx"}},
        ],
    )


def test_local_reply_to_an_image_always_gets_the_honest_note_even_if_the_model_ignores_the_hint():
    # The model is given an instruction embedded in the prompt asking it to admit
    # it can't see the image, but nothing GUARANTEES a small model complies -- it
    # might just confidently answer as if it saw something. This reply mentions
    # nothing about images/screens at all, simulating that non-compliance.
    local_result = BackendResult(content="Che, todo bien por acá.", model_id="daimon-r")
    resolved = _resolve_action(
        EscalationAction.USE_LOCAL,
        local_result,
        cloud_backend=None,
        messages=[_image_message()],
        requested_model=None,
    )
    assert "no puedo ver" in resolved.content.lower()
    assert resolved.source == "local"


def test_local_reply_without_an_image_is_untouched():
    local_result = BackendResult(content="Che, todo bien por acá.", model_id="daimon-r")
    resolved = _resolve_action(
        EscalationAction.USE_LOCAL,
        local_result,
        cloud_backend=None,
        messages=[ChatMessage(role="user", content="hola")],
        requested_model=None,
    )
    assert resolved.content == "Che, todo bien por acá."
