"""Las rutas de la pieza 4: programadas, "nuevo", el tope en la ficha y el reloj con la app."""

from __future__ import annotations

import time
from datetime import UTC, datetime

from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.bots.jobs import JobStore
from daimon_host.bots.routes import build_bots_router
from daimon_host.bots.schedule import parse_schedule
from daimon_host.bots.store import BotStore


class NoMemory:
    def recall_hits(self, query, limit=5, *, private=False):
        return []

    def remember_async(self, title, content, *, scope=None):
        pass


def _app(tmp_path, *, start_clock=False):
    store = BotStore(tmp_path / "bots.db")
    jobs = JobStore(store)
    app = FastAPI()
    app.include_router(
        build_bots_router(store, connections=None, memory=NoMemory(), jobs=jobs, start_clock=start_clock)
    )
    return store, jobs, app


def test_programadas_se_listan_pausan_y_quitan(tmp_path):
    store, jobs, app = _app(tmp_path)
    client = TestClient(app)
    bot = store.create_bot(name="Ecobot", mission="Cuidar las plantas.")
    now = datetime.now(UTC)
    job = jobs.create(
        bot["id"], kind="task", text="Mirá el clima", schedule=parse_schedule("cada 2h", now=now, tz="UTC"), now=now
    )
    base = f"/v1/bots/{bot['id']}/jobs"

    assert [j["id"] for j in client.get(base).json()] == [job["id"]]
    assert client.patch(f"{base}/{job['id']}", json={"paused": True}).json()["status"] == "paused"
    assert client.patch(f"{base}/{job['id']}", json={"paused": False}).json()["status"] == "active"
    assert client.delete(f"{base}/{job['id']}").status_code == 204
    assert client.get(base).json() == []
    assert client.delete(f"{base}/{job['id']}").status_code == 404
    assert client.get("/v1/bots/bot_nada/jobs").status_code == 404


def test_lo_nuevo_se_marca_leído_al_abrir_la_charla(tmp_path):
    store, _jobs, app = _app(tmp_path)
    client = TestClient(app)
    bot = store.create_bot(name="Ecobot", mission="Cuidar las plantas.")
    store.add_message(bot["id"], role="assistant", content="⏰ Regá el ficus")

    assert client.get("/v1/bots").json()["bots"][0]["unread"] == 1
    assert client.post(f"/v1/bots/{bot['id']}/read").status_code == 200
    assert client.get("/v1/bots").json()["bots"][0]["unread"] == 0
    assert client.post("/v1/bots/bot_nada/read").status_code == 404


def test_el_tope_del_día_se_cambia_desde_la_ficha(tmp_path):
    store, _jobs, app = _app(tmp_path)
    client = TestClient(app)
    bot = store.create_bot(name="Ecobot", mission="Cuidar las plantas.")

    assert client.patch(f"/v1/bots/{bot['id']}", json={"daily_wakeups": 12}).json()["daily_wakeups"] == 12
    assert client.patch(f"/v1/bots/{bot['id']}", json={"daily_wakeups": 0}).status_code == 422


def test_los_avisos_se_apagan_desde_la_ficha(tmp_path):
    store, _jobs, app = _app(tmp_path)
    client = TestClient(app)
    bot = store.create_bot(name="Ecobot", mission="Cuidar las plantas.")

    assert client.patch(f"/v1/bots/{bot['id']}", json={"notify": False}).json()["notify"] is False
    assert client.get("/v1/bots").json()["bots"][0]["notify"] is False


def test_el_reloj_arranca_y_se_apaga_con_la_app(tmp_path):
    store, jobs, app = _app(tmp_path, start_clock=True)
    bot = store.create_bot(name="Ecobot", mission="Cuidar las plantas.")
    now = datetime.now(UTC)
    # Vencida hace un instante: la primera vuelta del reloj la tiene que correr.
    jobs.create(bot["id"], kind="reminder", text="Regá", schedule=parse_schedule("en 1m", now=now, tz="UTC"), now=now)
    with store._lock, store._connect() as conn:
        conn.execute("UPDATE bot_job SET next_run_at = ?", (now.isoformat(),))

    with TestClient(app) as client:
        for _ in range(50):
            if client.get("/v1/bots").json()["bots"][0]["unread"]:
                break
            time.sleep(0.05)

    assert [m["content"] for m in store.list_messages(bot["id"])] == ["⏰ Regá"]
