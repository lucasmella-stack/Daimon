"""Las programadas de los bots: qué tiene que hacer cada uno y cuándo.

Viven en la misma base que los bots (`BotStore`), en tres tablas:

- `bot_job`: cada programada, con su horario y su próxima corrida.
- `bot_wakeup`: cuántas veces se despertó cada bot cada día (el tope).

Dos clases: `reminder` (un texto fijo, sin modelo) y `task` (una instrucción que
el bot hace con su modelo). El reloj (`clock.py`) reclama lo vencido con una
escritura condicionada que guarda quién la tomó (`máquina:pid`), así dos hosts
sobre la misma base no corren la misma dos veces.
"""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime, timedelta
from typing import Any

from ..agent_kernel._base import _new_id, _now
from ..process_claim import claimant, claimant_dead
from .schedule import Schedule, describe_next, describe_schedule, next_run
from .store import BotNotFound, BotStore, InvalidBot

JOB_KINDS = ("reminder", "task")
MAX_JOB_TEXT = 2000
#: Fallos seguidos antes de pausar una programada.
MAX_FAILURES = 5
#: Cuántas programadas activas puede tener un bot: un modelo en bucle no llena el reloj.
MAX_ACTIVE_JOBS = 20
#: Una toma más vieja que esto quedó colgada: se retoma. Mayor que el plazo de una tarea de correo
#: (10 minutos): una toma viva no se retoma. Cubre lo que `release_dead_claims` no ve: un pid
#: reusado o un host de otra máquina que murió. La toma se mide con la hora real (`claimed_at`).
STALE_CLAIM = timedelta(minutes=15)


def _iso(moment: datetime | None) -> str | None:
    """Toda hora se guarda en UTC: así se comparan como texto en SQL sin mezclar zonas."""
    return moment.astimezone(UTC).isoformat() if moment else None


def _job(row: sqlite3.Row) -> dict[str, Any]:
    schedule = _schedule(row)
    return {
        "id": row["id"],
        "bot_id": row["bot_id"],
        "kind": row["kind"],
        "text": row["text"],
        "schedule": row["schedule_expr"],
        "repeat": describe_schedule(schedule),
        "tz": row["tz"],
        "status": row["status"],
        "next_run_at": row["next_run_at"],
        "last_run_at": row["last_run_at"],
        # La corrida en curso ya tocó algo afuera: si se corta, repetirla lo haría dos veces.
        "acted": row["acted_at"] is not None,
        "failures": row["failures"],
        "last_error": row["last_error"],
        "created_at": row["created_at"],
    }


def _schedule(row: sqlite3.Row) -> Schedule:
    anchor = datetime.fromisoformat(row["anchor"]) if row["anchor"] else None
    return Schedule(row["schedule_kind"], row["schedule_expr"], row["tz"], anchor)


class JobStore:
    """Las programadas, sobre la base de `BotStore`. Segura entre hilos (usa su lock)."""

    def __init__(self, bots: BotStore) -> None:
        self._bots = bots
        with bots._lock, bots._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS bot_job (
                  id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
                  schedule_kind TEXT NOT NULL, schedule_expr TEXT NOT NULL, tz TEXT NOT NULL, anchor TEXT,
                  status TEXT NOT NULL, next_run_at TEXT, claimed_by TEXT, last_run_at TEXT,
                  failures INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '',
                  created_at TEXT NOT NULL, claimed_at TEXT, acted_at TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_bot_job_due ON bot_job(status, next_run_at);
                CREATE TABLE IF NOT EXISTS bot_wakeup (
                  bot_id TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL,
                  PRIMARY KEY (bot_id, day)
                );
                """
            )
            columns = {row[1] for row in conn.execute("PRAGMA table_info(bot_job)")}
            if "claimed_at" not in columns:
                conn.execute("ALTER TABLE bot_job ADD COLUMN claimed_at TEXT")
            if "acted_at" not in columns:
                conn.execute("ALTER TABLE bot_job ADD COLUMN acted_at TEXT")

    def _get(self, conn: sqlite3.Connection, job_id: str) -> dict[str, Any]:
        row = conn.execute("SELECT * FROM bot_job WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            raise BotNotFound(job_id)
        return _job(row)

    def create(self, bot_id: str, *, kind: str, text: str, schedule: Schedule, now: datetime) -> dict[str, Any]:
        """Programa algo para un bot.

        Raises:
            BotNotFound: El bot no existe.
            InvalidBot: Clase desconocida, texto vacío o largo, horario sin próxima corrida,
                o el bot ya tiene demasiadas programadas.
        """
        if kind not in JOB_KINDS:
            raise InvalidBot(f"clase de programada desconocida: {kind!r}. Van: recordatorio o tarea")
        clean = text.strip()
        if not clean:
            raise InvalidBot("falta qué hacer o qué recordar")
        if len(clean) > MAX_JOB_TEXT:
            raise InvalidBot(f"el texto no puede pasar de {MAX_JOB_TEXT} caracteres")
        first = next_run(schedule, after=now)
        if first is None:
            raise InvalidBot("ese horario ya no tiene ninguna corrida por delante")
        if self._bots.get_bot(bot_id) is None:
            raise BotNotFound(bot_id)
        job_id = _new_id("job")
        with self._bots._lock, self._bots._connect() as conn:
            active = conn.execute(
                "SELECT COUNT(*) FROM bot_job WHERE bot_id = ? AND status IN ('active', 'paused')", (bot_id,)
            ).fetchone()[0]
            if active >= MAX_ACTIVE_JOBS:
                raise InvalidBot(f"este bot ya tiene {MAX_ACTIVE_JOBS} programadas: quitá alguna antes")
            conn.execute(
                "INSERT INTO bot_job (id, bot_id, kind, text, schedule_kind, schedule_expr, tz, anchor, status,"
                " next_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)",
                (
                    job_id,
                    bot_id,
                    kind,
                    clean,
                    schedule.kind,
                    schedule.expr,
                    schedule.tz,
                    schedule.anchor.isoformat() if schedule.anchor else None,
                    _iso(first),
                    _now(),
                ),
            )
            return self._get(conn, job_id)

    def list(self, bot_id: str, *, now: datetime | None = None) -> list[dict[str, Any]]:
        """Las programadas vivas de un bot (activas y pausadas), la más próxima primero.

        Cada una trae `next_label` ("mañana, 09:00") en la hora de la PC: la misma que
        dice el bot, aunque el teléfono esté en otra zona.
        """
        with self._bots._lock, self._bots._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM bot_job WHERE bot_id = ? AND status IN ('active', 'paused')"
                " ORDER BY next_run_at IS NULL, next_run_at, created_at",
                (bot_id,),
            ).fetchall()
        moment = now or datetime.now(UTC)
        jobs = []
        for row in rows:
            job = _job(row)
            job["next_label"] = (
                describe_next(datetime.fromisoformat(row["next_run_at"]), tz=row["tz"], now=moment)
                if row["next_run_at"]
                else ""
            )
            jobs.append(job)
        return jobs

    def get(self, job_id: str) -> dict[str, Any]:
        with self._bots._lock, self._bots._connect() as conn:
            return self._get(conn, job_id)

    def _owned(self, conn: sqlite3.Connection, bot_id: str, job_id: str) -> sqlite3.Row:
        row = conn.execute(
            "SELECT * FROM bot_job WHERE id = ? AND bot_id = ? AND status IN ('active', 'paused')",
            (job_id, bot_id),
        ).fetchone()
        if row is None:
            raise BotNotFound(job_id)
        return row

    def remove(self, bot_id: str, job_id: str) -> None:
        """Quita una programada del bot. Una de otro bot no existe para éste."""
        with self._bots._lock, self._bots._connect() as conn:
            self._owned(conn, bot_id, job_id)
            conn.execute("UPDATE bot_job SET status = 'removed', next_run_at = NULL WHERE id = ?", (job_id,))

    def remove_all(self, bot_id: str) -> None:
        """Borra todas las programadas de un bot y su cuenta de despertares (al borrarlo)."""
        with self._bots._lock, self._bots._connect() as conn:
            conn.execute("DELETE FROM bot_job WHERE bot_id = ?", (bot_id,))
            conn.execute("DELETE FROM bot_wakeup WHERE bot_id = ?", (bot_id,))

    def set_paused(self, bot_id: str, job_id: str, paused: bool, *, now: datetime) -> dict[str, Any]:
        """Pausa o reanuda. Al reanudar, la próxima corrida se cuenta desde ahora, sin recuperar las perdidas."""
        with self._bots._lock, self._bots._connect() as conn:
            row = self._owned(conn, bot_id, job_id)
            if paused:
                conn.execute("UPDATE bot_job SET status = 'paused' WHERE id = ?", (job_id,))
            else:
                upcoming = next_run(_schedule(row), after=now)
                conn.execute(
                    "UPDATE bot_job SET status = ?, next_run_at = ?, failures = 0, acted_at = NULL WHERE id = ?",
                    ("active" if upcoming else "done", _iso(upcoming), job_id),
                )
            return self._get(conn, job_id)

    def claim_due(self, now: datetime) -> dict[str, Any] | None:
        """Toma una programada vencida de un bot no archivado, o None si no hay.

        Primero los recordatorios (son instantáneos: no esperan detrás de una tarea de
        dos minutos), y entre iguales la más vieja. Una toma colgada hace más de
        `STALE_CLAIM` se retoma.
        """
        # La toma se mide con la hora real: el `now` del reloj sirve para decidir qué está vencido, no cuándo se tomó.
        ahora = datetime.now(UTC)
        stale = _iso(ahora - STALE_CLAIM)
        free = "(j.claimed_by IS NULL OR j.claimed_at IS NULL OR j.claimed_at < ?)"
        with self._bots._lock, self._bots._connect() as conn:
            row = conn.execute(
                "SELECT j.id FROM bot_job j JOIN bot b ON b.id = j.bot_id"
                f" WHERE j.status = 'active' AND {free} AND j.next_run_at <= ? AND b.archived = 0"
                " ORDER BY j.kind = 'task', j.next_run_at LIMIT 1",
                (stale, _iso(now)),
            ).fetchone()
            if row is None:
                return None
            # La misma condición que la búsqueda: si otro host la tomó o la cerró en el medio, no se repite.
            claimed = conn.execute(
                "UPDATE bot_job SET claimed_by = ?, claimed_at = ? WHERE id = ? AND status = 'active'"
                " AND (claimed_by IS NULL OR claimed_at IS NULL OR claimed_at < ?) AND next_run_at <= ?",
                (claimant(), _iso(ahora), row["id"], stale, _iso(now)),
            ).rowcount
            return self._get(conn, row["id"]) if claimed else None

    def release(self, job_id: str) -> None:
        """Suelta una programada tomada sin correrla (el bot estaba ocupado): la vuelta siguiente la reintenta."""
        with self._bots._lock, self._bots._connect() as conn:
            conn.execute("UPDATE bot_job SET claimed_by = NULL WHERE id = ?", (job_id,))

    def mark_acted(self, job_id: str) -> None:
        """Anota que esta corrida está por tocar algo afuera. Queda escrito antes de hacerlo, por si el host se cae."""
        with self._bots._lock, self._bots._connect() as conn:
            conn.execute("UPDATE bot_job SET acted_at = ? WHERE id = ?", (_iso(datetime.now(UTC)), job_id))

    def skip_to(self, job_id: str, *, after: datetime) -> dict[str, Any]:
        """Salta a la próxima corrida después de `after` sin correr (se la perdió con el host apagado)."""
        with self._bots._lock, self._bots._connect() as conn:
            row = conn.execute("SELECT * FROM bot_job WHERE id = ?", (job_id,)).fetchone()
            if row is None:
                raise BotNotFound(job_id)
            upcoming = next_run(_schedule(row), after=after)
            if row["status"] != "active":
                # La quitaron o la pausaron mientras estaba tomada: se suelta y queda como la dejaron.
                conn.execute("UPDATE bot_job SET claimed_by = NULL, acted_at = NULL WHERE id = ?", (job_id,))
            else:
                conn.execute(
                    "UPDATE bot_job SET claimed_by = NULL, acted_at = NULL, next_run_at = ?, status = ? WHERE id = ?",
                    (_iso(upcoming), "active" if upcoming else "done", job_id),
                )
            return self._get(conn, job_id)

    def finish(self, job_id: str, *, now: datetime, ok: bool, error: str = "") -> dict[str, Any]:
        """Cierra una corrida: la próxima, o la espera tras un fallo, o la pausa al quinto fallo seguido.

        Si falló después de tocar algo afuera no se reintenta en minutos: va a su próximo horario.
        """
        with self._bots._lock, self._bots._connect() as conn:
            row = conn.execute("SELECT * FROM bot_job WHERE id = ?", (job_id,)).fetchone()
            if row is None:
                raise BotNotFound(job_id)
            if ok:
                upcoming = next_run(_schedule(row), after=now)
                status, failures, last_error = ("active" if upcoming else "done"), 0, ""
            else:
                failures = row["failures"] + 1
                last_error = error[:500]
                if failures >= MAX_FAILURES:
                    status, upcoming = "paused", None
                elif row["acted_at"] is not None:
                    upcoming = next_run(_schedule(row), after=now)
                    status = "active" if upcoming else "done"
                else:
                    status, upcoming = "active", now + timedelta(minutes=min(60, 2**failures))
            if row["status"] != "active":
                # Quitada o pausada mientras corría: no se resucita. Queda como la dejaron.
                status, upcoming = row["status"], None if row["status"] == "removed" else row["next_run_at"]
                upcoming = datetime.fromisoformat(upcoming) if isinstance(upcoming, str) else upcoming
            conn.execute(
                "UPDATE bot_job SET claimed_by = NULL, acted_at = NULL, last_run_at = ?, next_run_at = ?, status = ?,"
                " failures = ?, last_error = ? WHERE id = ?",
                (_iso(now), _iso(upcoming), status, failures, last_error, job_id),
            )
            return self._get(conn, job_id)

    def defer(self, job_id: str, *, until: datetime, reason: str) -> dict[str, Any]:
        """Corre la programada a `until` sin contarla como fallo (el proveedor frenó por cupo).

        Queda el motivo en `last_error` para que la ficha lo muestre; los fallos seguidos no suben.
        """
        with self._bots._lock, self._bots._connect() as conn:
            row = conn.execute("SELECT * FROM bot_job WHERE id = ?", (job_id,)).fetchone()
            if row is None:
                raise BotNotFound(job_id)
            if row["status"] != "active":
                conn.execute("UPDATE bot_job SET claimed_by = NULL WHERE id = ?", (job_id,))
            else:
                conn.execute(
                    "UPDATE bot_job SET claimed_by = NULL, next_run_at = ?, last_error = ? WHERE id = ?",
                    (_iso(until), reason[:500], job_id),
                )
            return self._get(conn, job_id)

    def refund_wakeup(self, bot_id: str, day: str) -> None:
        """Devuelve un despertar contado: una tarea frenada por cupo no gasta el tope del día."""
        with self._bots._lock, self._bots._connect() as conn:
            conn.execute("UPDATE bot_wakeup SET count = MAX(0, count - 1) WHERE bot_id = ? AND day = ?", (bot_id, day))

    def release_dead_claims(self) -> list[str]:
        """Al arrancar: suelta lo que tomó un proceso que ya no existe, para que el reloj lo vuelva a ver."""
        with self._bots._lock, self._bots._connect() as conn:
            rows = conn.execute("SELECT id, claimed_by FROM bot_job WHERE claimed_by IS NOT NULL").fetchall()
            dead = [row["id"] for row in rows if claimant_dead(row["claimed_by"])]
            for job_id in dead:
                conn.execute("UPDATE bot_job SET claimed_by = NULL WHERE id = ?", (job_id,))
        return dead

    def count_wakeup(self, bot_id: str, day: str) -> int:
        """Suma un despertar del bot ese día (fecha local `AAAA-MM-DD`) y devuelve cuántos lleva."""
        with self._bots._lock, self._bots._connect() as conn:
            conn.execute(
                "INSERT INTO bot_wakeup (bot_id, day, count) VALUES (?, ?, 1)"
                " ON CONFLICT(bot_id, day) DO UPDATE SET count = count + 1",
                (bot_id, day),
            )
            return conn.execute("SELECT count FROM bot_wakeup WHERE bot_id = ? AND day = ?", (bot_id, day)).fetchone()[
                0
            ]

    def wakeups(self, bot_id: str, day: str) -> int:
        with self._bots._lock, self._bots._connect() as conn:
            row = conn.execute("SELECT count FROM bot_wakeup WHERE bot_id = ? AND day = ?", (bot_id, day)).fetchone()
        return row[0] if row else 0
