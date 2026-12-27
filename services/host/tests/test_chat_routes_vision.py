"""Tests for the local vision-captioner integration in chat_routes.py.

Covers the piece that turns an honest-but-useless "can't see this" note into
a real image description for daimon-x/R, and the guard that skips the local
captioner when the turn is going to escalate to cloud for the image anyway
(no point spending CPU time on a draft that gets thrown away).
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from daimon_host.backends import ChatMessage, StubBackend
from daimon_host.policy import EscalationMode, EscalationPolicy
from daimon_host.routes.chat_routes import (
    _LOCAL_CANNOT_SEE_NOTE,
    _should_try_local_caption,
    _text_only_for_local,
)
from daimon_host.server import create_app
from daimon_host.vision_captioner import VisionCaptioner, VisionCaptionerError


class _FakeAppState:
    def __init__(self, cloud_backend=None):
        self.cloud_backend = cloud_backend


def _image_message() -> ChatMessage:
    return ChatMessage(
        role="user",
        content=[
            {"type": "text", "text": "qué es esto?"},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64,xx"}},
        ],
    )


def test_working_captioner_replaces_the_honest_note_with_a_real_description():
    captioner = VisionCaptioner(
        post_fn=lambda url, payload: {
            "choices": [{"message": {"content": "Una terminal mostrando un traceback de Python."}}]
        }
    )

    out, captioned = _text_only_for_local([_image_message()], captioner)

    assert captioned is True
    assert "Una terminal mostrando un traceback de Python." in out[0].content
    assert "no puede verla" not in out[0].content.lower()


def test_failing_captioner_falls_back_to_the_honest_note():
    class _RaisingCaptioner(VisionCaptioner):
        def caption(self, image_url: str) -> str:
            raise VisionCaptionerError("captioner caído")

    out, captioned = _text_only_for_local([_image_message()], _RaisingCaptioner())

    assert captioned is False
    assert _LOCAL_CANNOT_SEE_NOTE in out[0].content


def test_no_captioner_configured_falls_back_to_the_honest_note():
    out, captioned = _text_only_for_local([_image_message()], None)
    assert captioned is False
    assert _LOCAL_CANNOT_SEE_NOTE in out[0].content


def test_text_only_messages_are_untouched():
    msgs = [ChatMessage(role="user", content="hola")]
    out, captioned = _text_only_for_local(msgs, None)
    assert captioned is False
    assert out[0].content == "hola"


def test_should_skip_the_captioner_in_cloud_mode_with_cloud_configured():
    # La imagen la ve la nube: describirla en local sería CPU tirada.
    state = _FakeAppState(cloud_backend=object())
    policy = EscalationPolicy(mode=EscalationMode.CLOUD_ALWAYS)
    assert _should_try_local_caption(policy, state) is False


def test_should_try_the_captioner_in_local_only_mode():
    state = _FakeAppState(cloud_backend=object())
    policy = EscalationPolicy(mode=EscalationMode.LOCAL_ONLY)
    assert _should_try_local_caption(policy, state) is True


def test_should_try_the_captioner_in_cloud_mode_without_cloud_configured():
    # Modo nube pero sin nube: contesta el local, así que la descripción sirve.
    state = _FakeAppState(cloud_backend=None)
    policy = EscalationPolicy(mode=EscalationMode.CLOUD_ALWAYS)
    assert _should_try_local_caption(policy, state) is True


def test_end_to_end_local_only_chat_with_an_image_uses_the_real_caption(tmp_path):
    # Full HTTP round-trip (not calling _text_only_for_local directly): proves
    # the captioner is actually wired into _generate_local's real call path,
    # not just correct in isolation.
    captioner = VisionCaptioner(
        post_fn=lambda url, payload: {
            "choices": [{"message": {"content": "Un IDE con un error de sintaxis resaltado en rojo."}}]
        }
    )
    app = create_app(
        local_backend=StubBackend(),
        cloud_backend=None,
        vision_captioner=captioner,
        config_path=tmp_path / "host.json",
    )
    client = TestClient(app)

    resp = client.post(
        "/v1/chat/completions",
        json={
            "routing_mode": "local",
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": "qué error tengo?"},
                        {"type": "image_url", "image_url": {"url": "data:image/png;base64,xx"}},
                    ],
                }
            ],
        },
    )

    assert resp.status_code == 200
    reply = resp.json()["choices"][0]["message"]["content"]
    assert "Un IDE con un error de sintaxis resaltado en rojo." in reply
    # Bug real encontrado escribiendo este test: el backstop determinista de
    # escalation.py (agregado antes de que existiera el captioner) agregaba
    # "no puedo ver la imagen" IGUAL aunque el captioner sí la haya descrito --
    # contradictorio. `captioned` corta eso.
    assert "no puedo ver la imagen" not in reply.lower()
