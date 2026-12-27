"""La puerta a la interfaz real de misMEM: pone la clave y no le abre nada a nadie más."""

from __future__ import annotations

from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from daimon_host.mismem_viewer_gate import DEFAULT_PORT, build_mismem_viewer_gate
from daimon_host.origins import ALLOWED_ORIGINS

OWN = "http://127.0.0.1:8183"
UPSTREAM_CSP = "default-src 'none'; script-src 'self'; frame-ancestors 'none'"
AUTH = "Basic secreto"


class _Mismem:
    def __init__(self, url: str = "https://mem.example/mcp", auth: str = AUTH) -> None:
        self.url = url
        self.auth = auth

    @property
    def enabled(self) -> bool:
        return bool(self.url and self.auth)


def _gate(handler, mismem=None) -> TestClient:
    app = build_mismem_viewer_gate(mismem or _Mismem(), port=8183, transport=httpx.MockTransport(handler))
    return TestClient(app, base_url=OWN)


def _ok(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={"ok": True})


def test_viewer_gets_the_credential_and_can_be_framed_only_by_daimon() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200,
            content=b"<html></html>",
            headers={
                "content-type": "text/html; charset=utf-8",
                "content-security-policy": UPSTREAM_CSP,
            },
        )

    response = _gate(handler).get("/viewer/", headers={"Sec-Fetch-Site": "cross-site"})

    assert response.status_code == 200
    assert str(seen[0].url) == "https://mem.example/viewer/"
    assert seen[0].headers["authorization"] == AUTH
    csp = response.headers["content-security-policy"]
    assert "frame-ancestors 'none'" not in csp
    assert "script-src 'self'" in csp
    assert "tauri://localhost" in csp
    assert all(origin in csp for origin in ALLOWED_ORIGINS)
    assert "ts.net" not in csp


def test_a_write_from_the_viewer_reaches_mismem_with_its_own_origin() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(409, json={"confirm_token": "t"})

    response = _gate(handler).post(
        "/api/forget/memory/abc",
        json={},
        headers={"Origin": OWN, "Sec-Fetch-Site": "same-origin"},
    )

    assert response.status_code == 409
    assert response.json() == {"confirm_token": "t"}
    assert seen[0].method == "POST"
    assert seen[0].headers["origin"] == "https://mem.example"
    assert seen[0].headers["host"] == "mem.example"
    assert seen[0].headers["authorization"] == AUTH


def test_a_write_from_another_origin_never_reaches_mismem() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no tenía que salir")

    gate = _gate(handler)
    for origin in ("https://ajeno.example", "tauri://localhost", "null"):
        response = gate.post("/api/consolidate", json={}, headers={"Origin": origin})
        assert response.status_code == 403, origin
    assert gate.post("/api/consolidate", json={}).status_code == 403


def test_a_write_needs_json_and_a_bounded_body() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no tenía que salir")

    gate = _gate(handler)
    plain = gate.post(
        "/api/consolidate",
        content=b"{}",
        headers={"Origin": OWN, "Content-Type": "text/plain"},
    )
    assert plain.status_code == 415
    huge = gate.post(
        "/api/consolidate",
        content=b" " * (256 * 1024 + 1),
        headers={"Origin": OWN, "Content-Type": "application/json"},
    )
    assert huge.status_code == 413


def test_another_site_cannot_read_the_api_even_by_get() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no tenía que salir")

    response = _gate(handler).get(
        "/api/stats", headers={"Sec-Fetch-Site": "cross-site", "Origin": "https://ajeno.example"}
    )
    assert response.status_code == 403
    assert "access-control-allow-origin" not in response.headers


def test_a_foreign_host_is_rejected_against_dns_rebinding() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no tenía que salir")

    response = _gate(handler).get("/api/stats", headers={"Host": "evil.example:8183"})
    assert response.status_code == 403


def test_only_the_viewer_and_its_api_go_through() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no tenía que salir")

    gate = _gate(handler)
    for path in ("/", "/mcp", "/healthz", "/viewerx", "/viewer/../mcp", "/viewer/%2e%2e/mcp"):
        assert gate.get(path).status_code == 404, path
    assert gate.delete("/api/memory/abc", headers={"Origin": OWN}).status_code == 405


def test_the_caller_credentials_never_travel_and_upstream_challenges_do_not_leak() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(401, text="detalle interno", headers={"www-authenticate": 'Basic realm="x"'})

    response = _gate(handler).get("/api/stats", headers={"Authorization": "Basic ajena", "Cookie": "a=b"})

    assert seen[0].headers["authorization"] == AUTH
    assert "cookie" not in seen[0].headers
    assert response.status_code == 503
    assert "www-authenticate" not in response.headers
    assert "detalle interno" not in response.text


def test_a_redirect_is_not_followed_with_the_credential() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return httpx.Response(302, headers={"location": "https://ajeno.example/robar"})

    response = _gate(handler).get("/viewer/", follow_redirects=False)

    assert calls == ["https://mem.example/viewer/"]
    assert response.status_code == 502
    assert "location" not in response.headers


def test_without_configuration_or_network_it_says_so_without_details() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("mem.example detalle interno", request=request)

    down = _gate(handler).get("/api/stats")
    assert down.status_code == 502
    assert "detalle interno" not in down.text

    unconfigured = _gate(_ok, _Mismem(url="", auth="")).get("/viewer/")
    assert unconfigured.status_code == 503


def test_the_shell_opens_the_port_the_gate_listens_on() -> None:
    endpoints = Path(__file__).parents[3] / "apps/shell/src/voice/endpoints.ts"
    assert f"mismemViewer: {DEFAULT_PORT}" in endpoints.read_text(encoding="utf-8")


def test_the_viewer_page_gets_the_embed_and_loses_its_theme_toggle() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b'<html><head><script type="module" src="/viewer/assets/a.js"></script></head></html>',
            headers={"content-type": "text/html; charset=utf-8", "content-security-policy": UPSTREAM_CSP},
        )

    html = _gate(handler).get("/viewer/?theme=light").text

    assert '<script src="/viewer/daimon-embed.js"></script>' in html
    # Antes del módulo de la interfaz: el tema tiene que estar puesto cuando ella lo lea.
    assert html.index("daimon-embed.js") < html.index("/viewer/assets/a.js")
    assert '[role="group"][aria-label="Tema"]{display:none' in html
    # 24/11: dentro de Daimon la sesión es la del host; el botón «Salir» de misMEM sobra.
    assert 'button[aria-label="Salir"]{display:none' in html


def test_other_viewer_files_pass_untouched() -> None:
    body = b"const a = '<head>';"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=body, headers={"content-type": "text/javascript"})

    assert _gate(handler).get("/viewer/assets/a.js").content == body


def test_the_embed_script_comes_from_the_gate_and_never_touches_mismem() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no tenía que salir")

    response = _gate(handler).get("/viewer/daimon-embed.js")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/javascript")
    assert "window.parent" in response.text
    assert "mismem-theme" in response.text
