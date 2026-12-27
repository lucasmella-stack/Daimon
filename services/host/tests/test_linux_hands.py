"""Las manos afuera en Linux: de acciones a órdenes del portal RemoteDesktop (con un ayudante falso)."""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import pytest

from daimon_host.linux_hands import HandsUnavailable, PortalHands, desktop_to_stream, keysym_for_name, keysyms_for_text

# Las pantallas de Lucas: la laptop abajo a la izquierda, la Acer a la derecha (24/10).
STREAMS = [
    {"node": 51, "x": 0, "y": 359, "w": 1920, "h": 1080},
    {"node": 52, "x": 1920, "y": 0, "w": 1920, "h": 1080},
]

FAKE = r"""
import json, os, sys
log = open(os.environ["FAKE_LOG"], "a")
mode = os.environ.get("FAKE_MODE", "ok")
for line in sys.stdin:
    order = json.loads(line)
    log.write(line); log.flush()
    if order["op"] == "start":
        if mode in ("declined", "no_control"):
            print(json.dumps({"ev": "error", "reason": mode}), flush=True); continue
        print(json.dumps({"ev": "ready", "streams": STREAMS}), flush=True); continue
    if mode == "late" and order["op"] == "scroll":
        # La primera orden contesta después del plazo; como el ayudante de verdad, cada respuesta lleva su id.
        import time
        if not globals().get("answered_late"):
            globals()["answered_late"] = True
            time.sleep(0.5)
            print(json.dumps({"ev": "error", "id": order.get("id"), "reason": "tarde"}), flush=True); continue
        print(json.dumps({"ev": "ok", "id": order.get("id")}), flush=True); continue
    if mode == "die" and order["op"] == "button":
        sys.exit(1)
    if mode == "refuse_c" and order.get("keysym") == ord("c") and order.get("down"):
        print(json.dumps({"ev": "error", "reason": "rechazada"}), flush=True); continue
    if order["op"] == "frame":
        # Con mode "big", del tamaño de una pantalla de verdad (~400 KB en base64).
        image = "QUJD" * 100_000 if mode == "big" else "QUJD"
        print(json.dumps({"ev": "frame", "shots": [{"x": 0, "y": 359, "w": 1920, "h": 1080, "jpeg_b64": image}]}), flush=True); continue
    print(json.dumps({"ev": "ok"}), flush=True)
""".replace("STREAMS", repr(STREAMS))


@pytest.fixture
def fake(tmp_path: Path, monkeypatch):
    script = tmp_path / "fake_helper.py"
    script.write_text(FAKE, encoding="utf-8")
    log = tmp_path / "orders.jsonl"
    monkeypatch.setenv("FAKE_LOG", str(log))

    def make(mode: str = "ok") -> tuple[PortalHands, Path]:
        monkeypatch.setenv("FAKE_MODE", mode)
        return PortalHands(command=[sys.executable, str(script)]), log

    return make


def orders(log: Path) -> list[dict]:
    """Las órdenes como las mandó el host, sin el id del canal (cada una lleva el suyo)."""
    return [{k: v for k, v in json.loads(line).items() if k != "id"} for line in log.read_text().splitlines()]


def test_un_punto_del_escritorio_cae_en_su_pantalla():
    assert desktop_to_stream(2020, 100, STREAMS) == (52, 100.0, 100.0)
    assert desktop_to_stream(100, 500, STREAMS) == (51, 100.0, 141.0)
    with pytest.raises(ValueError):
        desktop_to_stream(100, 100, STREAMS)  # arriba de la laptop no hay pantalla


def test_el_texto_va_tecla_por_tecla_con_sus_keysyms():
    assert keysyms_for_text("aÑá€") == [ord("a"), 0xD1, 0xE1, 0x01000000 + 0x20AC]


def test_los_nombres_de_teclas():
    assert keysym_for_name("enter") == 0xFF0D
    assert keysym_for_name("Ctrl") == 0xFFE3
    assert keysym_for_name("c") == ord("c")
    with pytest.raises(ValueError):
        keysym_for_name("tecla-inventada")


def test_un_clic_mueve_aprieta_y_suelta_en_la_pantalla_que_corresponde(fake):
    hands, log = fake()

    async def run():
        await hands.start()
        await hands.click(2020, 100)
        await hands.close()

    asyncio.run(run())

    sent = [o for o in orders(log) if o["op"] != "start"]
    assert sent == [
        {"op": "motion", "stream": 52, "x": 100.0, "y": 100.0},
        {"op": "button", "button": 272, "down": True},
        {"op": "button", "button": 272, "down": False},
    ]


def test_un_atajo_aprieta_en_orden_y_suelta_al_revés(fake):
    hands, log = fake()

    async def run():
        await hands.start()
        await hands.hotkey(["ctrl", "c"])
        await hands.close()

    asyncio.run(run())

    keys = [(o["keysym"], o["down"]) for o in orders(log) if o["op"] == "keysym"]
    assert keys == [(0xFFE3, True), (ord("c"), True), (ord("c"), False), (0xFFE3, False)]


def test_si_la_persona_no_acepta_el_permiso_lo_dice(fake):
    hands, _ = fake("declined")

    with pytest.raises(HandsUnavailable, match="no se aceptó el permiso del sistema"):
        asyncio.run(hands.start())


def test_si_el_permiso_se_dio_sin_control_dice_qué_prender(fake):
    # GNOME 50: "Permitir la interacción remota" arranca apagado; aceptado así,
    # se comparte la pantalla pero el portal rechaza mover el puntero.
    hands, _ = fake("no_control")

    with pytest.raises(HandsUnavailable, match="Permitir la interacción remota"):
        asyncio.run(hands.start())


def test_si_el_ayudante_se_cae_a_mitad_de_un_clic_no_se_cuelga(fake):
    hands, _ = fake("die")

    async def run():
        await hands.start()
        await hands.click(100, 500)

    with pytest.raises(HandsUnavailable, match="se cerró"):
        asyncio.run(asyncio.wait_for(run(), timeout=15))


def test_un_cuadro_de_las_pantallas(fake):
    hands, _ = fake()

    async def run():
        await hands.start()
        shots = await hands.frame(1280)
        await hands.close()
        return shots

    shots = asyncio.run(run())

    assert shots == [{"x": 0, "y": 359, "w": 1920, "h": 1080, "jpeg_b64": "QUJD"}]


def test_si_una_tecla_falla_a_mitad_suelta_las_que_apretó(fake):
    # Revisión final: Ctrl quedaba apretado en el compositor si la C fallaba.
    hands, log = fake("refuse_c")

    async def run():
        await hands.start()
        try:
            await hands.hotkey(["ctrl", "c"])
        finally:
            await hands.close()

    with pytest.raises(HandsUnavailable):
        asyncio.run(run())

    keys = [(o["keysym"], o["down"]) for o in orders(log) if o["op"] == "keysym"]
    assert keys[-1] == (0xFFE3, False)


# 17/12, en el escritorio del autor: un cuadro real no entraba en los 64 KB por línea de asyncio y `frame()`
# fallaba siempre con «Separator is not found, and chunk exceed the limit».
def test_un_cuadro_del_tamaño_de_una_pantalla_real(fake):
    hands, _ = fake("big")

    async def run():
        await hands.start()
        shots = await hands.frame(1280)
        await hands.close()
        return shots

    shots = asyncio.run(run())

    assert len(shots[0]["jpeg_b64"]) == 400_000


def test_las_manos_abren_el_portal_sin_transmitir(fake):
    hands, log = fake()

    async def run():
        await hands.start()
        await hands.close()

    asyncio.run(run())

    assert orders(log)[0] == {"op": "start", "stream": False}


# /optimus 17/12: si una orden vencía, su respuesta tardía quedaba en el pipe y la siguiente la leía como suya;
# desde ahí cada respuesta corría un lugar (un clic que falló salía como hecho).
def test_una_respuesta_tardia_no_se_la_lleva_la_orden_siguiente(fake, monkeypatch):
    import daimon_host.linux_hands as linux_hands

    monkeypatch.setattr(linux_hands, "ORDER_TIMEOUT_S", 0.2)
    hands, _ = fake("late")

    async def run():
        await hands.start()
        with pytest.raises(HandsUnavailable, match="no contestó"):
            await hands.scroll(-120)
        await asyncio.sleep(0.5)
        await hands.scroll(-120)
        await hands.close()

    asyncio.run(asyncio.wait_for(run(), timeout=15))
