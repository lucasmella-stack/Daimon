"""El servidor de voz sólo escucha en la máquina y, con clave configurada, la pide.

Hallazgo del 5/11/2026: escuchaba en 0.0.0.0:7869 y `POST /v1/voices/import` escribía
voice-packs/<id>/ sin clave, y aceptaba un POST text/plain (sin preflight de CORS) desde
cualquier página web.
"""

from __future__ import annotations

import http.client
import importlib
import json
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from scripts import local_voice_server as server

KEY = "clave-de-prueba"
IMPORT_BODY = json.dumps({"id": "intrusa", "label": "x", "reference_audio_base64": "UklGRg=="})


@pytest.fixture
def running(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(server, "VOICE_PACKS_DIR", tmp_path / "packs")
    monkeypatch.setattr(server, "HOST_ENV_FILE", tmp_path / "host.env")
    monkeypatch.setenv("DAIMON_API_KEY", KEY)
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.VoiceServerHandler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield httpd.server_address[1], tmp_path / "packs"
    httpd.shutdown()
    httpd.server_close()


def _request(port: int, method: str, path: str, body: str | None = None, **headers: str) -> int:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    conn.request(method, path, body=body, headers={k.replace("_", "-"): v for k, v in headers.items()})
    status = conn.getresponse().status
    conn.close()
    return status


def test_by_default_it_listens_only_on_this_machine(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DAIMON_VOICE_HOST", raising=False)
    assert importlib.reload(server).HOST == "127.0.0.1"


def test_a_web_page_cannot_write_a_voice_without_the_key(running) -> None:
    port, packs = running
    status = _request(port, "POST", "/v1/voices/import", IMPORT_BODY,
                      Content_Type="application/json", Origin="https://ajena.example")
    assert status == 401 and not (packs / "intrusa").exists()


def test_with_the_key_a_voice_is_imported(running) -> None:
    port, packs = running
    status = _request(port, "POST", "/v1/voices/import", IMPORT_BODY,
                      Content_Type="application/json", Origin="https://ajena.example", X_Daimon_Key=KEY)
    assert status == 200 and (packs / "intrusa" / "manifest.json").is_file()


def test_the_desktop_app_and_local_tools_need_no_key(running) -> None:
    port, _ = running
    assert _request(port, "POST", "/v1/voices/import", IMPORT_BODY,
                    Content_Type="application/json", Origin="tauri://localhost") == 200
    assert _request(port, "GET", "/v1/voices") == 200  # curl, el host, los scripts de voz


def test_a_foreign_domain_pointed_at_this_machine_needs_the_key(running) -> None:
    port, _ = running
    assert _request(port, "GET", "/v1/voices", Host="ajena.example:7869") == 401


def test_a_post_that_is_not_json_is_refused_even_without_a_key(
    running, monkeypatch: pytest.MonkeyPatch
) -> None:
    port, packs = running
    monkeypatch.delenv("DAIMON_API_KEY")
    status = _request(port, "POST", "/v1/voices/import", IMPORT_BODY, Content_Type="text/plain")
    assert status == 415 and not (packs / "intrusa").exists()


def test_health_stays_open(running) -> None:
    port, _ = running
    assert _request(port, "GET", "/v1/health", Origin="https://ajena.example") == 200


@pytest.mark.parametrize(
    ("peer", "host", "origin", "supplied", "allowed"),
    [
        ("100.64.0.2", "pc.tailnet.ts.net:7869", "http://pc.tailnet.ts.net", None, False),
        ("100.64.0.2", "pc.tailnet.ts.net:7869", "http://pc.tailnet.ts.net", KEY, True),
        ("127.0.0.1", "127.0.0.1:7869", "http://pc.tailnet.ts.net", None, False),
        ("127.0.0.1", "127.0.0.1:7869", "http://localhost:5273", None, True),
        ("127.0.0.1", None, None, "otra", True),
    ],
    ids=["tailnet-sin-clave", "tailnet-con-clave", "loopback-con-origen-tailnet", "loopback-de-casa", "curl-local"],
)
def test_the_same_contract_as_the_host(peer, host, origin, supplied, allowed) -> None:
    assert server._request_allowed(peer=peer, host=host, origin=origin, supplied=supplied, key=KEY) is allowed


def test_without_a_key_configured_auth_is_off_like_the_host() -> None:
    assert server._request_allowed(peer="100.64.0.2", host="pc", origin="https://x", supplied=None, key="")


def test_the_key_comes_from_the_host_env_file_when_the_environment_has_none(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("DAIMON_API_KEY", raising=False)
    env = tmp_path / ".env"
    env.write_text('# comentario\nDAIMON_HOST_BIND=127.0.0.1\nDAIMON_API_KEY="de-archivo"\n', encoding="utf-8")
    assert server.configured_api_key(env) == "de-archivo"
    assert server.configured_api_key(tmp_path / "no-existe") == ""
    monkeypatch.setenv("DAIMON_API_KEY", "del-entorno")
    assert server.configured_api_key(env) == "del-entorno"
