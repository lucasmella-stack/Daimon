"""El 👍 del chat: `POST /v1/chat/remember` guarda el intercambio en misMEM.

Antes vivía en `/v1/sensei/correct` con `rating: "up"`. El modo Sensei se
retiró el 27/9/2026 y el 👍 era lo único de esa ruta que no necesitaba al
corrector, así que se mudó al router del chat.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from daimon_host.backends import StubBackend
from daimon_host.chat_support import _MISMEM
from daimon_host.schemas import REMEMBER_MESSAGES_MAX, REMEMBER_TEXT_MAX
from daimon_host.server import create_app


@pytest.fixture
def remembered(monkeypatch) -> list[dict[str, str]]:
    calls: list[dict[str, str]] = []

    def fake_remember_async(title: str, content: str) -> None:
        calls.append({"title": title, "content": content})

    monkeypatch.setattr(_MISMEM, "remember_async", fake_remember_async)
    return calls


def _mismem_configured(monkeypatch, configured: bool) -> None:
    """Fija si misMEM está configurado sin leer el entorno ni tocar uno real.

    `remember_async` ya está reemplazado por `remembered`: nada sale del test.
    """
    monkeypatch.setattr(type(_MISMEM), "enabled", property(lambda _self: configured))


def _app(tmp_path):
    return create_app(
        local_backend=StubBackend(),
        cloud_backend=None,
        config_path=tmp_path / "host.json",
    )


def test_remember_saves_the_real_question_and_the_approved_reply(tmp_path, remembered, monkeypatch):
    _mismem_configured(monkeypatch, True)
    client = TestClient(_app(tmp_path))
    resp = client.post(
        "/v1/chat/remember",
        json={
            "messages": [
                {"role": "user", "content": "¿cómo reinicio?"},
                {"role": "assistant", "content": "Con reboot."},
                {"role": "user", "content": "¿y sin ser root?"},
                {"role": "assistant", "content": "Probá sudo reboot."},
            ],
            "content": "Probá sudo reboot.",
        },
    )
    assert resp.status_code == 200
    assert resp.json() == {"remembered": True}
    assert remembered == [
        {
            "title": "¿y sin ser root?",
            "content": "Usuario: ¿y sin ser root?\nDaimon: Probá sudo reboot.",
        }
    ]


def test_a_private_reply_is_never_remembered(tmp_path, remembered, monkeypatch):
    """El 👍 de una respuesta armada con datos privados no la manda a misMEM."""
    _mismem_configured(monkeypatch, True)
    client = TestClient(_app(tmp_path))
    resp = client.post(
        "/v1/chat/remember",
        json={
            "messages": [
                {"role": "user", "content": "¿con qué te pedí ayuda?"},
                {"role": "assistant", "content": "Con criar alpacas."},
            ],
            "content": "Con criar alpacas.",
            "private": True,
        },
    )

    assert resp.status_code == 200
    assert resp.json() == {"remembered": False}
    assert remembered == []


def test_remember_rejects_a_body_without_the_reply(tmp_path, remembered):
    client = TestClient(_app(tmp_path))
    resp = client.post("/v1/chat/remember", json={"messages": [{"role": "user", "content": "hola"}]})
    assert resp.status_code == 422
    assert remembered == []


def test_remember_says_it_did_not_remember_when_mismem_is_not_configured(tmp_path, remembered, monkeypatch):
    """Sin misMEM el 👍 no guarda nada: el host lo dice, y el shell no lo pinta
    como guardado (`useConversationLifecycle.test.tsx`)."""
    _mismem_configured(monkeypatch, False)
    client = TestClient(_app(tmp_path))
    resp = client.post(
        "/v1/chat/remember",
        json={"messages": [{"role": "user", "content": "hola"}], "content": "todo bien"},
    )
    assert resp.status_code == 200
    assert resp.json() == {"remembered": False}


@pytest.mark.parametrize(
    "body",
    [
        {"messages": [{"role": "user", "content": "hola"}], "content": "x" * (REMEMBER_TEXT_MAX + 1)},
        {"messages": [{"role": "user", "content": "x" * (REMEMBER_TEXT_MAX + 1)}], "content": "ok"},
        {"messages": [{"role": "user", "content": "hola"}] * (REMEMBER_MESSAGES_MAX + 1), "content": "ok"},
    ],
    ids=["respuesta", "mensaje", "cantidad"],
)
def test_remember_rejects_a_body_over_its_limits(tmp_path, remembered, body):
    client = TestClient(_app(tmp_path))
    resp = client.post("/v1/chat/remember", json=body)
    assert resp.status_code == 422
    assert remembered == []
