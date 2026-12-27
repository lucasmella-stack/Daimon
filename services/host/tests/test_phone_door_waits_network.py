"""El host arranca aunque la dirección de la puerta del teléfono todavía no exista.

26/12: la puerta escucha en la IP de Tailscale. Al iniciar sesión antes de que Tailscale conecte (o sin wifi),
uvicorn no podía abrirla, salía con SystemExit y se llevaba puesto el host entero, que nadie vuelve a levantar.
"""

from __future__ import annotations

import asyncio
import errno
import socket

import pytest

from daimon_host.phone import startup


class FakeServer:
    """Un servidor que corre hasta que lo sueltan."""

    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.release = asyncio.Event()

    async def serve(self) -> None:
        self.started.set()
        await self.release.wait()


# TEST-NET-1 (RFC 5737): ninguna máquina la tiene puesta.
MISSING_ADDRESS = "192.0.2.1"


def test_una_direccion_que_no_esta_se_reconoce():
    assert startup.address_available("127.0.0.1")
    assert startup.address_available("0.0.0.0")
    assert not startup.address_available(MISSING_ADDRESS)


def test_otro_error_de_red_no_se_confunde_con_esperar(monkeypatch):
    def broken(*_args, **_kwargs):
        raise OSError(errno.EACCES, "sin permiso")

    monkeypatch.setattr(socket.socket, "bind", broken)
    # La puerta se intenta abrir y el error se ve, en vez de esperar para siempre en silencio.
    assert startup.address_available("127.0.0.1")


def test_el_host_atiende_mientras_la_puerta_espera_y_despues_la_abre(monkeypatch):
    available = False
    monkeypatch.setattr(startup, "address_available", lambda _host: available)

    async def scenario() -> None:
        nonlocal available
        main, door = FakeServer(), FakeServer()
        running = asyncio.create_task(startup.serve_with_door(main, door, MISSING_ADDRESS, retry_s=0.01))
        await asyncio.wait_for(main.started.wait(), 2)
        await asyncio.sleep(0.05)
        assert not door.started.is_set()
        available = True
        await asyncio.wait_for(door.started.wait(), 2)
        main.release.set()
        door.release.set()
        await asyncio.wait_for(running, 2)

    asyncio.run(scenario())


def test_apagar_el_host_no_se_queda_esperando_la_red(monkeypatch):
    monkeypatch.setattr(startup, "address_available", lambda _host: False)

    async def scenario() -> None:
        main, door = FakeServer(), FakeServer()
        running = asyncio.create_task(startup.serve_with_door(main, door, MISSING_ADDRESS, retry_s=0.01))
        await asyncio.wait_for(main.started.wait(), 2)
        main.release.set()
        await asyncio.wait_for(running, 2)
        assert not door.started.is_set()

    asyncio.run(scenario())


def test_con_la_puerta_abierta_se_espera_a_que_cierre(monkeypatch):
    monkeypatch.setattr(startup, "address_available", lambda _host: True)

    async def scenario() -> None:
        main, door = FakeServer(), FakeServer()
        running = asyncio.create_task(startup.serve_with_door(main, door, "127.0.0.1", retry_s=0.01))
        await asyncio.wait_for(door.started.wait(), 2)
        main.release.set()
        await asyncio.sleep(0.05)
        assert not running.done()
        door.release.set()
        await asyncio.wait_for(running, 2)

    asyncio.run(scenario())


def test_si_la_puerta_falla_por_otra_cosa_el_error_llega(monkeypatch):
    monkeypatch.setattr(startup, "address_available", lambda _host: True)

    class Broken(FakeServer):
        async def serve(self) -> None:
            raise RuntimeError("puerto ocupado")

    async def scenario() -> None:
        with pytest.raises(RuntimeError, match="puerto ocupado"):
            await asyncio.wait_for(startup.serve_with_door(FakeServer(), Broken(), "127.0.0.1", retry_s=0.01), 2)

    asyncio.run(scenario())
