"""Los horarios de las programadas de un bot: qué se entiende y cuándo corre.

Cuatro formas, las de Hermes (`cron/jobs.py`) reescritas en castellano:

- `en 20m`, `en 2h`, `en 1d`: una vez, dentro de ese tiempo.
- `2026-10-20 09:00`: una vez, en esa fecha y hora.
- `hoy 22:00`, `mañana a las 9`, `pasado mañana 7:30`: una vez; se guarda ya
  como fecha y hora (mañana deja de ser mañana).
- `cada 30m`, `cada 2h`, `cada 1d`: repetida, cada ese intervalo (mínimo 5 minutos).
- `0 9 * * 1`: cron de 5 campos (minuto, hora, día, mes, día de la semana).

No hay lenguaje natural: el modelo traduce "todos los lunes a las 9" a una de
estas formas con su herramienta, y el host la valida y le contesta en palabras
cuándo va a correr, para que el bot se lo repita a la persona.

La hora es la de la PC (una zona de `zoneinfo`) y queda guardada con cada
programada. En el cambio de hora, una hora que no existe se saltea y una que
existe dos veces corre una sola vez.
"""

from __future__ import annotations

import logging
import os
import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from ..procesos import is_windows

#: Lo mínimo entre dos corridas de una programada que se repite.
MIN_EVERY = timedelta(minutes=5)
#: Hasta dónde se busca la próxima corrida de un cron (un 29 de febrero puede tardar 4 años).
_CRON_HORIZON_DAYS = 366 * 5

_UNITS = {"m": 60, "min": 60, "h": 3600, "d": 86400}
_RELATIVE = re.compile(r"^(en|cada)\s*(\d+)\s*(m|min|h|d)$")
_DATETIME = re.compile(r"^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$")
_DAY_WORDS = {"hoy": 0, "mañana": 1, "manana": 1, "pasado mañana": 2, "pasado manana": 2}
_DAY_AND_TIME = re.compile(
    r"^(hoy|mañana|manana|pasado mañana|pasado manana),?\s+(?:a las\s+|a la\s+)?(\d{1,2})(?::(\d{2}))?\s*(?:h|hs)?$"
)
#: Los días de la semana, con `datetime.weekday()` (0 = lunes).
WEEKDAYS = ("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")

#: Cada día como lo cuenta cron (0 = domingo), sin tilde ni plural.
_CRON_DAY = {"lunes": 1, "martes": 2, "miercoles": 3, "jueves": 4, "viernes": 5, "sabado": 6, "domingo": 0}
_EVERY_DAY = {"dia", "dias", "1d", "diario", "diariamente", "todos los dias"}
#: «[cada|todos los|los|el] <días> [hoy] [a las] H[:MM]». Los días se leen aparte (`_weekly_as_cron`).
_WEEKLY = re.compile(
    r"^(?:cada|todos los|todas las|los|las|el)?\s*(.+?),?\s+(?:hoy\s+)?(?:a las\s+|a la\s+)?(\d{1,2})(?::(\d{2}))?\s*(?:h|hs)?$"
)


def _plain_day(word: str) -> str:
    """`Sábados` -> `sabado`: sin tilde y sin el plural (lunes a viernes ya terminan en s)."""
    plain = word.strip().translate(str.maketrans("áéíóú", "aeiou"))
    return plain[:-1] if plain in ("sabados", "domingos") else plain


def _weekly_as_cron(clean: str) -> str | None:
    """Un horario semanal o diario dicho en palabras, como cron; None si no es eso.

    Un modelo chico no arma cron: para «todos los lunes a las 8» escribía `lunes 8:00`, `los viernes
    17:30` o `cada 1d hoy 07:00`, y nada de eso se entendía (28/11).
    """
    found = _WEEKLY.match(clean)
    if not found:
        return None
    days_text, hour, minute = found.groups()
    if int(hour) > 23 or int(minute or 0) > 59:
        return None
    days_text = days_text.strip().translate(str.maketrans("áéíóú", "aeiou"))
    if days_text in _EVERY_DAY:
        days = "*"
    elif " a " in days_text:
        first, _, last = (part.strip() for part in days_text.partition(" a "))
        if _plain_day(first) not in _CRON_DAY or _plain_day(last) not in _CRON_DAY:
            return None
        start, end = _CRON_DAY[_plain_day(first)], _CRON_DAY[_plain_day(last)]
        # «viernes a domingo»: cron no da la vuelta a la semana, así que se listan.
        days = f"{start}-{end}" if 0 < start <= end else ",".join(str(d % 7) for d in range(start, (end or 7) + 1))
    else:
        names = [_plain_day(name) for name in re.split(r"\s*,\s*|\s+y\s+", days_text) if name.strip()]
        if not names or any(name not in _CRON_DAY for name in names):
            return None
        days = ",".join(str(_CRON_DAY[name]) for name in names)
    return f"{int(minute or 0)} {int(hour)} * * {days}"


HELP = (
    "Formas que entiendo: 'en 20m', 'en 2h', 'en 1d' (una vez), '2026-10-20 09:00', 'hoy 22:00', "
    "'mañana 9:00' o 'pasado mañana 9:00' (una vez), "
    "'cada 30m', 'cada 2h', 'cada 1d' (mínimo 5 minutos), 'cada lunes 9:00', 'lunes a viernes 18:00', "
    "'cada día 7:00', o cron de 5 campos, como '0 9 * * 1' (los lunes a las 9)."
)


def local_tz_name() -> str:
    """La zona horaria de la PC: `DAIMON_TZ`, `TZ` o la del sistema; si no se sabe, UTC."""
    for name in (os.environ.get("DAIMON_TZ"), os.environ.get("TZ")):
        if name:
            return name.lstrip(":")
    if is_windows():
        return _windows_tz_name()
    try:
        target = str(Path("/etc/localtime").resolve())
    except OSError:
        return "UTC"
    _, found, name = target.partition("/zoneinfo/")
    if found and name:
        return name
    # Sin zona conocida los horarios quedan en UTC: que se sepa, no que se adivine.
    logging.getLogger(__name__).warning("zona horaria de la PC desconocida (%s): los bots usan UTC", target)
    return "UTC"


def _windows_tz_name() -> str:
    from tzlocal import get_localzone_name  # Windows las llama de otra forma: «Romance Standard Time».

    try:
        return get_localzone_name()
    except (LookupError, OSError) as error:
        logging.getLogger(__name__).warning("zona horaria de la PC desconocida (%s): los bots usan UTC", error)
        return "UTC"


class InvalidSchedule(ValueError):
    """El horario no tiene una forma que se entienda, o no tiene sentido (ya pasó, muy seguido)."""


@dataclass(frozen=True)
class Schedule:
    """Un horario ya entendido.

    Attributes:
        kind: `once` (una vez), `every` (cada tanto) o `cron`.
        expr: Cómo se escribió, normalizado: lo que se guarda y se muestra.
        tz: La zona horaria de la PC al programar.
        anchor: Para `once`, cuándo corre; para `every`, desde cuándo se cuenta. Vacío en `cron`.
    """

    kind: Literal["once", "every", "cron"]
    expr: str
    tz: str
    anchor: datetime | None = None


def _zone(tz: str) -> ZoneInfo:
    try:
        return ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise InvalidSchedule(f"zona horaria desconocida: {tz!r}") from exc


def parse_schedule(text: str, *, now: datetime, tz: str) -> Schedule:
    """Entiende un horario escrito.

    Args:
        text: Lo que armó el modelo (`en 20m`, `cada 2h`, `2026-10-20 09:00`, `mañana 9:00` o cron).
        now: Ahora, con zona: el ancla de `en ...` y `cada ...`.
        tz: La zona horaria de la PC.

    Raises:
        InvalidSchedule: No se entiende, ya pasó o se repetiría más seguido que cada 5 minutos.
    """
    zone = _zone(tz)
    clean = " ".join(text.strip().lower().split())
    if not clean:
        raise InvalidSchedule(f"falta el horario. {HELP}")

    relative = _RELATIVE.match(clean)
    if relative:
        word, amount, unit = relative.groups()
        delta = timedelta(seconds=int(amount) * _UNITS[unit])
        if delta <= timedelta(0):
            raise InvalidSchedule(f"el tiempo tiene que ser mayor que cero. {HELP}")
        normalized = f"{word} {amount}{'m' if unit == 'min' else unit}"
        if word == "en":
            return Schedule("once", normalized, tz, (now + delta).astimezone(UTC))
        if delta < MIN_EVERY:
            raise InvalidSchedule("lo que se repite no puede correr más seguido que cada 5 minutos")
        return Schedule("every", normalized, tz, now.astimezone(UTC))

    if _DATETIME.match(clean):
        try:
            when = datetime.fromisoformat(clean.replace(" ", "T")).replace(tzinfo=zone)
        except ValueError as exc:
            raise InvalidSchedule(f"esa fecha no existe: {text!r}") from exc
        if when <= now:
            raise InvalidSchedule("esa fecha y hora ya pasó")
        return Schedule("once", clean.replace("t", " "), tz, when.astimezone(UTC))

    day_and_time = _DAY_AND_TIME.match(clean)
    if day_and_time:
        word, hour, minute = day_and_time.groups()
        if int(hour) > 23 or int(minute or 0) > 59:
            raise InvalidSchedule(f"esa hora no existe: {text!r}")
        day = now.astimezone(zone).date() + timedelta(days=_DAY_WORDS[word])
        when = datetime(day.year, day.month, day.day, int(hour), int(minute or 0), tzinfo=zone)
        if when <= now:
            raise InvalidSchedule("esa fecha y hora ya pasó")
        return Schedule("once", when.strftime("%Y-%m-%d %H:%M"), tz, when.astimezone(UTC))

    # «cada lunes 9:00», «lunes a viernes 18:00», «cada día 7:00»: se guardan como cron.
    clean = _weekly_as_cron(clean) or clean
    cron = _cron_fields(clean)  # valida; lanza con el motivo
    # Como `cada`: nada que se repita más seguido que cada 5 minutos (un recordatorio
    # no cuenta en el tope del día, y "* * * * *" serían 1440 mensajes).
    minutes = sorted(cron.minutes)
    gaps = [b - a for a, b in zip(minutes, minutes[1:], strict=False)]
    if len(cron.hours) > 1 or len(minutes) > 1:
        gaps.append(minutes[0] + 60 - minutes[-1])
    if gaps and min(gaps) < MIN_EVERY.total_seconds() / 60:
        raise InvalidSchedule("lo que se repite no puede correr más seguido que cada 5 minutos")
    return Schedule("cron", clean, tz)


def _cron_field(text: str, low: int, high: int, name: str) -> frozenset[int]:
    values: set[int] = set()
    for part in text.split(","):
        base, _, step_text = part.partition("/")
        step = 1
        if step_text:
            if not step_text.isdigit() or int(step_text) == 0:
                raise InvalidSchedule(f"paso inválido en el {name}: {part!r}")
            step = int(step_text)
        if base == "*":
            start, end = low, high
        elif "-" in base:
            first, _, last = base.partition("-")
            if not (first.isdigit() and last.isdigit()):
                raise InvalidSchedule(f"rango inválido en el {name}: {part!r}")
            start, end = int(first), int(last)
        elif base.isdigit():
            start = int(base)
            end = high if step_text else start
        else:
            raise InvalidSchedule(f"no entiendo el {name}: {part!r}. {HELP}")
        if not (low <= start <= high and low <= end <= high) or start > end:
            raise InvalidSchedule(f"el {name} va de {low} a {high}: {part!r}")
        values.update(range(start, end + 1, step))
    return frozenset(values)


@dataclass(frozen=True)
class _Cron:
    minutes: frozenset[int]
    hours: frozenset[int]
    days: frozenset[int]
    months: frozenset[int]
    weekdays: frozenset[int]  # 0 = domingo, como en cron
    days_restricted: bool
    weekdays_restricted: bool

    def matches_day(self, day: date) -> bool:
        if day.month not in self.months:
            return False
        in_days = day.day in self.days
        in_weekdays = (day.weekday() + 1) % 7 in self.weekdays
        # Como cron: con los dos restringidos alcanza con uno (el 13 O los viernes).
        if self.days_restricted and self.weekdays_restricted:
            return in_days or in_weekdays
        return in_days and in_weekdays


def _cron_fields(expr: str) -> _Cron:
    parts = expr.split()
    if len(parts) != 5:
        raise InvalidSchedule(f"no entiendo ese horario: {expr!r}. {HELP}")
    minute, hour, day, month, weekday = parts
    weekdays = _cron_field(weekday, 0, 7, "día de la semana")
    return _Cron(
        minutes=_cron_field(minute, 0, 59, "minuto"),
        hours=_cron_field(hour, 0, 23, "hora"),
        days=_cron_field(day, 1, 31, "día"),
        months=_cron_field(month, 1, 12, "mes"),
        weekdays=frozenset(0 if value == 7 else value for value in weekdays),
        days_restricted=day != "*",
        weekdays_restricted=weekday != "*",
    )


def next_run(schedule: Schedule, *, after: datetime) -> datetime | None:
    """La próxima corrida estrictamente después de `after`, o None si ya no corre más."""
    if schedule.kind == "once":
        assert schedule.anchor is not None
        return schedule.anchor if schedule.anchor > after else None
    if schedule.kind == "every":
        assert schedule.anchor is not None
        step = timedelta(seconds=int(schedule.expr.split()[1][:-1]) * _UNITS[schedule.expr[-1]])
        if after < schedule.anchor:
            return schedule.anchor + step
        # La siguiente en la grilla desde el ancla: tras un rato apagado no se recuperan las perdidas.
        elapsed = (after - schedule.anchor) // step
        return schedule.anchor + step * (elapsed + 1)
    return _next_cron(_cron_fields(schedule.expr), _zone(schedule.tz), after)


def _next_cron(cron: _Cron, zone: ZoneInfo, after: datetime) -> datetime | None:
    start = after.astimezone(zone).date()
    for offset in range(_CRON_HORIZON_DAYS):
        day = start + timedelta(days=offset)
        if not cron.matches_day(day):
            continue
        for hour in sorted(cron.hours):
            for minute in sorted(cron.minutes):
                naive = datetime(day.year, day.month, day.day, hour, minute)
                candidate = naive.replace(tzinfo=zone)  # fold=0: la primera, si la hora existe dos veces
                # Una hora que no existe (el salto de marzo) no vuelve igual de UTC: se saltea.
                if candidate.astimezone(UTC).astimezone(zone).replace(tzinfo=None) != naive:
                    continue
                if candidate > after:
                    return candidate
    return None


def describe_next(when: datetime, *, tz: str, now: datetime | None = None) -> str:
    """`hoy, 10:30`, `mañana, 07:05` o `lunes 19/10, 09:00`, en la hora de la PC."""
    zone = _zone(tz)
    local = when.astimezone(zone)
    today = (now or datetime.now(UTC)).astimezone(zone).date()
    clock = local.strftime("%H:%M")
    if local.date() == today:
        return f"hoy, {clock}"
    if local.date() == today + timedelta(days=1):
        return f"mañana, {clock}"
    return f"{WEEKDAYS[local.weekday()]} {local.day:02d}/{local.month:02d}, {clock}"


_DAY_NAMES = ("domingos", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados")


def describe_schedule(schedule: Schedule) -> str:
    """Cómo se repite, en palabras: `una vez`, `cada 2h`, `todos los días a las 09:00`, `los lunes a las 09:00`.

    Un cron que no es de los comunes (una hora fija, todos los días o algunos días
    de la semana) se muestra tal cual.
    """
    if schedule.kind == "once":
        return "una vez"
    if schedule.kind == "every":
        return schedule.expr
    minute, hour, day, month, weekday = schedule.expr.split()
    if not (minute.isdigit() and hour.isdigit()) or day != "*" or month != "*":
        return schedule.expr
    clock = f"{int(hour):02d}:{int(minute):02d}"
    if weekday == "*":
        return f"todos los días a las {clock}"
    if weekday == "1-5":
        return f"de lunes a viernes a las {clock}"
    days = weekday.split(",")
    if not all(item.isdigit() and int(item) <= 7 for item in days):
        return schedule.expr
    names = [_DAY_NAMES[int(item) % 7] for item in days]
    listed = names[0] if len(names) == 1 else ", ".join(names[:-1]) + " y " + names[-1]
    return f"los {listed} a las {clock}"
