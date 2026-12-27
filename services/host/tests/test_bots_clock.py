"""El reloj de los bots, con hora falsa: corre a su hora, una vez, sin pisar charlas."""

from __future__ import annotations

import asyncio
import contextlib
import json
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest

from daimon_host.bots.clock import GRACE, MAX_MAIL_JOBS, BotClock
from daimon_host.bots.jobs import JobStore
from daimon_host.bots.schedule import parse_schedule
from daimon_host.bots.store import BotStore
from daimon_host.bots.turn import BotTurns

TZ = "Europe/Madrid"
NOW = datetime(2026, 10, 15, 8, 0, tzinfo=UTC)


class FakeMemory:
    def recall_hits(self, query, limit=5, *, private=False):
        return []

    def remember_async(self, title, content, *, scope=None):
        pass


class Provider:
    """Contesta en orden; cuenta los pedidos para saber si se despertó al modelo."""

    def __init__(self, *bodies: bytes | httpx.Response) -> None:
        self.queue = list(bodies)
        self.sent: list[dict] = []

    def transport(self) -> httpx.MockTransport:
        def handler(request: httpx.Request) -> httpx.Response:
            self.sent.append(json.loads(request.content))
            body = self.queue.pop(0)
            return body if isinstance(body, httpx.Response) else httpx.Response(200, json=body)

        return httpx.MockTransport(handler)


def _say(text: str) -> dict:
    return {"choices": [{"message": {"role": "assistant", "content": text}, "finish_reason": "stop"}], "model": "m"}


class Clock:
    def __init__(self, moment: datetime) -> None:
        self.moment = moment

    def __call__(self) -> datetime:
        return self.moment


@pytest.fixture
def store(tmp_path):
    return BotStore(tmp_path / "bots.db")


@pytest.fixture
def jobs(store):
    return JobStore(store)


@pytest.fixture
def bot(store):
    return store.create_bot(name="Ecobot", mission="Cuidar las plantas.")


def rig(store, jobs, provider: Provider, moment: datetime = NOW):
    turns = BotTurns(store, connections=None, memory=FakeMemory(), transport=provider.transport(), jobs=jobs)
    clock = Clock(moment)
    return BotClock(store, jobs, turns, now=clock), clock, turns


def program(jobs, bot, kind: str, schedule: str, text: str, now: datetime = NOW):
    return jobs.create(bot["id"], kind=kind, text=text, schedule=parse_schedule(schedule, now=now, tz=TZ), now=now)


def said(store, bot) -> list[tuple[str, str]]:
    return [(m["role"], m["content"]) for m in store.list_messages(bot["id"])]


def tick(clock: BotClock) -> list[str]:
    return asyncio.run(clock.tick())


def test_un_recordatorio_llega_a_su_hora_sin_despertar_al_modelo(store, jobs, bot):
    provider = Provider()
    program(jobs, bot, "reminder", "en 5m", "Regá el ficus")
    clock, now, _turns = rig(store, jobs, provider)

    assert tick(clock) == []  # todavía no
    now.moment = NOW + timedelta(minutes=5)
    assert len(tick(clock)) == 1

    assert said(store, bot) == [("assistant", "⏰ Regá el ficus")]
    assert provider.sent == []
    assert store.get_bot(bot["id"])["unread"] == 1
    assert jobs.list(bot["id"]) == []  # corría una vez
    assert jobs.wakeups(bot["id"], "2026-10-15") == 0  # no cuenta en el tope


def test_una_tarea_despierta_al_modelo_y_deja_marca_y_respuesta(store, jobs, bot):
    provider = Provider(_say("Hoy llueve: llevá paraguas."))
    program(jobs, bot, "task", "en 5m", "Fijate el clima")
    clock, now, _turns = rig(store, jobs, provider, NOW + timedelta(minutes=5))

    tick(clock)

    assert said(store, bot) == [("event", "⏰ Tarea: Fijate el clima"), ("assistant", "Hoy llueve: llevá paraguas.")]
    assert "Fijate el clima" in provider.sent[0]["messages"][-1]["content"]
    assert store.get_bot(bot["id"])["unread"] == 1
    assert jobs.wakeups(bot["id"], "2026-10-15") == 1


def test_una_tarea_sin_nada_que_contar_calla(store, jobs, bot):
    program(jobs, bot, "task", "cada 1h", "Fijate si llegó algo importante")
    clock, _now, _turns = rig(store, jobs, Provider(_say("NADA")), NOW + timedelta(hours=1))

    tick(clock)

    assert said(store, bot) == []
    assert store.get_bot(bot["id"])["unread"] == 0
    [job] = jobs.list(bot["id"])
    assert job["next_run_at"] == (NOW + timedelta(hours=2)).isoformat()


def test_no_pisa_una_charla_en_curso(store, jobs, bot):
    program(jobs, bot, "reminder", "en 5m", "Regá")
    clock, now, turns = rig(store, jobs, Provider(), NOW + timedelta(minutes=5))
    turns.reserve(bot["id"], text="hola", retry=False)  # la persona está charlando

    assert tick(clock) == []
    assert said(store, bot) == []
    turns.release(bot["id"])
    now.moment += timedelta(seconds=30)
    assert len(tick(clock)) == 1
    assert said(store, bot) == [("assistant", "⏰ Regá")]


def test_dos_relojes_no_corren_la_misma_dos_veces(store, jobs, bot):
    program(jobs, bot, "reminder", "en 5m", "Regá")
    first, _a, _ = rig(store, jobs, Provider(), NOW + timedelta(minutes=5))
    second, _b, _ = rig(store, JobStore(store), Provider(), NOW + timedelta(minutes=5))

    async def both():
        return await asyncio.gather(first.tick(), second.tick())

    ran = asyncio.run(both())

    assert sum(len(r) for r in ran) == 1
    assert said(store, bot) == [("assistant", "⏰ Regá")]


def test_el_tope_del_día_frena_las_tareas_y_avisa_una_vez(store, jobs, bot):
    store.update_bot(bot["id"], daily_wakeups=2)
    program(jobs, bot, "task", "cada 1h", "Mirá el clima")
    provider = Provider(_say("Sol."), _say("Nubes."))
    clock, now, _turns = rig(store, jobs, provider)

    for hours in (1, 2, 3, 4):
        now.moment = NOW + timedelta(hours=hours)
        tick(clock)

    assistant = [content for role, content in said(store, bot) if role == "assistant"]
    assert assistant[:2] == ["Sol.", "Nubes."]
    assert len(provider.sent) == 2
    # El aviso del tope, una sola vez aunque el reloj vuelva a pasar.
    assert sum("tope" in content for content in assistant) == 1


def test_una_tarea_que_falla_reintenta_y_a_las_cinco_se_pausa_y_avisa(store, jobs, bot):
    job_id = program(jobs, bot, "task", "cada 1d", "Mirá el clima")["id"]
    provider = Provider(*[httpx.Response(500, text="boom")] * 5)
    clock, now, _turns = rig(store, jobs, provider, NOW + timedelta(days=1))

    for _ in range(5):
        tick(clock)
        job = jobs.get(job_id)
        if job["status"] == "paused":
            break
        now.moment = datetime.fromisoformat(job["next_run_at"])

    assert jobs.get(job_id)["status"] == "paused"
    assert len(provider.sent) == 5
    assert any("Pausé" in content for role, content in said(store, bot) if role == "assistant")


def test_con_el_host_apagado_poco_rato_corre_una_vez(store, jobs, bot):
    program(jobs, bot, "reminder", "cada 1h", "Tomá agua")
    clock, _now, _turns = rig(store, jobs, Provider(), NOW + timedelta(hours=2, minutes=30))

    tick(clock)

    assert said(store, bot) == [("assistant", "⏰ Tomá agua")]  # una vez, no tres
    [job] = jobs.list(bot["id"])
    assert job["next_run_at"] == (NOW + timedelta(hours=3)).isoformat()


def test_con_el_host_apagado_mucho_rato_salta_y_avisa(store, jobs, bot):
    program(jobs, bot, "reminder", "en 5m", "Llamá a mamá")
    clock, _now, _turns = rig(store, jobs, Provider(), NOW + timedelta(minutes=5) + GRACE + timedelta(minutes=1))

    tick(clock)

    [(role, content)] = said(store, bot)
    assert role == "assistant" and "perdí" in content and "Llamá a mamá" in content


def test_un_bot_archivado_no_se_despierta(store, jobs, bot):
    program(jobs, bot, "reminder", "en 5m", "Regá")
    store.set_archived(bot["id"], True)
    clock, _now, _turns = rig(store, jobs, Provider(), NOW + timedelta(hours=1))

    assert tick(clock) == []
    assert said(store, bot) == []


# --- tareas de correo en segundo plano ---------------------------------------


class TurnosDeMentira:
    """Un BotTurns de mentira: cada tarea corre hasta que su evento se abre, o falla si así se pidió."""

    def __init__(self, esperar=None, fallar=None) -> None:
        self.esperar = esperar or {}
        self.fallar = fallar or {}
        self.corridas: list[str] = []

    def is_busy(self, thread_id: str) -> bool:
        return False

    async def run_scheduled(self, job):
        self.corridas.append(job["bot_id"])
        if job["bot_id"] in self.fallar:
            raise RuntimeError(self.fallar[job["bot_id"]])
        if job["bot_id"] in self.esperar:
            await self.esperar[job["bot_id"]].wait()
        return None


def _bot_de_correo(store, nombre: str):
    return store.create_bot(name=nombre, mission="Revisar el correo.", mail_account=f"{nombre.lower()}@x.com")


def test_una_tarea_de_correo_lenta_no_retrasa_el_recordatorio_de_otro_bot(store, jobs):
    lento = _bot_de_correo(store, "Lento")
    otro = store.create_bot(name="Otro", mission="Recordar.")
    program(jobs, lento, "task", "en 5m", "Revisá el correo")
    program(jobs, otro, "reminder", "en 5m", "Regá")

    async def escenario():
        gate = asyncio.Event()
        turns = TurnosDeMentira(esperar={lento["id"]: gate})
        clock = BotClock(store, jobs, turns, now=lambda: NOW + timedelta(minutes=5))

        await asyncio.wait_for(clock.tick(), 2)  # la vuelta no espera a la tarea de correo

        assert said(store, otro) == [("assistant", "⏰ Regá")]
        assert clock.tareas_de_correo_activas == 1
        gate.set()
        await clock.esperar_tareas_de_correo()

    asyncio.run(escenario())
    [tarea] = [j for j in jobs.list(lento["id"], now=NOW) if j["kind"] == "task"] or [None]
    assert tarea is None or tarea["status"] == "done"


def test_el_error_de_una_tarea_de_correo_en_segundo_plano_queda_registrado(store, jobs):
    bot = _bot_de_correo(store, "Falla")
    job = program(jobs, bot, "task", "en 5m", "Revisá el correo")

    async def escenario():
        turns = TurnosDeMentira(fallar={bot["id"]: "el proveedor no contestó"})
        clock = BotClock(store, jobs, turns, now=lambda: NOW + timedelta(minutes=5))
        await clock.tick()
        await clock.esperar_tareas_de_correo()

    asyncio.run(escenario())
    registrada = jobs.get(job["id"])
    assert registrada["failures"] == 1
    assert "el proveedor no contestó" in registrada["last_error"]


def test_hay_como_mucho_dos_tareas_de_correo_y_una_por_bot(store, jobs):
    bots = [_bot_de_correo(store, f"B{i}") for i in range(3)]
    for bot in bots:
        program(jobs, bot, "task", "en 5m", "Revisá")
    extra = program(jobs, bots[0], "task", "en 5m", "Otra vez")

    async def escenario():
        gate = asyncio.Event()
        turns = TurnosDeMentira(esperar={b["id"]: gate for b in bots})
        clock = BotClock(store, jobs, turns, now=lambda: NOW + timedelta(minutes=5))

        await asyncio.wait_for(clock.tick(), 2)
        await asyncio.sleep(0.01)  # las tareas arrancan cuando la vuelta cede el control
        assert clock.tareas_de_correo_activas == MAX_MAIL_JOBS
        assert len(turns.corridas) == MAX_MAIL_JOBS
        gate.set()
        await clock.esperar_tareas_de_correo()

        await asyncio.wait_for(clock.tick(), 2)  # lo que quedó postergado corre en la vuelta siguiente
        await clock.esperar_tareas_de_correo()
        return turns

    turns = asyncio.run(escenario())
    assert len(turns.corridas) == 4
    assert jobs.get(extra["id"])["status"] == "done"


def test_al_apagarse_el_reloj_se_cancelan_las_tareas_de_correo_y_se_sueltan(store, jobs):
    bot = _bot_de_correo(store, "Apagado")
    job = program(jobs, bot, "task", "en 5m", "Revisá")

    async def escenario():
        gate = asyncio.Event()
        turns = TurnosDeMentira(esperar={bot["id"]: gate})
        clock = BotClock(store, jobs, turns, now=lambda: NOW + timedelta(minutes=5))
        reloj = asyncio.create_task(clock.run_forever())
        await asyncio.sleep(0.05)
        assert clock.tareas_de_correo_activas == 1
        reloj.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await reloj
        assert clock.tareas_de_correo_activas == 0

    asyncio.run(escenario())
    assert jobs.get(job["id"])["status"] == "active"
    assert jobs.claim_due(NOW + timedelta(minutes=5)) is not None  # la toma quedó suelta


# --- cupo del proveedor (idea de OpenBot: la tarea espera el cupo, no falla) ---


def test_frenada_por_cupo_espera_lo_que_pide_el_proveedor_sin_contar_fallo(store, jobs, bot):
    job_id = program(jobs, bot, "task", "cada 1d", "Mirá el clima")["id"]
    limited = httpx.Response(429, headers={"Retry-After": "120"}, text="rate limit")
    provider = Provider(limited, limited, _say("Hoy llueve."))
    clock, now, _turns = rig(store, jobs, provider, NOW + timedelta(days=1))
    day = (NOW + timedelta(days=1)).astimezone(ZoneInfo(TZ)).date().isoformat()

    tick(clock)
    job = jobs.get(job_id)
    assert job["status"] == "active" and job["failures"] == 0
    assert job["next_run_at"] == (now.moment + timedelta(minutes=2)).isoformat()
    assert job["last_error"].startswith("[cupo]")
    # No gastó el tope del día.
    assert jobs.wakeups(bot["id"], day) == 0
    avisos = [c for r, c in said(store, bot) if "límite de uso" in c]
    assert len(avisos) == 1 and "Mirá el clima" in avisos[0]

    # Vuelve a chocar: espera de nuevo, sin avisar otra vez.
    now.moment = datetime.fromisoformat(job["next_run_at"])
    tick(clock)
    assert len([c for r, c in said(store, bot) if "límite de uso" in c]) == 1

    # Con cupo, corre y queda como siempre.
    now.moment = datetime.fromisoformat(jobs.get(job_id)["next_run_at"])
    tick(clock)
    job = jobs.get(job_id)
    assert job["last_error"] == "" and job["failures"] == 0
    assert ("assistant", "Hoy llueve.") in said(store, bot)


def test_sin_retry_after_espera_diez_minutos(store, jobs, bot):
    job_id = program(jobs, bot, "task", "cada 1d", "Mirá el clima")["id"]
    provider = Provider(httpx.Response(429, text="slow down"))
    clock, now, _turns = rig(store, jobs, provider, NOW + timedelta(days=1))

    tick(clock)
    assert jobs.get(job_id)["next_run_at"] == (now.moment + timedelta(minutes=10)).isoformat()


def test_un_saldo_agotado_no_es_cupo_y_cuenta_como_fallo(store, jobs, bot):
    job_id = program(jobs, bot, "task", "cada 1d", "Mirá el clima")["id"]
    provider = Provider(httpx.Response(402, text="insufficient balance"))
    clock, _now, _turns = rig(store, jobs, provider, NOW + timedelta(days=1))

    tick(clock)
    assert jobs.get(job_id)["failures"] == 1


# --- cortada con algo ya hecho: no se repite (22/12) ---


def _cortada(jobs, job_id: str, *, actuo: bool) -> None:
    """El host se cayó en el medio de la corrida: la toma quedó de un proceso que ya no existe."""
    assert jobs.claim_due(NOW + timedelta(minutes=5))["id"] == job_id
    if actuo:
        jobs.mark_acted(job_id)
    jobs.release(job_id)


def test_cortada_despues_de_actuar_no_se_repite_y_avisa(store, jobs, bot):
    job = program(jobs, bot, "task", "en 5m", "Archivá los avisos")
    _cortada(jobs, job["id"], actuo=True)
    clock, _now, _turns = rig(store, jobs, provider := Provider(_say("Hecho.")), NOW + timedelta(minutes=6))

    tick(clock)

    assert provider.sent == []
    assert jobs.get(job["id"])["status"] == "done"
    assert "No la repito" in said(store, bot)[-1][1]
    tick(clock)
    assert len(said(store, bot)) == 1


def test_cortada_antes_de_actuar_se_corre_de_nuevo(store, jobs, bot):
    job = program(jobs, bot, "task", "en 5m", "Mirá el clima")
    _cortada(jobs, job["id"], actuo=False)
    clock, _now, _turns = rig(store, jobs, provider := Provider(_say("Llueve.")), NOW + timedelta(minutes=6))

    tick(clock)

    assert len(provider.sent) == 1
    assert jobs.get(job["id"])["status"] == "done"


def test_una_diaria_cortada_despues_de_actuar_vuelve_a_su_horario_de_siempre(store, jobs, bot):
    job = program(jobs, bot, "task", "cada 1d", "Archivá los avisos")
    manana = NOW + timedelta(days=1)
    assert jobs.claim_due(manana)
    jobs.mark_acted(job["id"])
    jobs.release(job["id"])
    provider = Provider(_say("Hecho."))
    clock, now, _turns = rig(store, jobs, provider, manana)

    tick(clock)
    assert provider.sent == []
    assert datetime.fromisoformat(jobs.get(job["id"])["next_run_at"]) == NOW + timedelta(days=2)

    now.moment = NOW + timedelta(days=2)
    tick(clock)
    assert len(provider.sent) == 1


def test_si_falla_despues_de_actuar_no_se_reintenta_en_minutos(store, jobs, bot):
    job = program(jobs, bot, "task", "cada 1d", "Archivá los avisos")
    manana = NOW + timedelta(days=1)

    class ActuaYFalla(TurnosDeMentira):
        async def run_scheduled(self, job):
            jobs.mark_acted(job["id"])
            raise RuntimeError("boom")

    tick(BotClock(store, jobs, ActuaYFalla(), now=lambda: manana))

    after = jobs.get(job["id"])
    assert datetime.fromisoformat(after["next_run_at"]) == NOW + timedelta(days=2)
    assert after["failures"] == 1 and not after["acted"]
    assert "No la repito" in said(store, bot)[-1][1]


def test_el_turno_anota_que_va_a_tocar_el_correo_antes_de_hacerlo(store, jobs):
    """De punta a punta: leer no lo anota; crear una etiqueta sí, y antes de que la cuenta cambie."""
    bot = _bot_de_correo(store, "Anota")
    job = program(jobs, bot, "task", "en 5m", "Ordená el correo")
    anotado: list[tuple[str, bool]] = []

    class Buzon:
        def search(self, *_args, **_kw):
            anotado.append(("buscar", jobs.get(job["id"])["acted"]))
            return {"results": [], "next_page": None}

        def create_label(self, name):
            anotado.append(("etiqueta", jobs.get(job["id"])["acted"]))
            return {"id": "L1", "name": name, "type": "user"}

    def pide(name: str, args: dict) -> dict:
        call = {"id": name, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
        message = {"role": "assistant", "content": "", "tool_calls": [call]}
        return {"choices": [{"message": message, "finish_reason": "tool_calls"}], "model": "m"}

    provider = Provider(
        pide("buscar_correo", {"consulta": "is:unread"}), pide("crear_etiqueta", {"nombre": "Avisos"}), _say("Listo.")
    )
    turns = BotTurns(
        store,
        connections=None,
        memory=FakeMemory(),
        transport=provider.transport(),
        jobs=jobs,
        mailbox_for=lambda *_: Buzon(),
    )
    asyncio.run(turns.run_scheduled(jobs.get(job["id"])))

    assert anotado == [("buscar", False), ("etiqueta", True)]
