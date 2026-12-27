"""Los complementos por token: se comprueban antes de guardarse, van cifrados y el token nunca vuelve."""

from __future__ import annotations

import json
import stat
import subprocess
import sys
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.connector_tokens import SERVICES, ConnectorVault
from daimon_host.routes.connector_routes import build_connector_router
from daimon_host.routes.d_control_routes import build_d_control_router

TOKEN = "tok-SECRETO-123"
OK_BODIES = {
    "github": {"login": "octo"},
    "cloudflare": {"success": True, "result": {"id": "abc", "status": "active"}},
    "vercel": {"user": {"username": "lu"}},
    "supabase": [{"id": "p1"}, {"id": "p2"}],
}
IDENTITIES = {"github": "octo", "cloudflare": "token activo", "vercel": "lu", "supabase": "2 proyectos"}


def _fake_services(seen: list[httpx.Request] | None = None, *, status: int = 200, body: object | None = None):
    """Los cuatro servicios en uno: contesta según a qué dirección fija se le pregunta."""
    by_url = {service.check_url: service_id for service_id, service in SERVICES.items()}

    def handler(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request)
        service_id = by_url[str(request.url)]
        if request.headers["authorization"] != f"Bearer {TOKEN}":
            return httpx.Response(401, json={"message": "Bad credentials"})
        return httpx.Response(status, json=OK_BODIES[service_id] if body is None else body)

    return handler


def _client(tmp_path: Path, handler=None) -> tuple[TestClient, Path]:
    path = tmp_path / "host.json"
    app = FastAPI()
    app.include_router(build_d_control_router(config_path=path))
    app.include_router(
        build_connector_router(config_path=path, transport=httpx.MockTransport(handler or _fake_services()))
    )
    return TestClient(app), path


def test_nothing_is_connected_at_first(tmp_path: Path) -> None:
    client, _ = _client(tmp_path)
    body = client.get("/v1/connectors").json()
    assert body["available"] is True and body["locked"] is False
    assert set(body["connectors"]) == {"github", "cloudflare", "vercel", "supabase"}
    assert all(entry == {"connected": False, "connected_at": None} for entry in body["connectors"].values())
    # Leer el estado no crea archivos.
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("service_id", sorted(SERVICES))
def test_connect_checks_the_token_with_its_own_service_and_stores_it_encrypted(tmp_path: Path, service_id: str) -> None:
    seen: list[httpx.Request] = []
    client, path = _client(tmp_path, _fake_services(seen))
    response = client.put(f"/v1/connectors/{service_id}", json={"token": f"  {TOKEN}\n"})
    assert response.status_code == 200 and TOKEN not in response.text
    assert response.json()["connected"] is True and response.json()["identity"] == IDENTITIES[service_id]
    # El token sólo viajó a la dirección fija de ese servicio.
    assert [str(request.url) for request in seen] == [SERVICES[service_id].check_url]

    status = client.get("/v1/connectors")
    assert TOKEN not in status.text
    assert [k for k, v in status.json()["connectors"].items() if v["connected"]] == [service_id]

    stored = path.with_name("connector-tokens.json")
    key = path.with_name("connector-tokens.key")
    assert stat.S_IMODE(stored.stat().st_mode) == 0o600 and stat.S_IMODE(key.stat().st_mode) == 0o600
    assert TOKEN not in stored.read_text(encoding="utf-8")
    assert ConnectorVault(path).token(service_id) == TOKEN


def test_a_rejected_token_is_never_stored(tmp_path: Path) -> None:
    client, path = _client(tmp_path)
    response = client.put("/v1/connectors/github", json={"token": "otro-token-MALO"})
    assert response.status_code == 400
    assert response.json()["detail"] == "GitHub rechazó el token: revisá que esté completo y que no haya vencido."
    assert "otro-token-MALO" not in response.text
    assert not path.with_name("connector-tokens.json").exists()
    assert client.get("/v1/connectors").json()["connectors"]["github"]["connected"] is False


@pytest.mark.parametrize(
    "payload", [{}, {"token": ""}, {"token": "   "}, {"token": 7}, {"token": "x" * 5000}, "no-json"]
)
def test_a_malformed_body_is_refused_without_echoing_it(tmp_path: Path, payload: object) -> None:
    client, _ = _client(tmp_path)
    if isinstance(payload, str):
        response = client.put("/v1/connectors/github", content=payload)
    else:
        response = client.put("/v1/connectors/github", json=payload)
    assert response.status_code == 400 and response.json() == {"detail": "Falta el token, o llegó vacío."}


@pytest.mark.parametrize(
    ("status", "body", "detail"),
    [
        (500, {"message": "boom"}, "GitHub respondió con un error. Probá de nuevo en un rato."),
        (200, {"sin": "login"}, "GitHub respondió algo inesperado."),
        (200, {"login": ""}, "GitHub respondió algo inesperado."),
        (200, {"login": 7}, "GitHub respondió algo inesperado."),
    ],
)
def test_service_failures_are_translated_and_nothing_is_stored(
    tmp_path: Path, status: int, body: object, detail: str
) -> None:
    client, path = _client(tmp_path, _fake_services(status=status, body=body))
    response = client.put("/v1/connectors/github", json={"token": TOKEN})
    assert response.status_code == 400 and response.json()["detail"] == detail
    assert not path.with_name("connector-tokens.json").exists()


def test_an_inactive_cloudflare_token_is_refused(tmp_path: Path) -> None:
    body = {"success": True, "result": {"id": "abc", "status": "disabled"}}
    client, _ = _client(tmp_path, _fake_services(body=body))
    response = client.put("/v1/connectors/cloudflare", json={"token": TOKEN})
    assert response.status_code == 400 and response.json()["detail"] == "Cloudflare respondió algo inesperado."


def test_a_network_failure_does_not_leak_the_token(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"no route with {request.headers['authorization']}")

    client, _ = _client(tmp_path, handler)
    response = client.put("/v1/connectors/vercel", json={"token": TOKEN})
    assert response.status_code == 400
    assert response.json()["detail"] == "No se pudo conectar con Vercel. Revisá la conexión y probá de nuevo."
    assert TOKEN not in response.text and TOKEN not in caplog.text


def test_test_rechecks_the_stored_token(tmp_path: Path) -> None:
    client, _ = _client(tmp_path)
    assert client.post("/v1/connectors/github/test").json() == {
        "ok": False,
        "error": "Ese servicio no está conectado.",
    }
    assert client.put("/v1/connectors/github", json={"token": TOKEN}).status_code == 200
    assert client.post("/v1/connectors/github/test").json() == {"ok": True, "identity": "octo"}


def test_test_reports_a_token_the_service_no_longer_accepts(tmp_path: Path) -> None:
    client, path = _client(tmp_path)
    ConnectorVault(path).put("github", "token-que-vencio")
    answer = client.post("/v1/connectors/github/test")
    assert answer.json() == {
        "ok": False,
        "error": "GitHub rechazó el token: revisá que esté completo y que no haya vencido.",
    }
    assert "token-que-vencio" not in answer.text


def test_disconnect_removes_only_that_token(tmp_path: Path) -> None:
    client, path = _client(tmp_path)
    for service_id in ("github", "vercel"):
        assert client.put(f"/v1/connectors/{service_id}", json={"token": TOKEN}).status_code == 200
    assert client.delete("/v1/connectors/github").json() == {"connected": False}
    connectors = client.get("/v1/connectors").json()["connectors"]
    assert connectors["github"]["connected"] is False and connectors["vercel"]["connected"] is True
    with pytest.raises(KeyError):
        ConnectorVault(path).token("github")
    # Desconectar lo que no estaba conectado no es un error.
    assert client.delete("/v1/connectors/github").status_code == 200


@pytest.mark.parametrize("unknown", ["stripe", "aws", "no-existe", "GitHub"])
def test_only_the_token_services_are_served(tmp_path: Path, unknown: str) -> None:
    client, path = _client(tmp_path)
    assert client.put(f"/v1/connectors/{unknown}", json={"token": TOKEN}).status_code == 404
    assert client.post(f"/v1/connectors/{unknown}/test").status_code == 404
    assert client.delete(f"/v1/connectors/{unknown}").status_code == 404
    assert not path.with_name("connector-tokens.json").exists()


def test_d_control_keeps_its_own_routes(tmp_path: Path) -> None:
    client, path = _client(tmp_path)
    assert client.get("/v1/connectors/d-control").json() == {"configured": False, "url": ""}
    saved = client.put("/v1/connectors/d-control", json={"url": "https://dcontrol.example", "token": TOKEN})
    assert saved.json() == {"configured": True, "url": "https://dcontrol.example"}
    assert not path.with_name("connector-tokens.json").exists()


def test_a_lost_key_locks_the_vault_until_reset(tmp_path: Path) -> None:
    client, path = _client(tmp_path)
    assert client.put("/v1/connectors/github", json={"token": TOKEN}).status_code == 200
    path.with_name("connector-tokens.key").unlink()

    status = client.get("/v1/connectors").json()
    assert status["locked"] is True and status["connectors"]["github"]["connected"] is False
    refused = client.put("/v1/connectors/vercel", json={"token": TOKEN})
    assert refused.status_code == 409 and "empezar de nuevo" in refused.json()["detail"]
    assert client.post("/v1/connectors/github/test").json()["ok"] is False

    assert client.post("/v1/connectors/reset").status_code in (404, 405)
    assert client.delete("/v1/connectors").json() == {"locked": False}
    assert client.get("/v1/connectors").json()["locked"] is False
    assert client.put("/v1/connectors/vercel", json={"token": TOKEN}).status_code == 200


def test_the_token_never_reaches_the_logs(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level("DEBUG")
    client, _ = _client(tmp_path)
    client.put("/v1/connectors/github", json={"token": TOKEN})
    client.post("/v1/connectors/github/test")
    client.delete("/v1/connectors/github")
    assert TOKEN not in caplog.text


_SIN_CRYPTOGRAPHY = """
import json, sys
sys.modules["cryptography"] = None
from pathlib import Path
from fastapi import FastAPI
from fastapi.testclient import TestClient
from daimon_host.routes.connector_routes import build_connector_router

app = FastAPI()
app.include_router(build_connector_router(config_path=Path(sys.argv[1])))
client = TestClient(app)
status = client.get("/v1/connectors")
put = client.put("/v1/connectors/github", json={"token": "x"})
print(json.dumps({"status": status.status_code, "available": status.json()["available"], "put": put.status_code}))
"""


def test_without_cryptography_the_routes_say_so_instead_of_breaking(tmp_path: Path) -> None:
    result = subprocess.run(
        [sys.executable, "-c", _SIN_CRYPTOGRAPHY, str(tmp_path / "host.json")],
        capture_output=True,
        text=True,
        check=True,
        cwd=Path(__file__).resolve().parents[1],
    )
    assert json.loads(result.stdout.strip().splitlines()[-1]) == {"status": 200, "available": False, "put": 503}


def test_a_redirect_is_not_followed_with_the_token(tmp_path: Path) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(302, headers={"location": "https://otro.example/roba"})

    client, _ = _client(tmp_path, handler)
    response = client.put("/v1/connectors/github", json={"token": TOKEN})
    assert response.status_code == 400
    assert [str(request.url) for request in seen] == ["https://api.github.com/user"]


def test_any_other_broken_import_is_a_bug_and_is_not_swallowed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _client(tmp_path)
    monkeypatch.setitem(sys.modules, "daimon_host.mail.vault", None)
    with pytest.raises(ImportError):
        client.get("/v1/connectors")


def test_the_host_serves_the_connector_routes(tmp_path: Path) -> None:
    from daimon_host.backends import StubBackend
    from daimon_host.server import create_app

    app = create_app(local_backend=StubBackend(), cloud_backend=None, config_path=tmp_path / "host.json")
    client = TestClient(app)
    assert client.get("/v1/connectors").json()["available"] is True
    assert client.get("/v1/connectors/d-control").json() == {"configured": False, "url": ""}


@pytest.mark.parametrize("token", ["abc\u200bdef", "tóken", "abc def", "abc\tdef", "abc\x00def"])
def test_a_token_with_characters_no_token_has_is_refused_before_any_request(tmp_path: Path, token: str) -> None:
    seen: list[httpx.Request] = []
    client, path = _client(tmp_path, _fake_services(seen))
    response = client.put("/v1/connectors/github", json={"token": token})
    assert response.status_code == 400
    assert response.json()["detail"].startswith("El token trae espacios o caracteres")
    assert seen == [] and not path.with_name("connector-tokens.json").exists()


def test_every_request_shares_one_vault_so_its_lock_covers_them_all(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import daimon_host.routes.connector_routes as routes

    built: list[object] = []
    real = routes.ConnectorVault

    def counting(config_path: Path | None = None) -> object:
        built.append(vault := real(config_path))
        return vault

    monkeypatch.setattr(routes, "ConnectorVault", counting)
    client, _ = _client(tmp_path)
    client.get("/v1/connectors")
    client.put("/v1/connectors/github", json={"token": TOKEN})
    client.delete("/v1/connectors/github")
    assert len(built) == 1
