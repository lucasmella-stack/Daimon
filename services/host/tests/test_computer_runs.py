"""Corridas de computadora en el host: el «arreglá esto» de la pantallita lo hace una sesión de
Hablationx, y la ruta lo traduce a los eventos que la pantallita sabe contar."""

from __future__ import annotations

import asyncio
import json
import threading
import time
from typing import Any

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from daimon_host.hablationx.support import EventBus
from daimon_host.routes.computer_runs import build_computer_runs_router


class FakeSession:
    """Una sesión de Hablationx de mentira: el guion se emite apenas alguien escucha."""

    def __init__(self, script: list[dict[str, Any]]) -> None:
        self.events = EventBus()
        self.script = script
        self.stopped = False
        self.stop_reason: str | None = None
        self.answers: list[tuple[bool, str | None]] = []
        self.confirm_open = False

    def stop(self, reason: str = "stop") -> None:
        if self.stopped:
            return
        self.stopped = True
        self.stop_reason = reason
        asyncio.get_running_loop().create_task(self.events.emit({"kind": "session.closed", "reason": reason}))

    async def resolve_confirm(self, ok: bool, confirm_id: str | None = None) -> bool:
        if not self.confirm_open:
            return False
        self.confirm_open = False
        self.answers.append((ok, confirm_id))
        await self.events.emit({"kind": "confirm.resolved"})
        await self.events.emit({"kind": "said", "text": "Pagado." if ok else "No lo hice."})
        await self.events.emit({"kind": "state", "state": "listening"})
        return True

    async def play(self) -> None:
        for event in self.script:
            if event.get("kind") == "confirm":
                self.confirm_open = True
            await self.events.emit(event)


class FakeManager:
    def __init__(self, script: list[dict[str, Any]] | None = None, fail: Exception | None = None) -> None:
        self.script = script or []
        self.fail = fail
        self.bodies: list[Any] = []
        self.sessions: list[FakeSession] = []

    async def create(self, body: Any) -> FakeSession:
        if self.fail is not None:
            raise self.fail
        self.bodies.append(body)
        session = FakeSession(list(self.script))
        self.sessions.append(session)
        asyncio.get_running_loop().call_later(0.05, lambda: asyncio.ensure_future(session.play()))
        return session


@pytest.fixture
def app_with():
    """Un cliente que deja corriendo el bucle entre pedidos, como el host de verdad."""
    opened: list[TestClient] = []

    def make(manager: FakeManager, cloud: str | None = None) -> TestClient:
        app = FastAPI()
        app.include_router(build_computer_runs_router(connections=None, manager=manager, cloud_model=lambda: cloud))
        client = TestClient(app)
        client.__enter__()
        opened.append(client)
        return client

    yield make
    for client in opened:
        client.__exit__(None, None, None)


def events(client: TestClient, run_id: str, deadline_s: float = 5.0) -> list[dict]:
    """Los eventos hasta el final; una corrida que no termina falla acá en vez de colgar la suite."""
    got: list[dict] = []

    def read() -> None:
        with client.stream("GET", f"/v1/computer/runs/{run_id}/events") as response:
            assert response.headers["content-type"].startswith("text/event-stream")
            got.extend(json.loads(line[5:]) for line in response.iter_lines() if line.startswith("data:"))
            got.append({"kind": "<fin>"})

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    reader.join(deadline_s)
    if not (got and got[-1] == {"kind": "<fin>"}):
        client.post(f"/v1/computer/runs/{run_id}/stop")  # suelta el SSE para que el cliente pueda cerrar
        reader.join(deadline_s)
        pytest.fail(f"la corrida no terminó sola: {got}")
    return got[:-1]


def start(client: TestClient, **body) -> str:
    response = client.post("/v1/computer/runs", json={"goal": "guardá el archivo", "level": "plan_then_act", **body})
    assert response.status_code == 201, response.text
    return response.json()["run_id"]


WORK = [
    {"kind": "state", "state": "thinking"},
    {"kind": "said", "text": "Guardo el archivo."},
    {"kind": "action.start", "description": "Clic en «Guardar»"},
    {"kind": "tool.call", "text": '{"name":"click"}'},
    {"kind": "state", "state": "listening"},
]


def test_lo_que_hace_hablationx_llega_contado_y_la_corrida_termina(app_with):
    manager = FakeManager(WORK)
    client = app_with(manager)
    run_id = start(client)

    assert events(client, run_id) == [
        {"kind": "step", "text": "Guardo el archivo."},
        {"kind": "step", "text": "Clic en «Guardar»"},
        {"kind": "done", "text": "Guardo el archivo."},
    ]
    # Al terminar, la sesión se cierra: no queda Hablationx con las manos listas.
    assert manager.sessions[0].stopped


def test_lo_que_pidió_la_persona_le_llega_a_hablationx(app_with):
    manager = FakeManager(WORK)
    client = app_with(manager)
    events(client, start(client, goal="cerrá esa ventana", level="confirm_each"))

    assert manager.bodies[0].goal == "cerrá esa ventana"
    assert manager.bodies[0].level == "confirm_each"


def test_un_nivel_desconocido_es_el_de_por_defecto(app_with):
    manager = FakeManager(WORK)
    client = app_with(manager)
    events(client, start(client, level="cualquiera"))
    assert manager.bodies[0].level == "plan_then_act"


def test_un_sí_llega_a_la_sesión_y_sigue(app_with):
    manager = FakeManager(
        [{"kind": "state", "state": "acting"}, {"kind": "confirm", "id": "c1", "description": "Toco «Pagar»"}]
    )
    client = app_with(manager)
    run_id = start(client)
    deadline = time.monotonic() + 5
    while not (manager.sessions and manager.sessions[0].confirm_open) and time.monotonic() < deadline:
        time.sleep(0.02)

    assert client.post(f"/v1/computer/runs/{run_id}/confirm", json={"ok": True}).json() == {"ok": True}
    assert manager.sessions[0].answers == [(True, "c1")]
    assert events(client, run_id) == [
        {"kind": "confirm", "text": "Toco «Pagar»"},
        {"kind": "step", "text": "Pagado."},
        {"kind": "done", "text": "Pagado."},
    ]


def test_sin_nada_esperando_un_sí_no_se_acepta_uno(app_with):
    client = app_with(FakeManager(WORK))
    run_id = start(client)
    events(client, run_id)
    assert client.post(f"/v1/computer/runs/{run_id}/confirm", json={"ok": True}).status_code == 409


def test_la_cruz_corta_la_corrida_y_la_sesión(app_with):
    manager = FakeManager([{"kind": "state", "state": "thinking"}, {"kind": "said", "text": "Empiezo."}])
    client = app_with(manager)
    run_id = start(client)

    assert client.post(f"/v1/computer/runs/{run_id}/stop").json() == {"stopped": True}
    assert events(client, run_id)[-1] == {"kind": "done", "text": "Paré."}
    assert manager.sessions[0].stopped
    # Cortada, la próxima arranca.
    assert client.post("/v1/computer/runs", json={"goal": "otra"}).status_code == 201


def test_si_cortás_con_el_mouse_lo_dice(app_with):
    manager = FakeManager([{"kind": "state", "state": "acting"}, {"kind": "session.closed", "reason": "user"}])
    client = app_with(manager)
    assert events(client, start(client))[-1] == {"kind": "done", "text": "Cortaste vos: paré."}


def test_una_a_la_vez(app_with):
    client = app_with(FakeManager([{"kind": "state", "state": "thinking"}]))
    start(client)
    assert client.post("/v1/computer/runs", json={"goal": "otra"}).status_code == 409


def test_si_hablationx_no_abre_la_corrida_termina_con_el_motivo(app_with):
    manager = FakeManager(fail=HTTPException(status_code=503, detail="El portal de la pantalla no respondió."))
    client = app_with(manager)
    run_id = start(client)

    assert events(client, run_id) == [
        {"kind": "error", "text": "No pude empezar: El portal de la pantalla no respondió."}
    ]
    assert client.post("/v1/computer/runs", json={"goal": "otra"}).status_code == 201


def test_si_la_vista_va_a_la_nube_lo_avisa_primero(app_with):
    client = app_with(FakeManager(WORK), cloud="deepseek-flash")
    assert events(client, start(client))[0] == {"kind": "cloud", "text": "", "model": "deepseek-flash"}


def test_el_host_de_verdad_tiene_las_rutas():
    from daimon_host.server import create_app

    with TestClient(create_app()) as client:
        assert client.post("/v1/computer/runs", json={}).status_code == 422
        assert client.get("/v1/computer/runs/no-existe/events").status_code == 404
        assert client.get("/v1/hablationx/health").status_code == 200
