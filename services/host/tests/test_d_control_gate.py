"""La puerta a D-Control: pone el token, deja pasar sólo lectura y proponer, y no filtra nada."""

from __future__ import annotations

import logging
import stat
from collections.abc import Callable

import httpx
import pytest
from fastapi.testclient import TestClient

from daimon_host.d_control_client import DControlConfig, load_d_control_config, save_d_control_config
from daimon_host.d_control_gate import DEFAULT_PORT, MAX_BODY_BYTES, build_d_control_gate, d_control_port
from daimon_host.origins import ALLOWED_ORIGINS

PORT = 8184
OWN = f"http://127.0.0.1:{PORT}"
TOKEN = "tok-SECRETO-123"
UPSTREAM = "https://dcontrol.example"
UPSTREAM_CSP = "default-src 'self'; frame-ancestors 'self' https://otro.example; img-src 'self'"
DAIMON = "http://localhost:5173"
JSON = {"Content-Type": "application/json"}


def _gate(handler: Callable[[httpx.Request], httpx.Response], config: DControlConfig | None = None) -> TestClient:
    cfg = config if config is not None else DControlConfig(UPSTREAM, TOKEN)
    app = build_d_control_gate(lambda: cfg, port=PORT, transport=httpx.MockTransport(handler))
    return TestClient(app, base_url=OWN)


def _ok(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={"ok": True})


def _recorder() -> tuple[list[httpx.Request], Callable[[httpx.Request], httpx.Response]]:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"ok": True})

    return seen, handler


@pytest.mark.parametrize(
    "path",
    ["/", "/projects", "/api/projects", "/api/auth/me", "/api/proposals", "/api/proposals/abc", "/_next/x.js"],
)
def test_reads_pass_with_the_token(path: str) -> None:
    seen, handler = _recorder()
    response = _gate(handler).get(path)
    assert response.status_code == 200
    assert str(seen[0].url) == f"{UPSTREAM}{path}"
    assert seen[0].headers["authorization"] == f"Bearer {TOKEN}"


def test_head_passes_and_query_is_kept() -> None:
    seen, handler = _recorder()
    assert _gate(handler).head("/api/status?theme=dark&x=1").status_code == 200
    assert seen[0].method == "HEAD"
    assert str(seen[0].url) == f"{UPSTREAM}/api/status?theme=dark&x=1"


@pytest.mark.parametrize(
    "path",
    [
        "/api/auth/login",
        "/api/auth/totp",
        "/api/auth/totp/verify",
        "/api/auth/logout",
        "/api/auth/Login",
        "/api/auth/%6Cogin",
        "/mcp",
        "/mcp/x",
        "/api/agent/run",
        "/api/agent",
        "/api/ops/restart",
        "/api//ops/restart",
        "/api/./ops/x",
        "/api/x/../ops/x",
        "/api/x/..%2fops/x",
        "/api/ops%2Fx",
        "/api\\ops\\x",
        "/api/agent;x=1/run",
    ],
)
def test_forbidden_paths_are_blocked_even_by_get(path: str) -> None:
    seen, handler = _recorder()
    response = _gate(handler).get(path)
    assert response.status_code == 403
    assert response.json() == {"message": "No permitido desde Daimon"}
    assert seen == []


def test_propose_is_allowed_with_origin_and_body() -> None:
    seen, handler = _recorder()
    response = _gate(handler).post("/api/proposals", content=b'{"a":1}', headers={**JSON, "Origin": OWN})
    assert response.status_code == 200
    assert seen[0].method == "POST"
    assert seen[0].content == b'{"a":1}'
    assert seen[0].headers["authorization"] == f"Bearer {TOKEN}"
    assert seen[0].headers["content-type"] == "application/json"


def test_propose_is_allowed_from_the_daimon_shell_origin() -> None:
    seen, handler = _recorder()
    response = _gate(handler).post("/api/proposals", content=b"{}", headers={**JSON, "Origin": DAIMON})
    assert response.status_code == 200
    assert "origin" not in seen[0].headers


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/api/proposals/abc/approve"),
        ("POST", "/api/proposals/abc/reject"),
        ("POST", "/api/proposals/"),
        ("POST", "/api/proposals/x"),
        ("POST", "/api/proposals%2Fabc"),
        ("POST", "/api/proposalsx"),
        ("POST", "/api/projects"),
        ("POST", "/"),
        ("POST", "/api/auth/login"),
        ("POST", "/api/auth/logout"),
        ("POST", "/api/auth/totp"),
        ("POST", "/api/ops/x"),
        ("POST", "/api/agent/x"),
        ("POST", "/mcp"),
        ("PUT", "/api/settings/foo"),
        ("PUT", "/api/proposals"),
        ("PATCH", "/api/proposals"),
        ("DELETE", "/api/proposals"),
        ("DELETE", "/api/projects/1"),
        ("OPTIONS", "/api/proposals"),
    ],
)
def test_every_other_write_is_blocked(method: str, path: str) -> None:
    seen, handler = _recorder()
    response = _gate(handler).request(method, path, content=b"{}", headers={**JSON, "Origin": OWN})
    assert response.status_code == 403
    assert response.json() == {"message": "No permitido desde Daimon"}
    assert seen == []


def test_client_credentials_and_forwarding_headers_never_travel() -> None:
    seen, handler = _recorder()
    _gate(handler).get(
        "/api/projects",
        headers={
            "Authorization": "Bearer ajeno",
            "Cookie": "session=abc",
            "Referer": "http://localhost:5173/x",
            "X-Forwarded-For": "1.2.3.4",
            "X-Forwarded-Host": "evil.example",
            "X-Forwarded-Proto": "https",
            "X-Real-IP": "1.2.3.4",
            "Proxy-Authorization": "Basic x",
        },
    )
    sent = seen[0].headers
    assert sent["authorization"] == f"Bearer {TOKEN}"
    assert sent.get_list("authorization") == [f"Bearer {TOKEN}"]
    for name in ("cookie", "referer", "origin", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"):
        assert name not in sent
    assert "proxy-authorization" not in sent
    assert sent["host"] == "dcontrol.example"


def test_foreign_origin_is_refused_on_post_and_on_api_reads() -> None:
    seen, handler = _recorder()
    gate = _gate(handler)
    assert (
        gate.post("/api/proposals", content=b"{}", headers={**JSON, "Origin": "https://evil.example"}).status_code
        == 403
    )
    assert gate.post("/api/proposals", content=b"{}", headers=JSON).status_code == 403  # sin Origin
    assert gate.get("/api/projects", headers={"Origin": "https://evil.example"}).status_code == 403
    assert gate.get("/api/projects", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert gate.get("/api/projects", headers={"Sec-Fetch-Site": "same-origin"}).status_code == 200
    assert gate.get("/api/projects", headers={"Origin": DAIMON, "Sec-Fetch-Site": "same-site"}).status_code == 200
    # la página (iframe) la navega Daimon: no es un pedido de API
    assert gate.get("/", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 200
    assert len(seen) == 3


@pytest.mark.parametrize("host", ["evil.example", "evil.example:8184", "127.0.0.1", "127.0.0.1:9999", "10.0.0.5:8184"])
def test_foreign_host_is_refused_against_dns_rebinding(host: str) -> None:
    seen, handler = _recorder()
    response = _gate(handler).get("/api/projects", headers={"Host": host})
    assert response.status_code == 403
    assert seen == []


def test_localhost_host_is_accepted() -> None:
    assert _gate(_ok).get("/api/projects", headers={"Host": f"localhost:{PORT}"}).status_code == 200


def test_post_needs_json() -> None:
    seen, handler = _recorder()
    response = _gate(handler).post(
        "/api/proposals", content=b"x", headers={"Origin": OWN, "Content-Type": "text/plain"}
    )
    assert response.status_code == 415
    assert seen == []


def test_body_over_64_kib_is_413() -> None:
    seen, handler = _recorder()
    gate = _gate(handler)
    headers = {**JSON, "Origin": OWN}
    assert gate.post("/api/proposals", content=b"x" * (MAX_BODY_BYTES + 1), headers=headers).status_code == 413
    assert gate.post("/api/proposals", content=b"x" * MAX_BODY_BYTES, headers=headers).status_code == 200
    assert MAX_BODY_BYTES == 64 * 1024
    assert len(seen) == 1


def test_chunked_body_over_the_cap_is_413() -> None:
    seen, handler = _recorder()

    def chunks():
        for _ in range(3):
            yield b"x" * (MAX_BODY_BYTES // 2)

    response = _gate(handler).post("/api/proposals", content=chunks(), headers={**JSON, "Origin": OWN})
    assert response.status_code == 413
    assert seen == []


def test_upstream_down_is_502_in_spanish(caplog: pytest.LogCaptureFixture) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"no conecta con {request.url} usando {request.headers['authorization']}")

    with caplog.at_level(logging.DEBUG):
        response = _gate(handler).get("/api/projects")
    assert response.status_code == 502
    assert response.json() == {"message": "D-Control no responde"}
    assert TOKEN not in response.text and "dcontrol.example" not in response.text
    assert TOKEN not in caplog.text and "dcontrol.example" not in caplog.text


def test_upstream_timeout_is_502() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("lento", request=request)

    response = _gate(handler).get("/api/projects")
    assert response.status_code == 502
    assert response.json() == {"message": "D-Control no responde"}


def test_the_client_timeout_is_30_seconds() -> None:
    app = build_d_control_gate(lambda: DControlConfig(UPSTREAM, TOKEN), port=PORT)
    assert app.state.client.timeout.read == 30


def test_upstream_rejecting_the_token_is_503_without_leaking() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": "token inválido"}, headers={"WWW-Authenticate": "Bearer x"})

    response = _gate(handler).get("/api/projects")
    assert response.status_code == 503
    assert "www-authenticate" not in response.headers


def test_a_redirect_is_not_followed() -> None:
    seen, handler = _recorder()

    def redirect(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(302, headers={"location": "https://evil.example/"})

    response = _gate(redirect).get("/api/projects")
    assert response.status_code == 502
    assert len(seen) == 1
    assert "evil.example" not in response.text and "location" not in response.headers


def test_token_is_absent_from_every_response_and_log(caplog: pytest.LogCaptureFixture) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        # un upstream descuidado que devuelve el token en cabeceras no permitidas o en el cuerpo de error
        return httpx.Response(500, json={"error": "boom"}, headers={"X-Echo": request.headers["authorization"]})

    gate = _gate(handler)
    with caplog.at_level(logging.DEBUG):
        responses = [
            gate.get("/api/projects"),
            gate.post("/api/proposals", content=b"{}", headers={**JSON, "Origin": OWN}),
            gate.get("/api/ops/x"),
            gate.get("/api/projects", headers={"Host": "evil.example"}),
        ]
        responses.append(_gate(handler, DControlConfig()).get("/"))
    for response in responses:
        assert TOKEN not in response.text
        assert TOKEN not in str(response.headers)
    assert TOKEN not in caplog.text


def test_csp_frame_ancestors_allow_daimon_only() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, text="<html></html>", headers={"content-type": "text/html", "content-security-policy": UPSTREAM_CSP}
        )

    csp = _gate(handler).get("/").headers["content-security-policy"]
    assert "https://otro.example" not in csp
    assert "frame-ancestors 'self' " in csp
    assert all(origin in csp for origin in ALLOWED_ORIGINS)
    assert "default-src 'self'" in csp and "img-src 'self'" in csp


def test_a_csp_is_added_when_upstream_has_none_or_lacks_frame_ancestors() -> None:
    plain = _gate(_ok).get("/")
    assert plain.headers["content-security-policy"].startswith("frame-ancestors 'self' ")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="x", headers={"content-security-policy": "default-src 'none'"})

    csp = _gate(handler).get("/").headers["content-security-policy"]
    assert "default-src 'none'" in csp and "frame-ancestors 'self' " in csp


def test_set_cookie_is_stripped_and_only_the_allow_list_passes() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            text="hola",
            headers={
                "Set-Cookie": "sid=1; HttpOnly",
                "Content-Type": "text/plain",
                "Cache-Control": "no-store",
                "ETag": '"abc"',
                "Last-Modified": "Wed, 01 Jan 2025 00:00:00 GMT",
                "Server": "x",
                "X-Powered-By": "y",
                "Access-Control-Allow-Origin": "*",
                "Location": "https://evil.example",
            },
        )

    response = _gate(handler).get("/api/projects")
    assert "set-cookie" not in response.headers
    assert response.headers["content-type"].startswith("text/plain")
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["etag"] == '"abc"'
    assert "last-modified" in response.headers
    for name in ("server", "x-powered-by", "access-control-allow-origin", "location"):
        assert name not in response.headers


def test_upstream_status_and_body_are_relayed() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"message": "no existe"})

    response = _gate(handler).get("/api/projects/zzz")
    assert response.status_code == 404
    assert response.json() == {"message": "no existe"}


def test_unconfigured_is_503_without_calling_upstream() -> None:
    seen, handler = _recorder()
    for config in (
        DControlConfig(),
        DControlConfig(UPSTREAM, ""),
        DControlConfig("", TOKEN),
        DControlConfig("http://dcontrol.example", TOKEN),
    ):
        response = _gate(handler, config).get("/")
        assert response.status_code == 503
        assert response.json()["message"]
    assert seen == []


def test_the_gate_does_not_inject_a_theme_script() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"<html><head></head></html>", headers={"content-type": "text/html"})

    assert _gate(handler).get("/?theme=dark").text == "<html><head></head></html>"


def test_config_enabled_needs_both_and_a_safe_url(tmp_path) -> None:
    assert not DControlConfig().enabled
    assert not DControlConfig(url=UPSTREAM).enabled
    assert DControlConfig(UPSTREAM, TOKEN).enabled
    assert DControlConfig("http://127.0.0.1:3000", TOKEN).enabled
    assert DControlConfig("http://localhost:3000", TOKEN).enabled
    assert not DControlConfig("http://d-control.example", TOKEN).enabled
    assert not DControlConfig("ftp://x", TOKEN).enabled
    assert not DControlConfig("https://u:p@x.example", TOKEN).enabled
    assert TOKEN not in repr(DControlConfig(UPSTREAM, TOKEN))


def test_config_store_is_private_and_round_trips(tmp_path) -> None:
    host = tmp_path / "host.json"
    assert not load_d_control_config(host).enabled
    save_d_control_config(UPSTREAM + "/", TOKEN, host)
    stored = tmp_path / "d-control-connector.json"
    assert stat.S_IMODE(stored.stat().st_mode) == 0o600
    loaded = load_d_control_config(host)
    assert loaded == DControlConfig(UPSTREAM, TOKEN) and loaded.enabled
    with pytest.raises(ValueError):
        save_d_control_config("http://remoto.example", TOKEN, host)
    with pytest.raises(ValueError):
        save_d_control_config(UPSTREAM, "  ", host)


def test_port_comes_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DAIMON_D_CONTROL_PORT", raising=False)
    assert d_control_port() == DEFAULT_PORT == 8184
    monkeypatch.setenv("DAIMON_D_CONTROL_PORT", "9300")
    assert d_control_port() == 9300


def test_start_does_not_crash_when_the_port_is_busy(monkeypatch: pytest.MonkeyPatch, caplog) -> None:
    import socket

    from daimon_host.d_control_gate import start_d_control_gate

    busy = socket.socket()
    busy.bind(("127.0.0.1", 0))
    busy.listen(1)
    monkeypatch.setenv("DAIMON_D_CONTROL_PORT", str(busy.getsockname()[1]))
    try:
        with caplog.at_level(logging.WARNING):
            start_d_control_gate(lambda: DControlConfig(UPSTREAM, TOKEN))
    finally:
        busy.close()
    assert TOKEN not in caplog.text


@pytest.mark.parametrize("value", ["abc", "70000", "-1", ""])
def test_start_survives_a_bad_port(monkeypatch: pytest.MonkeyPatch, caplog, value: str) -> None:
    from daimon_host.d_control_gate import start_d_control_gate

    monkeypatch.setenv("DAIMON_D_CONTROL_PORT", value)
    with caplog.at_level(logging.WARNING):
        start_d_control_gate(lambda: DControlConfig(UPSTREAM, TOKEN))
    assert TOKEN not in caplog.text


def test_a_path_not_starting_with_a_slash_never_reaches_upstream() -> None:
    seen, handler = _recorder()
    gate = _gate(handler)
    # un cliente HTTP real puede mandar "GET @evil.com/x"; se simula la ruta cruda en el scope
    import anyio

    from daimon_host.d_control_gate import build_d_control_gate

    app = build_d_control_gate(
        lambda: DControlConfig(UPSTREAM, TOKEN), port=PORT, transport=httpx.MockTransport(handler)
    )
    sent: list[dict] = []

    async def run() -> None:
        scope = {
            "type": "http",
            "method": "GET",
            "raw_path": b"@evil.com/x",
            "path": "/x",
            "query_string": b"",
            "headers": [(b"host", f"127.0.0.1:{PORT}".encode())],
            "scheme": "http",
            "server": ("127.0.0.1", PORT),
            "client": ("127.0.0.1", 1),
            "http_version": "1.1",
        }

        async def receive():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(message):
            sent.append(message)

        await app(scope, receive, send)

    anyio.run(run)
    assert sent[0]["status"] == 403
    assert seen == []
    del gate


def test_upstream_cookies_are_not_kept() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, text="x", headers={"Set-Cookie": "sid=1; Path=/"})

    gate = _gate(handler)
    gate.get("/api/projects")
    gate.get("/api/projects")
    assert "cookie" not in seen[1].headers


def test_the_query_is_dropped_on_propose() -> None:
    seen, handler = _recorder()
    _gate(handler).post("/api/proposals?approve=1", content=b"{}", headers={**JSON, "Origin": OWN})
    assert str(seen[0].url) == f"{UPSTREAM}/api/proposals"


def test_a_disconnect_while_reading_the_body_is_400() -> None:
    import anyio

    from daimon_host.d_control_gate import build_d_control_gate

    seen, handler = _recorder()
    app = build_d_control_gate(
        lambda: DControlConfig(UPSTREAM, TOKEN), port=PORT, transport=httpx.MockTransport(handler)
    )
    sent: list[dict] = []

    async def run() -> None:
        scope = {
            "type": "http",
            "method": "POST",
            "raw_path": b"/api/proposals",
            "path": "/api/proposals",
            "query_string": b"",
            "scheme": "http",
            "server": ("127.0.0.1", PORT),
            "client": ("127.0.0.1", 1),
            "http_version": "1.1",
            "headers": [
                (b"host", f"127.0.0.1:{PORT}".encode()),
                (b"origin", OWN.encode()),
                (b"content-type", b"application/json"),
            ],
        }

        async def receive():
            return {"type": "http.disconnect"}

        async def send(message):
            sent.append(message)

        await app(scope, receive, send)

    anyio.run(run)
    assert sent[0]["status"] == 400
    assert seen == []


def test_a_config_file_readable_by_others_is_refused(tmp_path, caplog) -> None:
    host = tmp_path / "host.json"
    save_d_control_config(UPSTREAM, TOKEN, host)
    stored = tmp_path / "d-control-connector.json"
    stored.chmod(0o644)
    with caplog.at_level(logging.WARNING):
        assert not load_d_control_config(host).enabled
    assert "0600" in caplog.text and TOKEN not in caplog.text
    stored.chmod(0o600)
    assert load_d_control_config(host).enabled
