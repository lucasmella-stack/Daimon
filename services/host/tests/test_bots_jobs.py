"""Las programadas de cada bot en el almacén: crear, reclamar, cerrar, fallar, contar."""

from __future__ import annotations

import socket
import sqlite3
import subprocess
import sys
from datetime import UTC, datetime, timedelta

import pytest

from daimon_host.bots.jobs import MAX_FAILURES, JobStore
from daimon_host.bots.schedule import parse_schedule
from daimon_host.bots.store import BotNotFound, BotStore, InvalidBot

TZ = "Europe/Madrid"
NOW = datetime(2026, 10, 15, 8, 0, tzinfo=UTC)


@pytest.fixture
def store(tmp_path):
    return BotStore(tmp_path / "bots.db")


@pytest.fixture
def jobs(store):
    return JobStore(store)


@pytest.fixture
def bot(store):
    return store.create_bot(name="Ecobot", mission="Cuidar las plantas.")


def _schedule(text: str, now: datetime = NOW):
    return parse_schedule(text, now=now, tz=TZ)


def test_una_programada_nace_con_su_próxima_corrida(jobs, bot):
    job = jobs.create(bot["id"], kind="reminder", text="Regá el ficus", schedule=_schedule("en 20m"), now=NOW)

    assert job["status"] == "active"
    assert job["next_run_at"] == (NOW + timedelta(minutes=20)).isoformat()
    assert [j["id"] for j in jobs.list(bot["id"])] == [job["id"]]


def test_no_se_programa_para_un_bot_que_no_existe_ni_con_texto_vacío(jobs, bot):
    with pytest.raises(BotNotFound):
        jobs.create("bot_nada", kind="reminder", text="x", schedule=_schedule("en 5m"), now=NOW)
    with pytest.raises(InvalidBot):
        jobs.create(bot["id"], kind="reminder", text="  ", schedule=_schedule("en 5m"), now=NOW)
    with pytest.raises(InvalidBot):
        jobs.create(bot["id"], kind="otra", text="x", schedule=_schedule("en 5m"), now=NOW)


def test_se_reclama_lo_vencido_una_sola_vez(jobs, bot):
    job = jobs.create(bot["id"], kind="reminder", text="Regá", schedule=_schedule("en 5m"), now=NOW)
    later = NOW + timedelta(minutes=6)

    assert jobs.claim_due(NOW) is None  # todavía no
    claimed = jobs.claim_due(later)
    assert claimed is not None and claimed["id"] == job["id"]
    assert jobs.claim_due(later) is None  # ya tomada


def test_cerrar_una_que_corre_una_vez_la_termina(jobs, bot):
    jobs.create(bot["id"], kind="reminder", text="Regá", schedule=_schedule("en 5m"), now=NOW)
    later = NOW + timedelta(minutes=6)
    job = jobs.claim_due(later)

    finished = jobs.finish(job["id"], now=later, ok=True)

    assert finished["status"] == "done"
    assert finished["next_run_at"] is None
    assert jobs.list(bot["id"]) == []
    assert jobs.claim_due(later + timedelta(days=1)) is None


def test_cerrar_una_que_se_repite_la_deja_para_la_próxima(jobs, bot):
    jobs.create(bot["id"], kind="task", text="Mirá el clima", schedule=_schedule("cada 2h"), now=NOW)
    job = jobs.claim_due(NOW + timedelta(hours=2))

    finished = jobs.finish(job["id"], now=NOW + timedelta(hours=2, seconds=30), ok=True)

    assert finished["status"] == "active"
    assert finished["next_run_at"] == (NOW + timedelta(hours=4)).isoformat()
    assert finished["failures"] == 0


def test_una_que_falla_espera_cada_vez_más_y_se_pausa_a_los_cinco(jobs, bot):
    jobs.create(bot["id"], kind="task", text="Mirá el clima", schedule=_schedule("cada 1d"), now=NOW)
    now = NOW + timedelta(days=1)
    waits = []
    for _ in range(MAX_FAILURES):
        job = jobs.claim_due(now)
        assert job is not None
        failed = jobs.finish(job["id"], now=now, ok=False, error="se cayó la nube")
        if failed["status"] == "paused":
            break
        retry_at = datetime.fromisoformat(failed["next_run_at"])
        waits.append(retry_at - now)
        now = retry_at

    assert waits == [timedelta(minutes=2), timedelta(minutes=4), timedelta(minutes=8), timedelta(minutes=16)]
    assert failed["status"] == "paused"
    assert failed["last_error"] == "se cayó la nube"
    assert jobs.claim_due(now + timedelta(days=3)) is None


def test_pausar_y_reanudar(jobs, bot):
    job = jobs.create(bot["id"], kind="task", text="Mirá", schedule=_schedule("cada 1d"), now=NOW)

    assert jobs.set_paused(bot["id"], job["id"], True, now=NOW)["status"] == "paused"
    assert jobs.claim_due(NOW + timedelta(days=2)) is None
    resumed = jobs.set_paused(bot["id"], job["id"], False, now=NOW + timedelta(days=2, hours=1))
    assert resumed["status"] == "active"
    assert resumed["next_run_at"] == (NOW + timedelta(days=3)).isoformat()


def test_quitar_sólo_las_del_propio_bot(jobs, store, bot):
    other = store.create_bot(name="Otro", mission="Otra cosa.")
    job = jobs.create(bot["id"], kind="reminder", text="Regá", schedule=_schedule("en 5m"), now=NOW)

    with pytest.raises(BotNotFound):
        jobs.remove(other["id"], job["id"])
    jobs.remove(bot["id"], job["id"])
    assert jobs.list(bot["id"]) == []


def test_un_bot_archivado_no_se_despierta(jobs, store, bot):
    jobs.create(bot["id"], kind="reminder", text="Regá", schedule=_schedule("en 5m"), now=NOW)
    store.set_archived(bot["id"], True)

    assert jobs.claim_due(NOW + timedelta(hours=1)) is None
    store.set_archived(bot["id"], False)
    assert jobs.claim_due(NOW + timedelta(hours=1)) is not None


def test_lo_tomado_por_un_proceso_muerto_se_suelta_al_arrancar(jobs, store, bot):
    jobs.create(bot["id"], kind="reminder", text="Regá", schedule=_schedule("en 5m"), now=NOW)
    job = jobs.claim_due(NOW + timedelta(minutes=6))
    child = subprocess.Popen([sys.executable, "-c", "pass"])
    child.wait()
    with sqlite3.connect(store.path) as conn:
        conn.execute("UPDATE bot_job SET claimed_by=? WHERE id=?", (f"{socket.gethostname()}:{child.pid}", job["id"]))

    assert JobStore(store).release_dead_claims() == [job["id"]]
    assert jobs.claim_due(NOW + timedelta(minutes=7)) is not None


def test_lo_tomado_por_un_proceso_vivo_no_se_toca(jobs, store, bot):
    jobs.create(bot["id"], kind="reminder", text="Regá", schedule=_schedule("en 5m"), now=NOW)
    jobs.claim_due(NOW + timedelta(minutes=6))

    assert JobStore(store).release_dead_claims() == []


def test_el_contador_del_día_es_por_bot_y_por_día(jobs, store, bot):
    other = store.create_bot(name="Otro", mission="Otra cosa.")

    assert jobs.count_wakeup(bot["id"], "2026-10-15") == 1
    assert jobs.count_wakeup(bot["id"], "2026-10-15") == 2
    assert jobs.count_wakeup(other["id"], "2026-10-15") == 1
    assert jobs.count_wakeup(bot["id"], "2026-10-16") == 1
    assert jobs.wakeups(bot["id"], "2026-10-15") == 2


def test_el_tope_del_día_viene_en_48_y_se_cambia_en_la_ficha(store, bot):
    assert bot["daily_wakeups"] == 48
    assert store.update_bot(bot["id"], daily_wakeups=10)["daily_wakeups"] == 10
    with pytest.raises(InvalidBot):
        store.update_bot(bot["id"], daily_wakeups=0)
    with pytest.raises(InvalidBot):
        store.update_bot(bot["id"], daily_wakeups=100_000)


def test_al_estrenar_la_marca_de_nuevo_lo_viejo_cuenta_como_leído(tmp_path):
    """Una base anterior a la pieza 4: su charla vieja no aparece como nueva."""
    path = tmp_path / "bots.db"
    old = BotStore(path)
    bot = old.create_bot(name="Ecobot", mission="Cuidar las plantas.")
    old.add_message(bot["id"], role="assistant", content="Hola, soy Ecobot.")
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE bot_read")

    reopened = BotStore(path)

    assert reopened.get_bot(bot["id"])["unread"] == 0
    reopened.add_message(bot["id"], role="assistant", content="⏰ Regá")
    assert reopened.get_bot(bot["id"])["unread"] == 1


def test_quitar_o_pausar_mientras_corre_no_la_resucita(jobs, bot):
    """De la revisión: `finish` escribía `active` sin mirar que la habían quitado o pausado."""
    removed = jobs.create(bot["id"], kind="task", text="Mirá", schedule=_schedule("cada 1h"), now=NOW)
    paused = jobs.create(bot["id"], kind="task", text="Otra", schedule=_schedule("cada 1h"), now=NOW)
    later = NOW + timedelta(hours=1)
    first, second = jobs.claim_due(later), jobs.claim_due(later)
    assert {first["id"], second["id"]} == {removed["id"], paused["id"]}

    jobs.remove(bot["id"], removed["id"])
    jobs.set_paused(bot["id"], paused["id"], True, now=later)
    jobs.finish(removed["id"], now=later, ok=True)
    jobs.finish(paused["id"], now=later, ok=False, error="x")

    assert [j["id"] for j in jobs.list(bot["id"])] == [paused["id"]]
    assert jobs.get(paused["id"])["status"] == "paused"
    assert jobs.claim_due(later + timedelta(days=1)) is None


def test_una_que_otro_host_ya_cerró_no_se_vuelve_a_tomar(jobs, store, bot):
    """De la revisión: entre buscar y tomar, otro host pudo correrla y dejarla para más tarde."""
    job = jobs.create(bot["id"], kind="reminder", text="Regá", schedule=_schedule("cada 1h"), now=NOW)
    later = NOW + timedelta(hours=1)
    other = JobStore(store)
    other.claim_due(later)
    other.finish(job["id"], now=later, ok=True)  # la próxima queda a NOW + 2h, libre

    assert jobs.claim_due(later) is None


def test_una_toma_colgada_hace_rato_se_retoma(jobs, store, bot):
    """Un pid reusado o un host de otra máquina que murió: la toma no puede durar para siempre.

    Se mide con la hora real de la toma: 10 minutos no alcanzan (el tope es 15); 16 sí.
    """
    job = jobs.create(bot["id"], kind="reminder", text="Regá", schedule=_schedule("en 5m"), now=NOW)
    due = NOW + timedelta(minutes=6)
    jobs.claim_due(due)
    with sqlite3.connect(store.path) as conn:
        conn.execute("UPDATE bot_job SET claimed_by = 'otra-maquina:1' WHERE id = ?", (job["id"],))

    def hace(minutos):
        return (datetime.now(UTC) - timedelta(minutes=minutos)).isoformat()

    with sqlite3.connect(store.path) as conn:
        conn.execute("UPDATE bot_job SET claimed_at = ? WHERE id = ?", (hace(10), job["id"]))
    assert jobs.claim_due(due) is None
    with sqlite3.connect(store.path) as conn:
        conn.execute("UPDATE bot_job SET claimed_at = ? WHERE id = ?", (hace(16), job["id"]))
    assert jobs.claim_due(due)["id"] == job["id"]


def test_la_toma_se_marca_con_la_hora_real_y_no_con_la_del_reloj(jobs, store, bot):
    job = jobs.create(bot["id"], kind="reminder", text="Regá", schedule=_schedule("en 5m"), now=NOW)
    antes = datetime.now(UTC)

    jobs.claim_due(NOW + timedelta(minutes=6))  # un reloj de mentira, en el pasado

    with sqlite3.connect(store.path) as conn:
        (marca,) = conn.execute("SELECT claimed_at FROM bot_job WHERE id = ?", (job["id"],)).fetchone()
    assert datetime.fromisoformat(marca) >= antes - timedelta(seconds=1)


def test_el_tope_de_toma_es_de_quince_minutos_y_supera_el_plazo_de_una_tarea_de_correo():
    from daimon_host.bots.jobs import STALE_CLAIM
    from daimon_host.bots.turn import SCHEDULED_TIMEOUT_CORREO_S

    assert timedelta(minutes=15) == STALE_CLAIM
    assert timedelta(seconds=SCHEDULED_TIMEOUT_CORREO_S) < STALE_CLAIM


def test_los_recordatorios_van_antes_que_las_tareas(jobs, bot):
    task = jobs.create(bot["id"], kind="task", text="Pensá algo", schedule=_schedule("en 5m"), now=NOW)
    reminder = jobs.create(bot["id"], kind="reminder", text="Regá", schedule=_schedule("en 6m"), now=NOW)
    later = NOW + timedelta(minutes=7)

    assert jobs.claim_due(later)["id"] == reminder["id"]
    assert jobs.claim_due(later)["id"] == task["id"]
