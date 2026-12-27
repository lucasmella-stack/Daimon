"""Rutas HTTP de Hablationx: crear sesión, SSE, frame, say, audio, confirm y stop."""

from __future__ import annotations

import base64
import json
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.hablationx.overlay import NullOverlay
from daimon_host.hablationx.protocol import Frame, Shot, StreamDone, TextDelta, ToolCallDone, frame_from_shots
from daimon_host.hablationx.routes import build_hablationx_router


def jpeg_b64(width: int = 100, height: int = 50) -> str:
    sof = b"\xff\xc0\x00\x11\x08" + height.to_bytes(2, "big") + width.to_bytes(2, "big") + b"\x03" + b"\x00" * 9
    return base64.b64encode(b"\xff\xd8" + sof + b"\xff\xd9").decode()


class FakeSource:
    def __init__(self, *_args, **_kwargs) -> None:
        self.closed = False

    async def capture(self, *, max_width=1280, quality=82, fps=12.0) -> Frame:
        shot = Shot(index=0, x=0, y=0, w=200, h=100, image_w=100, image_h=50, jpeg_b64=jpeg_b64(), ts=1.0)
        return frame_from_shots([shot], ts=time.time())

    async def close(self) -> None:
        self.closed = True


class FakeModel:
    async def stream(self, messages, tools, *, model_speed="default"):
        yield TextDelta("Hola")
        yield ToolCallDone(call_id="c1", name="done", arguments='{"summary": "Listo"}')
        yield StreamDone()


class FakeTranscriber:
    async def transcribe(self, pcm: bytes, sample_rate: int = 16000) -> str:
        return "hola por voz"


@pytest.fixture(autouse=True)
def _sin_accesibilidad_real(monkeypatch):
    """Cada turno lee la ventana activa (pintar con números): en las pruebas, nada de la máquina real."""
    from daimon_host.hablationx import routes as routes_module

    async def empty_snapshot(_point=None):
        return {"elements": [], "focused": None}

    monkeypatch.setattr(routes_module, "default_snapshot_provider", empty_snapshot)


def make_client() -> TestClient:
    app = FastAPI()
    app.include_router(
        build_hablationx_router(
            model_factory=lambda config: FakeModel(),
            source_factory=lambda config: FakeSource(),
            hands_factory=lambda source: source,
            overlay_factory=lambda: NullOverlay(),
            transcriber_factory=lambda: FakeTranscriber(),
        )
    )
    client = TestClient(app)
    client.__enter__()
    return client


def read_events(client: TestClient, session_id: str) -> list[dict]:
    with client.stream("GET", f"/v1/hablationx/sessions/{session_id}/events") as response:
        assert response.headers["content-type"].startswith("text/event-stream")
        return [json.loads(line[5:]) for line in response.iter_lines() if line.startswith("data:")]


def test_crear_sesion_hablar_y_cerrar():
    client = make_client()
    try:
        created = client.post("/v1/hablationx/sessions", json={"goal": "decí hola", "action_speed": "fast"})
        assert created.status_code == 201, created.text
        session_id = created.json()["session_id"]

        # El SSE termina con session.closed cuando se pide stop.
        events: list[dict] = []

        def stop_soon() -> None:
            for _ in range(100):
                status = client.get(f"/v1/hablationx/sessions/{session_id}").json()
                if status["metrics"]["actions"]["total"] >= 1:
                    break
                time.sleep(0.02)
            client.post(f"/v1/hablationx/sessions/{session_id}/stop")

        import threading

        thread = threading.Thread(target=stop_soon)
        thread.start()
        events = read_events(client, session_id)
        thread.join()
        kinds = [event["kind"] for event in events]
        assert "frame" in kinds, "el SSE recibe metadatos de captura en vivo"
        assert any(event.get("kind") == "done" for event in events)
        assert kinds[-1] == "session.closed"

        status = client.get(f"/v1/hablationx/sessions/{session_id}").json()
        assert status["stopped"] is True
        assert client.get("/v1/hablationx/health").json()["active_sessions"] == 0
        assert client.post("/v1/hablationx/sessions", json={"action_speed": "turbo"}).status_code == 422
        assert client.post("/v1/hablationx/sessions", json={"model_speed": "raro"}).status_code == 422
    finally:
        client.__exit__(None, None, None)


def test_frame_devuelve_jpeg_y_despues_de_stop_la_sesion_no_bloquea_otra():
    client = make_client()
    try:
        session_id = client.post("/v1/hablationx/sessions", json={}).json()["session_id"]
        for _ in range(100):
            response = client.get(f"/v1/hablationx/sessions/{session_id}/frame")
            if response.status_code == 200:
                break
            time.sleep(0.02)
        assert response.status_code == 200
        assert response.headers["content-type"] == "image/jpeg"
        assert response.content[:2] == b"\xff\xd8"
        assert response.headers["x-image-size"] == "100x50"
        client.post(f"/v1/hablationx/sessions/{session_id}/stop")
        for _ in range(100):
            if client.get("/v1/hablationx/health").json()["active_sessions"] == 0:
                break
            time.sleep(0.02)
        assert client.post("/v1/hablationx/sessions", json={}).status_code == 201
    finally:
        client.__exit__(None, None, None)


def test_say_audio_speed_confirm_y_metricas():
    client = make_client()
    try:
        session_id = client.post("/v1/hablationx/sessions", json={}).json()["session_id"]
        assert client.post(f"/v1/hablationx/sessions/{session_id}/say", json={"text": "hola"}).status_code == 202
        assert (
            client.post(
                f"/v1/hablationx/sessions/{session_id}/speed",
                json={"model_speed": "fastest", "action_speed": "deliberate"},
            ).json()["model_speed"]
            == "fastest"
        )
        audio = base64.b64encode(b"\x00\x40" * 1600).decode()
        response = client.post(
            f"/v1/hablationx/sessions/{session_id}/audio", json={"pcm_b64": audio, "sample_rate": 16000}
        )
        assert response.status_code == 202 and response.json()["ok"] is True
        assert (
            client.post(f"/v1/hablationx/sessions/{session_id}/audio", json={"pcm_b64": "no-es-base64"}).status_code
            == 400
        )
        assert client.post(f"/v1/hablationx/sessions/{session_id}/confirm", json={"ok": True}).status_code == 409
        interrupt = client.post(f"/v1/hablationx/sessions/{session_id}/interrupt")
        assert interrupt.status_code == 200 and interrupt.json()["interrupted"] is False
        metrics = client.get(f"/v1/hablationx/sessions/{session_id}/metrics").json()
        assert metrics["capture"]["frames"] >= 1
        assert client.get(f"/v1/hablationx/sessions/{session_id}/evidence").status_code == 200
        assert client.get("/v1/hablationx/sessions/no-existe").status_code == 404
        client.post(f"/v1/hablationx/sessions/{session_id}/stop")
    finally:
        client.__exit__(None, None, None)


def test_la_sesion_de_rutas_usa_la_accesibilidad_para_no_escribir_contrasenas(monkeypatch):

    from daimon_host.hablationx import routes as routes_module

    async def fake_snapshot(_point=None):
        return {"elements": [], "focused": {"type": "password text", "name": "Clave"}}

    monkeypatch.setattr(routes_module, "default_snapshot_provider", fake_snapshot)

    class TypeModel:
        async def stream(self, messages, tools, *, model_speed="default"):
            yield ToolCallDone(call_id="t", name="type", arguments='{"text": "secreto"}')
            yield StreamDone()

    class Hands:
        def __init__(self):
            self.calls = []

        async def type_text(self, text):
            self.calls.append(text)

    hands = Hands()
    app = FastAPI()
    app.include_router(
        build_hablationx_router(
            model_factory=lambda config: TypeModel(),
            source_factory=lambda config: FakeSource(),
            hands_factory=lambda source: hands,
            overlay_factory=lambda: NullOverlay(),
            transcriber_factory=lambda: FakeTranscriber(),
        )
    )
    with TestClient(app) as client:
        created = client.post("/v1/hablationx/sessions", json={"goal": "escribí la clave", "action_speed": "fast"})
        assert created.status_code == 201
        session_id = created.json()["session_id"]
        for _ in range(100):
            status = client.get(f"/v1/hablationx/sessions/{session_id}").json()
            if status["metrics"]["actions"]["total"] >= 1:
                break
            time.sleep(0.02)
        evidence = client.get(f"/v1/hablationx/sessions/{session_id}/evidence").json()["records"]
        assert evidence and evidence[0]["result"]["status"] == "refused"
        assert hands.calls == []
        client.post(f"/v1/hablationx/sessions/{session_id}/stop")


# 17/12, en la app del autor: un pedido que quedó esperando el permiso del portal terminó abriendo una sesión
# que nadie escuchaba; sus ayudantes murieron y desde ahí todo pedido daba 409. Hay una sola persona: el
# último que toca el átomo manda, y la sesión vieja se cierra.
def test_abrir_otra_sesion_cierra_la_anterior():
    client = make_client()
    try:
        first = client.post("/v1/hablationx/sessions", json={})
        assert first.status_code == 201
        second = client.post("/v1/hablationx/sessions", json={})
        assert second.status_code == 201
        old = client.get(f"/v1/hablationx/sessions/{first.json()['session_id']}")
        assert old.status_code == 404 or old.json()["stopped"] is True
        assert client.get("/v1/hablationx/health").json()["active_sessions"] == 1
        client.post(f"/v1/hablationx/sessions/{second.json()['session_id']}/stop")
    finally:
        client.__exit__(None, None, None)


def test_manager_serializa_creaciones_concurrentes():
    import asyncio

    from daimon_host.hablationx.manager import HablationxManager
    from daimon_host.hablationx.overlay import NullOverlay
    from daimon_host.hablationx.routes import SessionCreate

    async def slow_source(_config):
        await asyncio.sleep(0.05)
        return FakeSource()

    manager = HablationxManager(
        model_factory=lambda config: FakeModel(),
        source_factory=slow_source,
        overlay_factory=lambda: NullOverlay(),
        transcriber_factory=lambda: FakeTranscriber(),
    )

    async def scenario():
        results = await asyncio.gather(manager.create(SessionCreate()), manager.create(SessionCreate()))
        alive = [s for s in results if not s.closed]
        for session in results:
            await session.close()
        return results, alive

    results, alive = asyncio.run(scenario())
    # Las dos se crean de a una (con el candado) y queda viva sólo la última.
    assert len(results) == 2 and len(alive) == 1 and alive[0] is results[1]


def test_si_falla_la_construccion_de_la_sesion_cierra_la_fuente():
    import asyncio

    from daimon_host.hablationx.manager import HablationxManager
    from daimon_host.hablationx.routes import SessionCreate

    source = FakeSource()

    def broken_overlay():
        raise RuntimeError("overlay roto")

    manager = HablationxManager(
        model_factory=lambda config: FakeModel(),
        source_factory=lambda config: source,
        overlay_factory=broken_overlay,
        transcriber_factory=lambda: FakeTranscriber(),
    )

    async def scenario():
        import contextlib

        with contextlib.suppress(RuntimeError):
            await manager.create(SessionCreate())
        return source, manager

    source, manager = asyncio.run(scenario())
    assert source.closed and manager.sessions == {}


# /optimus 17/12: si el canal de eventos se cortaba, el shell apagaba el átomo pero la sesión seguía viva en el
# host, mirando y con las manos listas, sin micrófono para decir «cortá» ni nada en pantalla.
def test_si_el_shell_se_va_del_canal_la_sesion_se_cierra():
    import asyncio

    from daimon_host.hablationx.routes import SessionCreate

    router = build_hablationx_router(
        model_factory=lambda config: FakeModel(),
        source_factory=lambda config: FakeSource(),
        hands_factory=lambda source: source,
        overlay_factory=lambda: NullOverlay(),
        transcriber_factory=lambda: FakeTranscriber(),
    )
    endpoint = {(route.path, method): route.endpoint for route in router.routes for method in route.methods}

    async def scenario():
        created = await endpoint[("/v1/hablationx/sessions", "POST")](SessionCreate())
        session_id = created["session_id"]
        response = await endpoint[("/v1/hablationx/sessions/{session_id}/events", "GET")](session_id)
        stream = response.body_iterator
        await stream.__anext__()
        # Lo que hace uvicorn cuando el cliente cierra la conexión: cierra el generador del SSE.
        await stream.aclose()
        await asyncio.sleep(0.2)
        status = await endpoint[("/v1/hablationx/sessions/{session_id}", "GET")](session_id)
        return status["stopped"]

    assert asyncio.run(scenario()) is True
