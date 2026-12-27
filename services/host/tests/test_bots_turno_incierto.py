"""Un turno que se cortó después de hacer algo no se reintenta a ciegas (idea de OpenBot, boot-recovery)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from daimon_host.bots.jobs import JobStore
from daimon_host.bots.schedule import parse_schedule
from daimon_host.bots.store import CREATOR_THREAD, BotStore
from daimon_host.bots.turn import BotTurns, NothingToRetry, TurnUncertain


class NoMemory:
    def recall_hits(self, query, limit=5, *, private=False):
        return []

    def remember_async(self, title, content, *, scope=None):
        pass


@pytest.fixture
def store(tmp_path):
    return BotStore(tmp_path / "bots.db")


@pytest.fixture
def jobs(store):
    return JobStore(store)


@pytest.fixture
def bot(store):
    return store.create_bot(name="Inbox", mission="Ordenar el correo.")


def _turns(store, jobs):
    return BotTurns(store, connections=None, memory=NoMemory(), jobs=jobs)


def test_un_turno_cortado_sin_hacer_nada_se_reintenta(store, jobs, bot):
    store.add_message(bot["id"], role="user", content="¿qué hay de nuevo?")
    _turns(store, jobs).check(bot["id"], text=None, retry=True)  # no lanza


def test_si_ya_toco_el_correo_no_se_reintenta_y_dice_por_que(store, jobs, bot):
    store.add_message(bot["id"], role="user", content="archivá lo de la AFIP")
    store.add_message(bot["id"], role="event", content="📦 Archivé 3 correos")
    with pytest.raises(TurnUncertain, match="tocado el correo"):
        _turns(store, jobs).check(bot["id"], text=None, retry=True)


def test_si_ya_habia_programado_algo_tampoco(store, jobs, bot):
    user = store.add_message(bot["id"], role="user", content="recordame regar")
    now = datetime.fromisoformat(user["created_at"]) + timedelta(seconds=1)
    jobs.create(
        bot["id"], kind="reminder", text="Regá", schedule=parse_schedule("en 1h", tz="Europe/Madrid", now=now), now=now
    )
    with pytest.raises(TurnUncertain, match="programado algo"):
        _turns(store, jobs).check(bot["id"], text=None, retry=True)


def test_una_programada_de_antes_no_cuenta(store, jobs, bot):
    antes = datetime.now(UTC) - timedelta(days=1)
    jobs.create(
        bot["id"],
        kind="reminder",
        text="Regá",
        schedule=parse_schedule("en 1h", tz="Europe/Madrid", now=antes),
        now=antes,
    )
    store.add_message(bot["id"], role="user", content="hola")
    _turns(store, jobs).check(bot["id"], text=None, retry=True)


def test_el_creador_con_una_ficha_pendiente_de_ese_turno_no_se_reintenta(store, jobs):
    store.add_message(CREATOR_THREAD, role="user", content="haceme un bot de plantas")
    store.create_draft(name="Ecobot", mission="Plantas.", personality="")
    with pytest.raises(TurnUncertain, match="propuesto una ficha"):
        _turns(store, jobs).check(CREATOR_THREAD, text=None, retry=True)


def test_sigue_siendo_un_no_hay_nada_que_reintentar_para_quien_ya_lo_atrapaba(store, jobs, bot):
    store.add_message(bot["id"], role="user", content="archivá")
    store.add_message(bot["id"], role="event", content="📦 Archivé 1 correo")
    with pytest.raises(NothingToRetry):
        _turns(store, jobs).check(bot["id"], text=None, retry=True)
