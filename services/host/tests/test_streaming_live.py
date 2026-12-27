"""Streaming real: los deltas salen a medida que el motor los genera, y el
cierre trae los `timings` del motor (tok/s) sin repetir el texto."""

from __future__ import annotations

import json

from fastapi.testclient import TestClient
from stubs import _CloudStub

from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.backends.cloud import OpenAICompatBackend
from daimon_host.server import create_app

_TIMINGS = {
    "prompt_n": 163,
    "predicted_n": 3,
    "prompt_per_second": 20.4,
    "predicted_per_second": 9.8,
    "prompt_ms": 7990.0,
    "predicted_ms": 306.0,
    "cache_n": 12,
}


def _chunks(*words: str):
    for w in words:
        yield {"model": "qwen3-vl-30b", "choices": [{"delta": {"content": w}, "finish_reason": None}]}
    yield {"model": "qwen3-vl-30b", "choices": [{"delta": {}, "finish_reason": "stop"}], "timings": _TIMINGS}


def test_backend_stream_yields_deltas_and_returns_timings():
    b = OpenAICompatBackend("http://x/v1", "qwen3-vl-30b", stream_fn=lambda u, h, p: _chunks("Hola", ", ", "mundo"))
    gen = b.generate_stream([ChatMessage(role="user", content="hola")])
    seen = []
    while True:
        try:
            seen.append(next(gen))
        except StopIteration as done:
            result = done.value
            break
    assert seen == ["Hola", ", ", "mundo"]
    assert result.content == "Hola, mundo"
    assert result.timings == _TIMINGS
    assert (result.prompt_tokens, result.completion_tokens) == (163, 3)


class _LiveLocal:
    """Backend local que sabe streamear (como LlamaServerBackend)."""

    name = "live"
    model_id = "qwen3-vl-30b"

    def __init__(self) -> None:
        self.stream_calls = 0
        self.plain_calls = 0

    def generate(self, messages, **kw):
        self.plain_calls += 1
        return BackendResult(content="Hola, mundo", model_id=self.model_id)

    def generate_stream(self, messages, model=None, **kw):
        self.stream_calls += 1
        yield from ("Hola", ", ", "mundo")
        return BackendResult(
            content="Hola, mundo", model_id=self.model_id, prompt_tokens=163, completion_tokens=3, timings=_TIMINGS
        )


def _frames(text: str) -> list[dict]:
    out = []
    for line in text.splitlines():
        if line.startswith("data: ") and line != "data: [DONE]":
            out.append(json.loads(line[6:]))
    return out


def test_local_only_streams_live_and_closes_with_timings():
    backend = _LiveLocal()
    app = create_app(local_backend=backend, cloud_backend=None)
    client = TestClient(app)
    client.put("/v1/policy", json={"mode": "local_only"})
    resp = client.post("/v1/chat/completions", json={"stream": True, "messages": [{"role": "user", "content": "hola"}]})
    assert resp.status_code == 200
    frames = _frames(resp.text)

    deltas = [f["choices"][0]["delta"].get("content") for f in frames if f["choices"][0]["delta"].get("content")]
    assert deltas == ["Hola", ", ", "mundo"], "los deltas del motor, tal cual, sin trocear"
    assert backend.stream_calls == 1 and backend.plain_calls == 0

    final = [f for f in frames if f["choices"][0]["finish_reason"] == "stop"]
    assert len(final) == 1
    t = final[0]["daimon"]["timings"]
    assert t["decode_tokens_per_second"] == 9.8 and t["prompt_tokens_per_second"] == 20.4
    assert t["prompt_tokens"] == 163 and t["completion_tokens"] == 3 and t["cached_tokens"] == 12
    assert final[0]["usage"]["total_tokens"] == 166
    assert "".join(deltas) == "Hola, mundo"


def test_local_keeps_the_streamed_text_when_local_is_good_enough():
    backend = _LiveLocal()
    app = create_app(local_backend=backend, cloud_backend=_CloudStub())
    client = TestClient(app)
    client.put("/v1/policy", json={"mode": "local_only"})
    resp = client.post("/v1/chat/completions", json={"stream": True, "messages": [{"role": "user", "content": "hola"}]})
    frames = _frames(resp.text)
    final = next(f for f in frames if f["choices"][0]["finish_reason"] == "stop")
    assert "replacement" not in final, "lo streameado ES la respuesta: no se repite"
    assert final["daimon"]["timings"]["decode_tokens_per_second"] == 9.8


def test_non_stream_request_never_uses_the_live_path():
    backend = _LiveLocal()
    app = create_app(local_backend=backend, cloud_backend=None)
    client = TestClient(app)
    client.put("/v1/policy", json={"mode": "local_only"})
    body = client.post("/v1/chat/completions", json={"messages": [{"role": "user", "content": "hola"}]}).json()
    assert backend.stream_calls == 0
    assert body["choices"][0]["message"]["content"] == "Hola, mundo"


class _LiveCloud:
    """Nube que sabe streamear, como OpenAICompatBackend (18/12)."""

    name = "live-cloud"
    model_id = "deepseek-flash"
    provider_id = "deepseek"

    def __init__(self, deltas=("Un pulpo ", "tiene tres ", "corazones."), fail_after: int | None = None) -> None:
        self.deltas = deltas
        self.fail_after = fail_after
        self.stream_calls = 0
        self.plain_calls = 0

    def generate(self, messages, **kw):
        self.plain_calls += 1
        return BackendResult(content="Un pulpo tiene tres corazones.", model_id=self.model_id)

    def generate_for_model(self, messages, model=None, **kw):
        return self.generate(messages, **kw)

    def generate_stream(self, messages, model=None, **kw):
        self.stream_calls += 1
        for index, delta in enumerate(self.deltas):
            if self.fail_after is not None and index == self.fail_after:
                raise RuntimeError("se cortó la conexión")
            yield delta
        return BackendResult(
            content="".join(self.deltas), model_id=self.model_id, prompt_tokens=40, completion_tokens=7
        )


def _cloud_turn(cloud, stream=True):
    app = create_app(local_backend=_LiveLocal(), cloud_backend=cloud)
    client = TestClient(app)
    client.put("/v1/policy", json={"mode": "cloud_always"})
    return client.post(
        "/v1/chat/completions",
        json={"stream": stream, "messages": [{"role": "user", "content": "contame un dato curioso"}]},
    )


def test_en_nube_las_palabras_salen_a_medida_que_llegan():
    # «va muy lento». La nube contestaba entera al final: 3 s sin ver nada.
    cloud = _LiveCloud()
    frames = _frames(_cloud_turn(cloud).text)
    deltas = [f["choices"][0]["delta"].get("content") for f in frames if f["choices"][0]["delta"].get("content")]
    assert deltas == ["Un pulpo ", "tiene tres ", "corazones."]
    assert cloud.stream_calls == 1 and cloud.plain_calls == 0
    final = next(f for f in frames if f["choices"][0]["finish_reason"] == "stop")
    assert "replacement" not in final, "lo que se vio ES la respuesta"
    assert final["daimon"]["source"] == "cloud"
    assert final["usage"]["total_tokens"] == 47


def test_en_nube_sin_stream_no_usa_el_camino_en_vivo():
    cloud = _LiveCloud()
    body = _cloud_turn(cloud, stream=False).json()
    assert cloud.stream_calls == 0
    assert body["choices"][0]["message"]["content"] == "Un pulpo tiene tres corazones."


def test_si_la_nube_se_corta_a_la_mitad_gana_la_respuesta_entera():
    cloud = _LiveCloud(fail_after=1)
    frames = _frames(_cloud_turn(cloud).text)
    final = next(f for f in frames if f["choices"][0]["finish_reason"] == "stop")
    # Se vio «Un pulpo » y se cortó: el camino de siempre la pide entera y reemplaza el borrador.
    assert cloud.plain_calls == 1
    assert final.get("replacement") == "Un pulpo tiene tres corazones."
