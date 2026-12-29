"""Los horarios de las programadas: qué se entiende y cuándo corre cada una."""

from __future__ import annotations

import sys
import types
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import pytest

from daimon_host.bots import schedule
from daimon_host.bots.schedule import InvalidSchedule, describe_next, describe_schedule, next_run, parse_schedule

MADRID = "Europe/Madrid"
TZ = ZoneInfo(MADRID)
# Miércoles 15/10/2026, 10:00 en Madrid (08:00 UTC).
NOW = datetime(2026, 10, 15, 10, 0, tzinfo=TZ)


def local(*args: int) -> datetime:
    return datetime(*args, tzinfo=TZ)


def test_en_un_rato_corre_una_vez_dentro_de_ese_tiempo():
    schedule = parse_schedule("en 20m", now=NOW, tz=MADRID)

    assert schedule.kind == "once"
    assert next_run(schedule, after=NOW) == NOW + timedelta(minutes=20)
    assert next_run(schedule, after=NOW + timedelta(minutes=20)) is None
    assert parse_schedule("en 2h", now=NOW, tz=MADRID).kind == "once"
    assert next_run(parse_schedule("en 1d", now=NOW, tz=MADRID), after=NOW) == NOW + timedelta(days=1)


def test_una_fecha_y_hora_corre_una_vez_en_la_hora_de_la_pc():
    schedule = parse_schedule("2026-10-20 09:00", now=NOW, tz=MADRID)

    assert next_run(schedule, after=NOW) == local(2026, 10, 20, 9, 0)
    assert next_run(schedule, after=local(2026, 10, 20, 9, 0)) is None


def test_una_fecha_pasada_no_se_acepta():
    with pytest.raises(InvalidSchedule, match="ya pasó"):
        parse_schedule("2026-10-14 09:00", now=NOW, tz=MADRID)


def test_cada_tanto_se_repite_desde_que_se_programó():
    schedule = parse_schedule("cada 2h", now=NOW, tz=MADRID)

    assert schedule.kind == "every"
    first = next_run(schedule, after=NOW)
    assert first == NOW + timedelta(hours=2)
    assert next_run(schedule, after=first) == NOW + timedelta(hours=4)
    # Después de un rato apagado, la próxima es la siguiente en la grilla, no una por cada perdida.
    assert next_run(schedule, after=NOW + timedelta(hours=9)) == NOW + timedelta(hours=10)


def test_menos_de_cinco_minutos_no_se_repite():
    with pytest.raises(InvalidSchedule, match="5 minutos"):
        parse_schedule("cada 2m", now=NOW, tz=MADRID)
    assert parse_schedule("cada 5m", now=NOW, tz=MADRID).kind == "every"


def test_cron_los_lunes_a_las_nueve():
    schedule = parse_schedule("0 9 * * 1", now=NOW, tz=MADRID)

    assert schedule.kind == "cron"
    assert next_run(schedule, after=NOW) == local(2026, 10, 19, 9, 0)
    assert next_run(schedule, after=local(2026, 10, 19, 9, 0)) == local(2026, 10, 26, 9, 0)


@pytest.mark.parametrize(
    ("expr", "expected"),
    [
        ("*/15 * * * *", local(2026, 10, 15, 10, 15)),
        ("30 8-18/2 * * *", local(2026, 10, 15, 10, 30)),
        ("0 9,21 * * *", local(2026, 10, 15, 21, 0)),
        ("0 0 1 * *", local(2026, 11, 1, 0, 0)),
        ("0 12 * * 0", local(2026, 10, 18, 12, 0)),  # 0 es domingo
        ("0 12 * * 7", local(2026, 10, 18, 12, 0)),  # 7 también
        ("0 9 13 * 5", local(2026, 10, 16, 9, 0)),  # día 13 O viernes, como cron
    ],
)
def test_cron_entiende_listas_rangos_y_pasos(expr, expected):
    assert next_run(parse_schedule(expr, now=NOW, tz=MADRID), after=NOW) == expected


def test_cron_en_el_cambio_de_hora_de_octubre_no_corre_dos_veces():
    """El 25/10/2026 a las 3:00 vuelve a ser 2:00: las 2:30 existen dos veces."""
    schedule = parse_schedule("30 2 * * *", now=NOW, tz=MADRID)
    first = next_run(schedule, after=local(2026, 10, 25, 0, 0))

    assert first is not None and first.astimezone(TZ).hour == 2
    second = next_run(schedule, after=first)
    assert second is not None and second.date() == datetime(2026, 10, 26).date()


def test_cron_en_el_cambio_de_hora_de_marzo_saltea_la_hora_que_no_existe():
    """El 29/3/2026 a las 2:00 pasa a ser 3:00: las 2:30 no existen ese día."""
    schedule = parse_schedule("30 2 * * *", now=local(2026, 3, 28, 12, 0), tz=MADRID)

    assert next_run(schedule, after=local(2026, 3, 28, 12, 0)) == local(2026, 3, 30, 2, 30)


@pytest.mark.parametrize(
    "text",
    [
        "",
        "mañana",
        "cada",
        "en 0m",
        "cada 3x",
        "61 * * * *",
        "* 24 * * *",
        "* * 0 * *",
        "* * * 13 *",
        "1 2 3 4",
        "*/0 * * * *",
        # Más seguido que cada 5 minutos, como `cada`: también en cron.
        "* * * * *",
        "*/2 * * * *",
        "0,3 9 * * *",
        "58 * * * *,",
        "0,58 * * * *",
    ],
)
def test_lo_que_no_se_entiende_se_rechaza_diciendo_qué_se_puede(text):
    with pytest.raises(InvalidSchedule):
        parse_schedule(text, now=NOW, tz=MADRID)


def test_en_palabras_para_que_el_bot_lo_repita():
    schedule = parse_schedule("0 9 * * 1", now=NOW, tz=MADRID)

    assert describe_next(next_run(schedule, after=NOW), tz=MADRID, now=NOW) == "lunes 19/10, 09:00"
    assert describe_next(datetime(2026, 10, 15, 8, 30, tzinfo=UTC), tz=MADRID, now=NOW) == "hoy, 10:30"
    assert describe_next(local(2026, 10, 16, 7, 5), tz=MADRID, now=NOW) == "mañana, 07:05"


@pytest.mark.parametrize(
    ("expr", "words"),
    [
        ("en 20m", "una vez"),
        ("cada 2h", "cada 2h"),
        ("0 9 * * *", "todos los días a las 09:00"),
        ("30 8 * * 1-5", "de lunes a viernes a las 08:30"),
        ("0 9 * * 1", "los lunes a las 09:00"),
        ("0 21 * * 1,4", "los lunes y jueves a las 21:00"),
        ("0 12 * * 0,6", "los domingos y sábados a las 12:00"),
        ("*/15 * * * *", "*/15 * * * *"),
        ("0 0 1 * *", "0 0 1 * *"),
    ],
)
def test_cómo_se_repite_en_palabras(expr, words):
    assert describe_schedule(parse_schedule(expr, now=NOW, tz=MADRID)) == words


@pytest.mark.parametrize(
    ("text", "when"),
    [
        ("hoy 22:00", (2026, 10, 15, 22, 0)),
        ("hoy a las 18", (2026, 10, 15, 18, 0)),
        ("mañana 9:00", (2026, 10, 16, 9, 0)),
        ("mañana a las 9", (2026, 10, 16, 9, 0)),
        ("Mañana, 07:30", (2026, 10, 16, 7, 30)),
        ("manana 9", (2026, 10, 16, 9, 0)),
        ("pasado mañana a las 9:15", (2026, 10, 17, 9, 15)),
    ],
)
def test_hoy_y_mañana_con_hora_corren_una_vez_en_esa_fecha(text, when):
    schedule = parse_schedule(text, now=NOW, tz=MADRID)

    assert schedule.kind == "once"
    assert next_run(schedule, after=NOW) == local(*when)
    # Se guarda la fecha, no "mañana": mañana deja de ser mañana.
    assert schedule.expr == local(*when).strftime("%Y-%m-%d %H:%M")


def test_hoy_a_una_hora_que_ya_pasó_no_se_acepta():
    with pytest.raises(InvalidSchedule, match="ya pasó"):
        parse_schedule("hoy 9:00", now=NOW, tz=MADRID)


@pytest.mark.parametrize("text", ["mañana 25:00", "mañana 9:60", "mañana"])
def test_hoy_y_mañana_con_una_hora_imposible_se_rechazan(text):
    with pytest.raises(InvalidSchedule):
        parse_schedule(text, now=NOW, tz=MADRID)


# --- horarios semanales y diarios dichos en palabras (28/11) ---------------------------------------
# Un modelo chico no arma cron: escribe «lunes 8:00» o «cada 1d hoy 07:00». Se guardan como cron.


@pytest.mark.parametrize(
    ("texto", "cron"),
    [
        ("lunes 8:00", "0 8 * * 1"),
        ("Los viernes 17:30", "30 17 * * 5"),
        ("cada lunes a las 9", "0 9 * * 1"),
        ("todos los lunes 9:00", "0 9 * * 1"),
        ("cada día 7:00", "0 7 * * *"),
        ("todos los días a las 9:30", "30 9 * * *"),
        ("cada 1d hoy 07:00", "0 7 * * *"),
        ("lunes a viernes 18:00", "0 18 * * 1-5"),
        ("viernes a domingo 20:00", "0 20 * * 5,6,0"),
        ("cada lunes y jueves 10", "0 10 * * 1,4"),
        ("martes, jueves y sábado 8", "0 8 * * 2,4,6"),
        ("sábados 11:15", "15 11 * * 6"),
        ("miercoles 12:00", "0 12 * * 3"),
    ],
)
def test_un_horario_semanal_en_palabras_se_guarda_como_cron(texto: str, cron: str) -> None:
    from datetime import UTC, datetime

    from daimon_host.bots.schedule import parse_schedule

    hecho = parse_schedule(texto, now=datetime(2026, 11, 28, 10, 0, tzinfo=UTC), tz="Europe/Madrid")
    assert (hecho.kind, hecho.expr) == ("cron", cron)


@pytest.mark.parametrize("texto", ["lunes 25:00", "pepe 8:00", "el lunes", "lunes a pepe 9:00", "lunes 9:75"])
def test_lo_que_no_es_un_dia_o_una_hora_sigue_sin_entenderse(texto: str) -> None:
    from datetime import UTC, datetime

    from daimon_host.bots.schedule import InvalidSchedule, parse_schedule

    with pytest.raises(InvalidSchedule):
        parse_schedule(texto, now=datetime(2026, 11, 28, 10, 0, tzinfo=UTC), tz="Europe/Madrid")


def test_lo_de_una_sola_vez_no_se_vuelve_repetido() -> None:
    from datetime import UTC, datetime

    from daimon_host.bots.schedule import parse_schedule

    ahora = datetime(2026, 11, 28, 10, 0, tzinfo=UTC)
    assert parse_schedule("mañana 9:00", now=ahora, tz="Europe/Madrid").kind == "once"
    assert parse_schedule("hoy 23:00", now=ahora, tz="Europe/Madrid").kind == "once"
    assert parse_schedule("cada 1d", now=ahora, tz="Europe/Madrid").kind == "every"


def test_en_windows_la_hora_es_la_de_la_pc_y_no_utc(monkeypatch):
    for name in ("DAIMON_TZ", "TZ"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(schedule, "is_windows", lambda: True)
    monkeypatch.setitem(
        sys.modules, "tzlocal", types.SimpleNamespace(get_localzone_name=lambda: "America/Argentina/Buenos_Aires")
    )
    assert schedule.local_tz_name() == "America/Argentina/Buenos_Aires"

    monkeypatch.setenv("DAIMON_TZ", "Europe/Madrid")
    assert schedule.local_tz_name() == "Europe/Madrid"


def test_en_windows_una_zona_que_nadie_conoce_no_frena_al_bot(monkeypatch):
    def unknown() -> str:
        raise ZoneInfoNotFoundError("Mid-Atlantic Standard Time")

    for name in ("DAIMON_TZ", "TZ"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(schedule, "is_windows", lambda: True)
    monkeypatch.setitem(sys.modules, "tzlocal", types.SimpleNamespace(get_localzone_name=unknown))
    assert schedule.local_tz_name() == "UTC"
