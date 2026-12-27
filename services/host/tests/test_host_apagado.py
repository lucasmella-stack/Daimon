"""El host se apaga aunque haya un canal de eventos abierto.

19/12: al reiniciar con una sesión de Hablationx abierta en la pantallita, el host viejo cerró el puerto pero
no terminó nunca: uvicorn esperaba sin tope a que se cerrara el canal SSE, y el nuevo no podía levantar
porque el viejo seguía con la carpeta de datos tomada. Reproducido: sin tope, vivo a los 12 s; con tope, se va.
"""

from __future__ import annotations

import os
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

SCRIPT = """
import asyncio, sys
import uvicorn
from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from daimon_host.server import server_config

app = FastAPI()

@app.get("/events")
async def events():
    async def stream():
        while True:
            yield "data: {}\\n\\n"
            await asyncio.sleep(0.5)
    return StreamingResponse(stream(), media_type="text/event-stream")

async def both():
    port, other = int(sys.argv[1]), int(sys.argv[2])
    main = uvicorn.Server(server_config(app, host="127.0.0.1", port=port, log_level="warning"))
    door = uvicorn.Server(server_config(FastAPI(), host="127.0.0.1", port=other, log_level="warning", lifespan="off"))
    await asyncio.gather(main.serve(), door.serve())

asyncio.run(both())
"""


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _wait_listening(port: int, timeout: float = 20.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        with socket.socket() as sock:
            if sock.connect_ex(("127.0.0.1", port)) == 0:
                return
        time.sleep(0.1)
    raise AssertionError(f"el servidor de prueba no levantó en :{port}")


def test_con_un_canal_de_eventos_abierto_el_host_igual_se_apaga():
    port, other = _free_port(), _free_port()
    host_root = Path(__file__).resolve().parents[1]
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(filter(None, [str(host_root), env.get("PYTHONPATH")]))
    server = subprocess.Popen(
        [sys.executable, "-c", SCRIPT, str(port), str(other)],
        cwd=host_root,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        _wait_listening(port)
        viewer = socket.create_connection(("127.0.0.1", port))
        viewer.sendall(b"GET /events HTTP/1.1\r\nHost: x\r\n\r\n")
        assert viewer.recv(64), "el canal no empezó a mandar"
        started = time.monotonic()
        server.send_signal(signal.SIGTERM)
        try:
            server.wait(timeout=15)
        except subprocess.TimeoutExpired:
            raise AssertionError("con el canal abierto el host no terminó en 15 s") from None
        assert time.monotonic() - started < 15
        viewer.close()
    finally:
        if server.poll() is None:
            server.kill()
            server.wait()
