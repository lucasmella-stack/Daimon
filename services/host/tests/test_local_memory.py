"""La copia local de misMEM: contesta primero, y el servidor queda de respaldo.

El motor de mentira es un servidor HTTP en Python con la forma de `mismem-http`: lo que se prueba acá
es cómo lo prende y lo usa Daimon. La copia en sí se prueba en el repo de misMEM.
"""

from __future__ import annotations

import json
import os
import signal
import stat
import subprocess
import sys
import threading
import time
import urllib.error
from pathlib import Path

import pytest

from daimon_host import local_memory
from daimon_host.mcp_http import McpHttpClient
from daimon_host.mismem_client import MisMemClient

_ENGINE = """
import json, os, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
import base64
want = "Basic " + base64.b64encode(f"{os.environ['MISMEM_AUTH_USER']}:{os.environ['MISMEM_AUTH_PASS']}".encode()).decode()
home = os.path.dirname(os.environ["MISMEM_DB"])
json.dump(dict(os.environ), open(home + "/env.json", "w"))
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def answer(self, payload):
        if self.headers.get("Authorization") != want:
            self.send_response(401); self.end_headers(); return
        body = json.dumps(payload).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        self.answer({"enabled": True, "ready": os.path.exists(home + "/ready"), "semantic": os.path.exists(home + "/semantic"), "pending": 2, "last_error": "HTTP 401"})
    def do_POST(self):
        call = json.loads(self.rfile.read(int(self.headers["Content-Length"])))["params"]
        open(home + "/calls", "a").write(call["name"] + "\\n")
        if os.path.exists(home + "/broken"):
            return self.answer({"jsonrpc": "2.0", "id": 1, "error": {"code": -32603, "message": "roto"}})
        text = json.dumps({"hits": [{"text": "de la copia"}]})
        self.answer({"jsonrpc": "2.0", "id": 1, "result": {"content": [{"type": "text", "text": text}]}})
HTTPServer(("127.0.0.1", int(os.environ["MISMEM_HTTP_PORT"])), H).serve_forever()
"""


@pytest.fixture
def engine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    dist = tmp_path / "engine" / "dist"
    (dist / "sync").mkdir(parents=True)
    (dist / "sync" / "worker.js").touch()
    (dist / "server-http.js").write_text(_ENGINE, encoding="utf-8")
    monkeypatch.setenv("DAIMON_MISMEM_ENGINE", str(tmp_path / "engine"))
    monkeypatch.setenv("DAIMON_DATA_DIR", str(tmp_path / "datos"))
    monkeypatch.setenv("DEEPSEEK_API_KEY", "no-es-suya")
    monkeypatch.setattr(local_memory.shutil, "which", lambda _name: sys.executable)
    monkeypatch.setattr(local_memory, "_READY_EVERY_S", 0.0)
    return tmp_path / "datos" / "mismem"


@pytest.fixture
def client(engine: Path):
    memory = MisMemClient(url="https://mem.invalid/mcp", auth="Basic servidor", timeout=2)
    memory.server_calls = []

    def server(method: str, params: dict) -> dict:
        memory.server_calls.append(params["name"])
        text = json.dumps({"hits": [{"text": "del servidor"}]})
        return {"result": {"content": [{"type": "text", "text": text}]}}

    memory._rpc = server
    assert memory.start_local()
    yield memory
    memory.local.stop()


def _only_local(offline):
    real = McpHttpClient.rpc

    def rpc(self, method: str, params: dict) -> dict:
        return (real if self.url.startswith("http://127.0.0.1") else offline)(self, method, params)

    return rpc


def _until(condition) -> bool:
    limit = time.monotonic() + 5
    while time.monotonic() < limit:
        if condition():
            return True
        time.sleep(0.05)
    return False


def _answers(client: MisMemClient) -> bool:
    try:
        return bool(client.local.sync_status())
    except OSError:
        return False


def _finish_first_copy(engine: Path, client: MisMemClient, *, semantic: bool = True) -> None:
    (engine / "ready").touch()
    if semantic:
        (engine / "semantic").touch()
    assert _until(lambda: client.local.ready() and client.local.semantic is semantic)


def test_searches_the_server_until_the_first_copy_is_done_and_then_the_copy(engine: Path, client) -> None:
    assert _until(lambda: _answers(client))  # ya prendida, pero a medio copiar
    assert client.recall("precio") == ["del servidor"]
    _finish_first_copy(engine, client)
    assert client.recall("precio") == ["de la copia"]
    assert client.server_calls == ["recall"]
    # Que haya memoria no tapa que algo quedó sin subir.
    assert client.healthcheck(force=True)
    assert client.status() == {
        "configured": True,
        "reachable": True,
        "last_error": "HTTP 401",
        "local": True,
        "unsent": 2,
        "copy_error": "HTTP 401",
    }


def test_a_copy_that_cannot_start_says_why(engine: Path, client: MisMemClient) -> None:
    """25/12: no bajaba nada y el estado sólo decía que el servidor andaba bien."""
    assert _until(lambda: _answers(client))
    client.healthcheck(force=True)
    status = client.status()
    assert (status["local"], status["copy_error"]) == (False, "HTTP 401")


def test_an_error_of_the_copy_goes_to_the_server(engine: Path, client: MisMemClient) -> None:
    _finish_first_copy(engine, client)
    (engine / "broken").touch()
    assert client.recall("precio") == ["del servidor"]


def test_a_copy_that_stops_answering_is_not_reported_as_memory(engine: Path, client: MisMemClient) -> None:
    _finish_first_copy(engine, client)
    client.local.stop()
    client.local._process.wait(5)
    del client._rpc
    client._url_override = "http://127.0.0.1:9/mcp"
    assert not client.healthcheck(force=True)
    assert client.status()["reachable"] is False


def test_while_the_copy_only_knows_words_the_server_goes_first_and_the_copy_covers_for_it(
    engine: Path, client: MisMemClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _finish_first_copy(engine, client, semantic=False)
    assert client.recall("precio") == ["del servidor"]

    tries = []

    def offline(self, method: str, params: dict) -> dict:
        tries.append(method)
        raise urllib.error.URLError("sin red")

    del client._rpc  # el de verdad, que es el que anota la falla
    monkeypatch.setattr("daimon_host.mismem_client.McpHttpClient.rpc", _only_local(offline))
    assert client.recall("precio") == ["de la copia"]
    # En un túnel no se espera al servidor en cada pregunta.
    assert client.recall("precio") == ["de la copia"]
    assert len(tries) == 1


def test_what_is_said_is_saved_in_this_computer_even_before_the_first_copy(engine: Path, client) -> None:
    assert _until(lambda: _answers(client))
    client.remember("título", "contenido")
    assert (engine / "calls").read_text().split() == ["mem_save"]
    assert client.server_calls == []


def test_if_the_copy_dies_the_server_answers_and_the_copy_comes_back(
    engine: Path, client, monkeypatch: pytest.MonkeyPatch
) -> None:
    _finish_first_copy(engine, client)
    client.local.stop()
    client.local._process.wait(5)
    assert client.recall("precio") == ["del servidor"]
    assert not client.local.alive  # recién prendida: no entra en un bucle de reinicios
    monkeypatch.setattr(local_memory, "_RESTART_EVERY_S", 0.0)
    # Desde un hilo que termina, como cualquier pedido: el motor no puede irse con él.
    request = threading.Thread(target=client.recall, args=("precio",))
    request.start()
    request.join()
    assert _until(client.local.ready)
    time.sleep(0.3)
    assert client.local.alive
    assert client.recall("precio") == ["de la copia"]


def test_the_engine_gets_only_what_it_needs_and_nobody_else_can_ask(engine: Path, client) -> None:
    _finish_first_copy(engine, client)
    env = json.loads((engine / "env.json").read_text())
    assert "DEEPSEEK_API_KEY" not in env
    assert (env["MISMEM_SYNC_URL"], env["MISMEM_SYNC_AUTH_HEADER"]) == ("https://mem.invalid/mcp", "Basic servidor")
    assert env["MISMEM_HTTP_HOST"] == "127.0.0.1"
    client.local.auth = "Basic otra"
    with pytest.raises(OSError, match="401"):
        client.local.sync_status()
    if os.name == "posix":
        assert stat.S_IMODE(engine.stat().st_mode) == 0o700


@pytest.mark.skipif(sys.platform != "linux", reason="sólo en Linux")
def test_if_the_host_is_killed_the_engine_goes_with_it(engine: Path) -> None:
    code = (
        "import shutil, sys, time; shutil.which = lambda _name: sys.executable\n"
        "from daimon_host.local_memory import LocalMemory\n"
        "m = LocalMemory('https://mem.invalid/mcp', 'Basic x'); m.start(); print(m._process.pid, flush=True); time.sleep(30)"
    )
    host = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True)
    pid = int(host.stdout.readline())
    assert Path(f"/proc/{pid}").exists()
    host.send_signal(signal.SIGKILL)
    host.wait(5)
    assert _until(lambda: not Path(f"/proc/{pid}").exists())


def test_each_server_has_its_own_copy(engine: Path) -> None:
    def database(url: str) -> str:
        memory = MisMemClient(url=url, auth="Basic x")
        (engine / "env.json").unlink(missing_ok=True)
        assert memory.start_local()
        assert _until(lambda: _answers(memory))
        memory.local.stop()
        return json.loads((engine / "env.json").read_text())["MISMEM_DB"]

    mine = database("https://mem.invalid/mcp")
    assert database("https://mem.invalid/mcp") == mine
    assert database("https://otra.invalid/mcp") != mine


def test_without_an_engine_that_follows_a_server_everything_stays_as_before(
    engine: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    memory = MisMemClient(url="https://mem.invalid/mcp", auth="Basic x")
    monkeypatch.setenv("DAIMON_LOCAL_MEMORY", "0")
    assert not memory.start_local()
    monkeypatch.delenv("DAIMON_LOCAL_MEMORY")
    (tmp_path / "engine" / "dist" / "sync" / "worker.js").unlink()
    assert not memory.start_local()
    assert memory.local is None
    assert not MisMemClient(url="", auth="").start_local()
