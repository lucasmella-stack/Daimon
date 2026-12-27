"""Un modelo de razonamiento puede gastar TODO el presupuesto pensando.

Medido contra deepseek-v4-pro con max_tokens=120 —exactamente lo que manda el
front en useProactiveThoughts y useOneShotPrompts—: 120 de 120 tokens en
`reasoning_tokens`, `content: ""`, `finish_reason: "length"`. Antes eso se
servía como respuesta buena con unsure=False: el usuario veía un mensaje vacío.
"""

from __future__ import annotations

from daimon_host.backends import ChatMessage
from daimon_host.backends.cloud import OpenAICompatBackend

_MSGS = [ChatMessage(role="user", content="dame una idea")]


def _reply(content, finish, reasoning=0, completion=0):
    return {
        "choices": [{"message": {"content": content}, "finish_reason": finish}],
        "model": "deepseek-v4-pro",
        "usage": {
            "completion_tokens": completion,
            "completion_tokens_details": {"reasoning_tokens": reasoning},
        },
    }


def test_retries_wider_when_reasoning_ate_the_whole_budget():
    seen = []

    def post(_url, _headers, payload):
        seen.append(payload["max_tokens"])
        if len(seen) == 1:
            return _reply("", "length", reasoning=120, completion=120)
        return _reply("una idea concreta", "stop", reasoning=37, completion=40)

    b = OpenAICompatBackend("http://x/v1", "deepseek-v4-pro", post_fn=post)
    out = b.generate(_MSGS, max_tokens=120)

    assert out.content == "una idea concreta"
    assert out.unsure is False
    assert seen == [120, 1024], "el reintento tiene que pedir más margen"


def test_retry_is_capped_and_happens_only_once():
    seen = []

    def post(_url, _headers, payload):
        seen.append(payload["max_tokens"])
        return _reply("", "length", reasoning=999, completion=999)

    b = OpenAICompatBackend("http://x/v1", "m", post_fn=post)
    out = b.generate(_MSGS, max_tokens=2000)

    assert len(seen) == 2, "un solo reintento, nunca un bucle"
    assert seen[1] <= 4096
    assert out.unsure is True, "vacío tras el reintento es un fallo, no una respuesta"


def test_a_normal_reply_is_untouched():
    calls = []

    def post(_url, _headers, payload):
        calls.append(payload)
        return _reply("todo bien", "stop", reasoning=10, completion=30)

    b = OpenAICompatBackend("http://x/v1", "m", post_fn=post)
    out = b.generate(_MSGS, max_tokens=120)
    assert out.content == "todo bien"
    assert out.unsure is False
    assert len(calls) == 1, "sin razonamiento desbordado no se reintenta"


def test_empty_without_length_cut_does_not_retry():
    """Un vacío con finish=stop es otra cosa: se marca unsure, no se reintenta."""
    calls = []

    def post(_url, _headers, payload):
        calls.append(payload)
        return _reply("", "stop", reasoning=0, completion=0)

    b = OpenAICompatBackend("http://x/v1", "m", post_fn=post)
    out = b.generate(_MSGS)
    assert len(calls) == 1
    assert out.unsure is True
