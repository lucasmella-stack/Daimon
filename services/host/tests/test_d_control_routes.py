"""Las rutas del conector D-Control: nunca devuelven el token y la prueba traduce los errores."""

from __future__ import annotations

import stat
from pathlib import Path

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.d_control_client import load_d_control_config
from daimon_host.routes.d_control_routes import build_d_control_router

TOKEN = "tok-SECRETO-123"
URL = "https://dcontrol.example"


def _client(tmp_path: Path, handler=None) -> tuple[TestClient, Path]:
    path = tmp_path / "host.json"
    transport = httpx.MockTransport(handler) if handler else None
    app = FastAPI()
    app.include_router(build_d_control_router(config_path=path, transport=transport))
    return TestClient(app), path


def _save(client: TestClient) -> None:
    assert client.put("/v1/connectors/d-control", json={"url": URL, "token": TOKEN}).status_code == 200


def test_get_unconfigured(tmp_path: Path) -> None:
    client, _ = _client(tmp_path)
    assert client.get("/v1/connectors/d-control").json() == {"configured": False, "url": ""}


def test_put_saves_privately_and_never_echoes_the_token(tmp_path: Path) -> None:
    client, path = _client(tmp_path)
    response = client.put("/v1/connectors/d-control", json={"url": URL + "/", "token": TOKEN})
    assert response.status_code == 200 and TOKEN not in response.text
    assert response.json() == {"configured": True, "url": URL}
    got = client.get("/v1/connectors/d-control")
    assert got.json() == {"configured": True, "url": URL} and TOKEN not in got.text
    stored = path.with_name("d-control-connector.json")
    assert stat.S_IMODE(stored.stat().st_mode) == 0o600
    assert load_d_control_config(path).token == TOKEN


def test_put_without_token_keeps_it_when_the_origin_is_unchanged(tmp_path: Path) -> None:
    client, path = _client(tmp_path)
    _save(client)
    assert client.put("/v1/connectors/d-control", json={"url": URL + "/base"}).status_code == 200
    config = load_d_control_config(path)
    assert config.url == URL + "/base" and config.token == TOKEN


def test_put_without_token_is_refused_when_the_origin_changes(tmp_path: Path) -> None:
    client, path = _client(tmp_path)
    _save(client)
    for other in ("https://otro.example", "https://dcontrol.example:8443", "http://127.0.0.1:3000"):
        response = client.put("/v1/connectors/d-control", json={"url": other})
        assert response.status_code == 400
        assert response.json()["detail"] == "Escribe el token de nuevo al cambiar la URL"
    config = load_d_control_config(path)
    assert config.url == URL and config.token == TOKEN
    # Con token nuevo sí se cambia.
    assert (
        client.put("/v1/connectors/d-control", json={"url": "https://otro.example", "token": "nuevo"}).status_code
        == 200
    )
    assert load_d_control_config(path).token == "nuevo"


def test_put_rejects_bad_input_without_echoing_it(tmp_path: Path) -> None:
    client, _ = _client(tmp_path)
    bad = client.put("/v1/connectors/d-control", json={"url": "http://evil.example", "token": TOKEN})
    assert bad.status_code == 400 and TOKEN not in bad.text and "evil.example" not in bad.text
    assert client.put("/v1/connectors/d-control", json={"url": URL}).status_code == 400


def test_put_malformed_body_does_not_echo_the_token(tmp_path: Path) -> None:
    client, _ = _client(tmp_path)
    for payload in ({"token": TOKEN}, {"url": 123, "token": TOKEN}, {"url": ["x"], "token": TOKEN}):
        bad = client.put("/v1/connectors/d-control", json=payload)
        assert bad.status_code == 400 and TOKEN not in bad.text
        assert isinstance(bad.json()["detail"], str)
    raw = client.put(
        "/v1/connectors/d-control",
        content=f'{{"token": "{TOKEN}", '.encode(),
        headers={"content-type": "application/json"},
    )
    assert raw.status_code == 400 and TOKEN not in raw.text


def test_test_ok_returns_role_and_scopes_without_token(tmp_path: Path) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/healthz":
            return httpx.Response(200, json={"ok": True})
        return httpx.Response(200, json={"username": "daimon", "role": "embed", "scopes": ["read", "propose"]})

    client, _ = _client(tmp_path, handler)
    _save(client)
    response = client.post("/v1/connectors/d-control/test")
    assert response.json() == {"ok": True, "role": "embed", "scopes": ["read", "propose"]}
    assert TOKEN not in response.text
    assert [r.url.path for r in seen] == ["/healthz", "/api/auth/me"]
    assert seen[1].headers["authorization"] == f"Bearer {TOKEN}"
    assert "authorization" not in seen[0].headers


def test_test_maps_errors_to_spanish(tmp_path: Path) -> None:
    def case(handler) -> dict:
        client, _ = _client(tmp_path, handler)
        _save(client)
        response = client.post("/v1/connectors/d-control/test")
        assert response.status_code == 200 and TOKEN not in response.text and URL not in response.text
        return response.json()

    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"boom {URL}", request=request)

    out = case(down)
    assert out["ok"] is False and "No se pudo conectar" in out["error"]
    out = case(lambda r: httpx.Response(200, json={}) if r.url.path == "/healthz" else httpx.Response(401, json={}))
    assert out["ok"] is False and "token" in out["error"]
    out = case(lambda r: httpx.Response(500))
    assert out["ok"] is False and "error" in out
    out = case(lambda r: httpx.Response(302, headers={"Location": "https://evil.example/"}))
    assert out["ok"] is False


def test_test_without_config(tmp_path: Path) -> None:
    client, _ = _client(tmp_path)
    out = client.post("/v1/connectors/d-control/test").json()
    assert out["ok"] is False and "Guarda" in out["error"]


def test_create_app_gates_the_connector_routes_behind_the_api_key(tmp_path: Path, monkeypatch) -> None:
    from daimon_host.backends import StubBackend
    from daimon_host.server import create_app

    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    app = create_app(local_backend=StubBackend(), cloud_backend=StubBackend(), config_path=tmp_path / "host.json")
    remote = TestClient(app)  # peer "testclient": no es loopback
    for method, path in (("get", ""), ("put", ""), ("post", "/test")):
        response = getattr(remote, method)(f"/v1/connectors/d-control{path}")
        assert response.status_code == 401, (method, path)
    ok = remote.get("/v1/connectors/d-control", headers={"X-Daimon-Key": "secret-123"})
    assert ok.status_code == 200
