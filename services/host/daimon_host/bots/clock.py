"""El reloj de los bots: despierta a cada uno a su hora (pieza 4).

Una vuelta cada `TICK_SECONDS` dentro del host. En cada vuelta reclama lo
vencido de a una programada (`JobStore.claim_due`) y la corre:

- **Recordatorio:** deja el texto en la charla del bot. No despierta al modelo
  ni cuenta en el tope del día.
- **Tarea:** un turno del bot (`BotTurns.run_scheduled`); si no tiene nada que
  contar, calla. Cuenta en el tope del día del bot.

Nunca pisa una charla en curso: si el bot está contestando, la suelta y la
vuelve a intentar en la vuelta siguiente.

Una tarea de un bot con cuenta de correo puede tardar hasta 10 minutos: corre
en segundo plano (`MAX_MAIL_JOBS` como mucho, una por bot) para que los
recordatorios y las tareas de los demás no esperen. Mientras corre, las charlas
con ese bot reciben `ThreadBusy`, como con cualquier turno. Si el host estuvo apagado, una
programada vencida hace menos de `GRACE` corre una vez; más vieja, salta a su
próximo horario y el bot avisa que se la perdió. Si se cortó o falló cuando ya había
tocado algo afuera (`JobStore.mark_acted`), no se repite: el bot avisa y sigue en su
próximo horario.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from ..agents.openai_agent import ProviderLimited
from .jobs import JobStore
from .schedule import describe_next
from .store import BotStore
from .turn import BotTurns, ThreadBusy

logger = logging.getLogger(__name__)

TICK_SECONDS = 30
#: Cuánto puede llegar tarde una programada (host apagado) y correr igual.
GRACE = timedelta(hours=2)
# Frenada por cupo: lo que pidió el proveedor, o 10 min si no lo dijo; nunca menos de 1 min ni más de 6 h.
LIMIT_WAIT = timedelta(minutes=10)
LIMIT_WAIT_MIN = timedelta(minutes=1)
LIMIT_WAIT_MAX = timedelta(hours=6)
LIMIT_MARK = "[cupo]"
#: Cuántas programadas corre como mucho una vuelta, para no quedarse atrapado.
MAX_PER_TICK = 20
#: Tareas de correo corriendo a la vez en todo el host, y como mucho una por bot.
MAX_MAIL_JOBS = 2
#: Lo que devuelve `_handle` cuando la programada tiene que esperar a la vuelta siguiente.
_OCUPADA = "ocupada"


class BotClock:
    """Corre las programadas vencidas. `tick` es una vuelta (testeable con hora falsa)."""

    def __init__(
        self,
        store: BotStore,
        jobs: JobStore,
        turns: BotTurns,
        *,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._store = store
        self._jobs = jobs
        self._turns = turns
        self._now = now
        #: Las tareas de correo que corren en segundo plano, y los bots que tienen una (de a una).
        self._tareas: set[asyncio.Task[None]] = set()
        self._bots_en_tarea: set[str] = set()

    @property
    def tareas_de_correo_activas(self) -> int:
        return len(self._tareas)

    async def esperar_tareas_de_correo(self) -> None:
        """Espera a las tareas de correo que están corriendo (para el apagado y para las pruebas)."""
        if self._tareas:
            await asyncio.gather(*list(self._tareas), return_exceptions=True)

    async def detener(self) -> None:
        """Cancela las tareas de correo en curso; cada una suelta su toma para que la vuelta siguiente la reintente."""
        for tarea in list(self._tareas):
            tarea.cancel()
        await self.esperar_tareas_de_correo()

    async def tick(self) -> list[str]:
        """Una vuelta: corre lo vencido y devuelve los ids de lo que corrió (o saltó)."""
        now = self._now()
        handled: list[str] = []
        busy: list[str] = []
        for _ in range(MAX_PER_TICK):
            job = self._jobs.claim_due(now)
            if job is None:
                break
            if self._turns.is_busy(job["bot_id"]):
                busy.append(job["id"])
                continue
            try:
                if await self._handle(job, now) == _OCUPADA:
                    busy.append(job["id"])
                    continue
            except Exception:  # noqa: BLE001 - una programada rota no frena al reloj
                logger.exception("programada %s: falla inesperada", job["id"])
                self._jobs.finish(job["id"], now=now, ok=False, error="falla inesperada del reloj")
            handled.append(job["id"])
        # Las de bots ocupados se sueltan al final, para no volver a tomarlas en esta misma vuelta.
        for job_id in busy:
            self._jobs.release(job_id)
        return handled

    async def _handle(self, job: dict[str, Any], now: datetime) -> str | None:
        bot_id, zone = job["bot_id"], ZoneInfo(job["tz"])
        due = datetime.fromisoformat(job["next_run_at"])
        if job["acted"]:
            # Se cortó (el host se cayó o se apagó) con algo ya hecho: correrla de nuevo lo haría dos veces.
            self._jobs.skip_to(job["id"], after=now)
            self._say(
                bot_id,
                f"Se cortó «{job['text']}» cuando ya había empezado a hacer cambios. No la repito, para no hacerlos "
                "dos veces: fijate cómo quedó.",
            )
            return None
        if now - due > GRACE:
            self._jobs.skip_to(job["id"], after=now)
            when = describe_next(due, tz=job["tz"], now=now)
            self._say(bot_id, f"Me perdí lo de {when} («{job['text']}»): el host estaba apagado.")
            return None
        if job["kind"] == "reminder":
            self._say(bot_id, f"⏰ {job['text']}")
            self._jobs.finish(job["id"], now=self._now(), ok=True)
            return None

        day = now.astimezone(zone).date().isoformat()
        bot = self._store.get_bot(bot_id)
        if bot is None or bot["archived"]:
            # Se archivó después de que el reloj la tomara: no corre; restaurado, sigue.
            self._jobs.release(job["id"])
            return None
        cap = bot["daily_wakeups"]
        if self._jobs.wakeups(bot_id, day) >= cap:
            self._jobs.skip_to(job["id"], after=now)
            # El aviso suma un despertar más allá del tope: así se dice una sola vez por día.
            if self._jobs.wakeups(bot_id, day) == cap:
                self._jobs.count_wakeup(bot_id, day)
                self._say(bot_id, f"Llegué al tope de hoy ({cap} tareas): sigo mañana. Se cambia en mi ficha.")
            return None
        if bot["mail_account"]:
            # Una tarea de correo puede durar 10 minutos: corre aparte, de a una por bot y con tope global.
            if bot_id in self._bots_en_tarea or len(self._tareas) >= MAX_MAIL_JOBS:
                return _OCUPADA
            self._jobs.count_wakeup(bot_id, day)
            self._lanzar(job)
            return None
        self._jobs.count_wakeup(bot_id, day)
        await self._correr(job)
        return None

    async def _correr(self, job: dict[str, Any]) -> None:
        """Corre una programada que ya cuenta en el tope: deja el resultado (ok, falla o pausa) en su ficha."""
        bot_id = job["bot_id"]
        try:
            await self._turns.run_scheduled(job)
        except ThreadBusy:
            self._jobs.release(job["id"])
            return
        except ProviderLimited as exc:
            self._esperar_cupo(job, exc)
            return
        except Exception as exc:  # noqa: BLE001 - el modelo o el proveedor fallaron: se cuenta
            # Un TimeoutError no trae texto: el motivo tiene que quedar legible igual.
            motivo = str(exc) or type(exc).__name__
            logger.warning("tarea programada %s fallida: %s", job["id"], motivo)
            actuo = self._jobs.get(job["id"])["acted"]
            failed = self._jobs.finish(job["id"], now=self._now(), ok=False, error=motivo)
            if failed["status"] == "paused":
                self._say(
                    bot_id,
                    f"Pausé la tarea «{job['text']}»: falló {failed['failures']} veces seguidas "
                    f"({failed['last_error'][:160]}). Se reanuda desde mi ficha.",
                )
            elif actuo:
                self._say(
                    bot_id,
                    f"«{job['text']}» falló cuando ya había empezado a hacer cambios ({motivo[:160]}). No la repito "
                    "enseguida, para no hacerlos dos veces: fijate cómo quedó.",
                )
            return
        # La próxima se cuenta desde que terminó: con varias en fila, desde el comienzo
        # de la vuelta podría caer en el pasado y volver a dispararse.
        self._jobs.finish(job["id"], now=self._now(), ok=True)

    def _esperar_cupo(self, job: dict[str, Any], exc: ProviderLimited) -> None:
        """El proveedor frenó por cupo: la tarea vuelve cuando él dijo (o en 10 min), sin contar fallo.

        No se cambia de modelo para salvarla (spec §5.6). Se avisa una vez: si la vuelta siguiente
        también choca con el cupo, se corre callada.
        """
        now = self._now()
        wait = timedelta(seconds=exc.retry_after) if exc.retry_after is not None else LIMIT_WAIT
        wait = min(max(wait, LIMIT_WAIT_MIN), LIMIT_WAIT_MAX)
        until = now + wait
        ya_avisado = job.get("last_error", "").startswith(LIMIT_MARK)
        self._jobs.defer(job["id"], until=until, reason=f"{LIMIT_MARK} {exc}")
        zone = ZoneInfo(job["tz"])
        # El despertar se contó al tomarla: frenada por cupo no gasta el tope del día.
        self._jobs.refund_wakeup(job["bot_id"], now.astimezone(zone).date().isoformat())
        logger.info("tarea programada %s frenada por cupo hasta %s", job["id"], until.isoformat())
        if not ya_avisado:
            hora = until.astimezone(zone).strftime("%H:%M")
            self._say(job["bot_id"], f"El proveedor me frenó por límite de uso: retomo «{job['text']}» a las {hora}.")

    def _lanzar(self, job: dict[str, Any]) -> None:
        """Arranca una tarea de correo en segundo plano y la lleva en el conjunto hasta que termina."""
        bot_id = job["bot_id"]
        self._bots_en_tarea.add(bot_id)
        tarea = asyncio.create_task(self._correr_en_segundo_plano(job), name=f"bots-correo-{job['id']}")
        self._tareas.add(tarea)
        tarea.add_done_callback(lambda t, bot=bot_id: self._terminada(t, bot))

    async def _correr_en_segundo_plano(self, job: dict[str, Any]) -> None:
        try:
            await self._correr(job)
        except asyncio.CancelledError:
            # El apagado: la toma se suelta para que la vuelta siguiente la reintente.
            self._jobs.release(job["id"])
            raise

    def _terminada(self, tarea: asyncio.Task[None], bot_id: str) -> None:
        self._tareas.discard(tarea)
        self._bots_en_tarea.discard(bot_id)
        if not tarea.cancelled() and tarea.exception() is not None:
            logger.error("tarea de correo fallida fuera de la programada: %s", tarea.exception())

    def _say(self, bot_id: str, text: str) -> None:
        self._store.add_message(bot_id, role="assistant", content=text)

    async def run_forever(self) -> None:
        """La vuelta de siempre, hasta que el host se apaga. Al apagarse cancela sus tareas de correo."""
        released = self._jobs.release_dead_claims()
        if released:
            logger.info("reloj: programadas soltadas de un proceso que ya no existe: %s", released)
        try:
            while True:
                try:
                    await self.tick()
                except Exception:  # noqa: BLE001 - el reloj no se cae por una vuelta mala
                    logger.exception("reloj de bots: vuelta fallida")
                await asyncio.sleep(TICK_SECONDS)
        finally:
            await self.detener()
