"""Flujo real: contra un servidor de voz vivo, toda voz listada en /v1/voices sintetiza.

Se activa solo con DAIMON_VOICE_LIVE_URL (p. ej. http://127.0.0.1:7869). No autodetecta
el puerto a proposito: tests del proxy "pasaban de casualidad" porque habia un python
vivo en el puerto (CONTRIBUTING §0). Si la variable no esta, se salta y lo dice.

Correr:
  DAIMON_VOICE_LIVE_URL=http://127.0.0.1:7869 uv run --python 3.11 --with pytest --with numpy \
    pytest -q tests/test_voice_server_live.py
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request

import pytest

LIVE_URL = os.environ.get("DAIMON_VOICE_LIVE_URL", "").rstrip("/")
TIMEOUT_S = float(os.environ.get("DAIMON_VOICE_LIVE_TIMEOUT", "120"))

pytestmark = pytest.mark.skipif(
    not LIVE_URL, reason="poner DAIMON_VOICE_LIVE_URL=http://host:7869 para probar el servidor vivo"
)


def _listed_voice_ids() -> list[str]:
    with urllib.request.urlopen(f"{LIVE_URL}/v1/voices", timeout=TIMEOUT_S) as response:
        voices = json.load(response)["voices"]
    ids = [str(voice["id"]) for voice in voices]
    assert ids, f"{LIVE_URL}/v1/voices no lista ninguna voz"
    return ids


def _stream(voice_id: str) -> tuple[int, str, bytes]:
    request = urllib.request.Request(
        f"{LIVE_URL}/v1/tts/stream",
        data=json.dumps({"text": "hola", "voice_id": voice_id}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
            return response.status, response.headers.get("X-Daimon-Sample-Rate", ""), response.read()
    except urllib.error.HTTPError as exc:
        return exc.code, "", exc.read()


def test_every_listed_voice_streams_audio() -> None:
    failures: dict[str, str] = {}
    for voice_id in _listed_voice_ids():
        status, sample_rate, body = _stream(voice_id)
        if status != 200:
            failures[voice_id] = f"HTTP {status}: {body[:200]!r}"
        elif not sample_rate.isdigit():
            failures[voice_id] = "sin X-Daimon-Sample-Rate (headers rotos)"
        elif len(body) < 2:
            failures[voice_id] = "200 pero sin PCM"

    assert not failures, f"voces listadas en /v1/voices que no sintetizan: {failures}"
