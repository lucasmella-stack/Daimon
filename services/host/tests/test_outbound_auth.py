"""Las llamadas SALIENTES del host a host-rs tienen que llevar la clave.

host-rs (`services/host-rs/src/auth.rs`) exige `X-Daimon-Key` en TODO salvo
`/health` y `/api/auth/*`. El host Python le pega a `/v1/spore/select`, `/v1/spore/confirm` y
`/v1/spore/knowledge` — y no mandaba la clave en ninguna.

Lo peligroso es que los tres callers son best-effort: se tragan la excepción.
Apenas se configuraba DAIMON_API_KEY (o sea, apenas el host se exponía por
Tailscale), host-rs devolvía 401, el `except` lo comía, y la inyección de spores,
la captura de correcciones y el routing de cre-allucination se apagaban SOLAS,
sin un solo log. Verde en los tests, muerto en producción.
"""

from __future__ import annotations

import io
import json
import urllib.request

import pytest

from daimon_host.api_key import API_KEY_HEADER, outbound_headers
from daimon_host.chat_support import _fetch_tool_knowledge
from daimon_host.creallucination import CreAllucinationClient

KEY = "test-secret-key"


class _CapturedRequest:
    """Intercepta urlopen y guarda el Request que se iba a mandar."""

    def __init__(self, payload: dict) -> None:
        self.payload = payload
        self.request: urllib.request.Request | None = None

    def __call__(self, request, timeout=None):  # noqa: ANN001 - firma de urlopen
        self.request = request
        body = json.dumps(self.payload).encode("utf-8")
        response = io.BytesIO(body)
        response.__enter__ = lambda: response  # type: ignore[method-assign]
        response.__exit__ = lambda *_: None  # type: ignore[method-assign]
        return response


def _header(request: urllib.request.Request, name: str) -> str | None:
    # urllib capitaliza los nombres de header al agregarlos.
    return request.get_header(name.capitalize()) or request.get_header(name)


# ── el helper que centraliza el secreto ───────────────────────────────────────


def test_outbound_headers_carries_the_key_when_configured(monkeypatch):
    monkeypatch.setenv("DAIMON_API_KEY", KEY)
    headers = outbound_headers({"Content-Type": "application/json"})
    assert headers[API_KEY_HEADER] == KEY
    assert headers["Content-Type"] == "application/json"


def test_outbound_headers_omits_the_key_when_auth_is_disabled(monkeypatch):
    monkeypatch.delenv("DAIMON_API_KEY", raising=False)
    assert API_KEY_HEADER not in outbound_headers({})


# ── los tres callers reales ─────────────────────────────────────────────────


def test_creallucination_select_sends_the_key(monkeypatch):
    monkeypatch.setenv("DAIMON_API_KEY", KEY)
    captured = _CapturedRequest({"action": "abstain"})
    monkeypatch.setattr(urllib.request, "urlopen", captured)

    CreAllucinationClient("http://host-rs:8080").select("cómo creo un venv con uv")

    assert captured.request is not None
    assert _header(captured.request, API_KEY_HEADER) == KEY


def test_creallucination_confirm_sends_the_key(monkeypatch):
    monkeypatch.setenv("DAIMON_API_KEY", KEY)
    captured = _CapturedRequest({})
    monkeypatch.setattr(urllib.request, "urlopen", captured)

    CreAllucinationClient("http://host-rs:8080").confirm(2, was_correct=True)

    assert captured.request is not None
    assert _header(captured.request, API_KEY_HEADER) == KEY


def test_knowledge_fetch_sends_the_key(monkeypatch):
    monkeypatch.setenv("DAIMON_API_KEY", KEY)
    captured = _CapturedRequest({"content": "uv venv crea el entorno", "spore": "uv"})
    monkeypatch.setattr(urllib.request, "urlopen", captured)

    content, spore = _fetch_tool_knowledge("cómo creo un venv con uv")

    assert (content, spore) == ("uv venv crea el entorno", "uv")
    assert captured.request is not None
    assert _header(captured.request, API_KEY_HEADER) == KEY


def test_outbound_calls_omit_the_key_when_auth_is_disabled(monkeypatch):
    """Fail-open: sin clave configurada, nada cambia respecto de hoy."""
    monkeypatch.delenv("DAIMON_API_KEY", raising=False)
    captured = _CapturedRequest({"action": "abstain"})
    monkeypatch.setattr(urllib.request, "urlopen", captured)

    CreAllucinationClient("http://host-rs:8080").select("hola")

    assert captured.request is not None
    assert _header(captured.request, API_KEY_HEADER) is None


@pytest.mark.parametrize(
    "client_call",
    [
        pytest.param(
            lambda: CreAllucinationClient("http://host-rs:8080").select("x"),
            id="spore-select",
        ),
    ],
)
def test_host_rs_clients_post_json(monkeypatch, client_call):
    """El Content-Type no se perdió al agregar la clave."""
    monkeypatch.setenv("DAIMON_API_KEY", KEY)
    captured = _CapturedRequest({"action": "abstain", "outcome": "inserted"})
    monkeypatch.setattr(urllib.request, "urlopen", captured)

    client_call()

    assert captured.request is not None
    assert _header(captured.request, "Content-Type") == "application/json"
    assert captured.request.get_method() == "POST"
