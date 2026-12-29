"""El escritorio en vivo de un bot en el teléfono: pase de un solo uso, cookie corta,
la página de noVNC sólo para ver y su websocket de punta a punta."""

from __future__ import annotations

import asyncio
import threading
import time
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from daimon_host.phone.door import PhoneDoor
from daimon_host.phone.screen_door import ScreenDoor, ScreenPasses, screen_from_viewer_url
from daimon_host.phone.store import PhoneStore

VIEWER = "http://127.0.0.1:40347/vnc.html?autoconnect=1&view_only=0&password=clave%20vnc"


class FakeUpstream:
    """El websocket del noVNC de la computadora: guarda lo que le llega y contesta una vez."""

    def __init__(self) -> None:
        self.got: list[bytes | str] = []
        self.subprotocol = "binary"
        self.closed = False
        self._queue: asyncio.Queue[bytes | None] = asyncio.Queue()

    async def send(self, data: bytes | str) -> None:
        self.got.append(data)
        if isinstance(data, bytes) and data.startswith(b"RFB 003.008"):
            await self._queue.put(b"RFB 003.008\n")

    def __aiter__(self):
        return self

    async def __anext__(self) -> bytes:
        item = await self._queue.get()
        if item is None:
            raise StopAsyncIteration
        return item

    async def close(self) -> None:
        self.closed = True


#: Lo que llegó al visor, para ver que nada de afuera de noVNC se pidió.
PEDIDOS: list[str] = []


def _assets(request: httpx.Request) -> httpx.Response:
    assert request.url.host == "127.0.0.1" and request.url.port == 40347
    PEDIDOS.append(request.url.path)
    if request.url.path == "/vnc.html":
        return httpx.Response(200, content=b"<html>noVNC</html>", headers={"content-type": "text/html"})
    return httpx.Response(200, content=b"otra cosa")


@pytest.fixture
def door(tmp_path: Path):
    store = PhoneStore(tmp_path / "phone.db")
    code, _ = store.new_code(now=datetime.now(UTC))
    _, token = store.redeem(code, "Pixel", now=datetime.now(UTC))
    upstream = FakeUpstream()
    pedidos: list[tuple[str, object]] = []

    async def connect(url: str, **kwargs: object) -> FakeUpstream:
        pedidos.append((url, kwargs.get("subprotocols")))
        return upstream

    screen = ScreenDoor(ScreenPasses(), transport=httpx.MockTransport(_assets), connect=connect)
    vistos: list[str] = []

    def viewer(bot_id: str) -> str:
        vistos.append(bot_id)
        if bot_id != "bot_1":
            raise ValueError("La computadora no está encendida.")
        return VIEWER

    app = PhoneDoor(FastAPI(), store, screen=screen, viewer=viewer)
    client = TestClient(app, base_url="http://100.64.0.10:8195")
    return client, {"Authorization": f"Bearer {token}"}, upstream, pedidos, vistos


def _open(client: TestClient, auth: dict[str, str]) -> httpx.Response:
    pase = client.post("/v1/phone/screen-pass", json={"bot": "bot_1"}, headers=auth).json()["path"]
    return client.get(pase, follow_redirects=False)


def test_el_pase_abre_la_pagina_solo_para_ver_con_el_websocket_por_la_puerta(door) -> None:
    client, auth, _, _, vistos = door
    res = _open(client, auth)
    assert res.status_code == 303
    location = res.headers["location"]
    assert location.startswith("/pantalla/vnc.html?")
    assert "view_only=1" in location and "view_only=0" not in location
    assert "path=pantalla/websockify" in location
    assert "password=clave%20vnc" in location
    assert "HttpOnly" in res.headers["set-cookie"] and "SameSite=Strict" in res.headers["set-cookie"]
    assert vistos == ["bot_1"]
    page = client.get("/pantalla/vnc.html")
    assert page.status_code == 200 and page.content == b"<html>noVNC</html>"


def test_el_pase_se_usa_una_sola_vez_y_sin_llave_no_hay_pase(door) -> None:
    client, auth, *_ = door
    pase = client.post("/v1/phone/screen-pass", json={"bot": "bot_1"}, headers=auth).json()["path"]
    assert client.get(pase, follow_redirects=False).status_code == 303
    assert client.get(pase, follow_redirects=False).status_code == 403
    assert client.post("/v1/phone/screen-pass", json={"bot": "bot_1"}).status_code == 401


def test_una_computadora_apagada_lo_dice(door) -> None:
    client, auth, *_ = door
    res = client.post("/v1/phone/screen-pass", json={"bot": "bot_2"}, headers=auth)
    assert res.status_code == 409
    assert "no está encendida" in res.json()["detail"]


def test_sin_cookie_no_hay_pagina_ni_se_sale_de_la_carpeta_ni_se_escribe(door) -> None:
    client, auth, *_ = door
    assert TestClient(client.app, base_url="http://100.64.0.10:8195").get("/pantalla/vnc.html").status_code == 401
    _open(client, auth)
    PEDIDOS.clear()
    assert client.get("/pantalla/%2E%2E/etc/passwd").status_code == 404
    assert PEDIDOS == []
    assert client.post("/pantalla/vnc.html").status_code == 405


def test_el_websocket_va_y_vuelve_con_el_visor_sin_teclado_ni_mouse(door) -> None:
    client, auth, upstream, pedidos, _ = door
    _open(client, auth)
    # El navegador manda la cookie en el saludo del websocket; el cliente de prueba no: va a mano.
    cookie = {"cookie": f"daimon_pantalla={client.cookies['daimon_pantalla']}"}
    hello = b"RFB 003.008\n"
    key = bytes([4, 1, 0, 0, 0, 0, 0, 0x61])
    with client.websocket_connect("/pantalla/websockify", subprotocols=["binary"], headers=cookie) as ws:
        ws.send_bytes(hello)
        assert ws.receive_bytes() == b"RFB 003.008\n"
        ws.send_bytes(bytes([2]) + b"R" * 16 + bytes([1]))  # seguridad, respuesta y ClientInit
        ws.send_bytes(key)  # una tecla: no tiene que llegar
        ws.send_bytes(bytes([3, 0, 0, 0, 0, 0, 5, 0, 2, 208]))  # pedir la imagen: sí
        ws.send_bytes(bytes([5, 1, 0, 10, 0, 20]))  # el mouse: no
        ws.send_bytes(bytes([3, 1, 0, 0, 0, 0, 5, 0, 2, 208]))  # para saber que lo anterior ya pasó
        for _ in range(50):
            if upstream.got and upstream.got[-1][:2] == bytes([3, 1]):
                break
            time.sleep(0.02)
    assert pedidos == [("ws://127.0.0.1:40347/websockify", ["binary"])]
    sent = b"".join(upstream.got)
    assert sent.startswith(hello)
    assert key not in sent and bytes([5, 1, 0, 10, 0, 20]) not in sent
    assert bytes([3, 0, 0, 0, 0, 0, 5, 0, 2, 208]) in sent


def test_con_el_control_tomado_el_teclado_llega_y_un_pase_viejo_no(door) -> None:
    """El control es del pase que se pidió con él tomado, y mientras se tenga (23/12)."""
    client, auth, upstream, *_ = door
    mando = [False]
    client.app.screen.controls = lambda bot: bot == "bot_1" and mando[0]
    key = bytes([4, 1, 0, 0, 0, 0, 0, 0x61])

    def teclea(fin: int) -> bool:
        upstream.got.clear()
        upstream._queue = asyncio.Queue()  # cada conexión de prueba corre en su propio bucle
        cookie = {"cookie": f"daimon_pantalla={client.cookies['daimon_pantalla']}"}
        with client.websocket_connect("/pantalla/websockify", subprotocols=["binary"], headers=cookie) as ws:
            ws.send_bytes(b"RFB 003.008\n" + bytes([2]) + b"R" * 16 + bytes([1]) + key)
            marca = bytes([3, 1, 0, fin, 0, 0, 5, 0, 2, 208])
            ws.send_bytes(marca)
            for _ in range(50):
                if marca in b"".join(upstream.got):
                    break
                time.sleep(0.02)
        assert marca in b"".join(upstream.got)
        return key in b"".join(upstream.got)

    assert "view_only=1" in _open(client, auth).headers["location"]
    mando[0] = True
    assert teclea(1) is False  # el pase es de antes de tomarlo
    assert "view_only=0" in _open(client, auth).headers["location"]
    assert teclea(2) is True
    mando[0] = False
    assert teclea(3) is False


def test_si_el_servidor_corta_mientras_se_cierra_igual_se_suelta_el_visor(
    door, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Visto en una máquina cargada (29/12): la cancelación llegaba durante la limpieza y el visor quedaba abierto."""
    client, auth, upstream, *_ = door
    soltando = threading.Event()

    async def tarda_en_soltar(_: FakeUpstream) -> bytes:
        try:
            await asyncio.Event().wait()
        finally:
            soltando.set()
            await asyncio.sleep(0.2)
        raise AssertionError("nunca llega nada")

    monkeypatch.setattr(FakeUpstream, "__anext__", tarda_en_soltar)
    _open(client, auth)
    cookie = {"cookie": f"daimon_pantalla={client.cookies['daimon_pantalla']}"}
    with client.websocket_connect("/pantalla/websockify", subprotocols=["binary"], headers=cookie) as ws:
        ws.close()
        assert soltando.wait(5)
    assert upstream.closed


def test_el_websocket_sin_cookie_se_cierra(door) -> None:
    client, *_ = door
    ajeno = TestClient(client.app, base_url="http://100.64.0.10:8195")
    with pytest.raises(WebSocketDisconnect) as closed, ajeno.websocket_connect("/pantalla/websockify") as ws:
        ws.send_bytes(b"x")
        ws.receive_bytes()
    # 1008: rechazado por la puerta, no un cierre normal del visor.
    assert closed.value.code == 1008


def test_el_visor_tiene_que_ser_local() -> None:
    assert screen_from_viewer_url("b", VIEWER).upstream == "http://127.0.0.1:40347"
    assert screen_from_viewer_url("b", VIEWER).password == "clave vnc"
    with pytest.raises(ValueError):
        screen_from_viewer_url("b", "http://10.0.0.5:5900/vnc.html?password=x")
