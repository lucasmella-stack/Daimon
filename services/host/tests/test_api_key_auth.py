"""The shared-secret API key gate on HTTP routes."""

from __future__ import annotations

import re
from pathlib import Path

import pytest


def test_unconfigured_api_key_leaves_every_route_open(client, monkeypatch):
    """DAIMON_API_KEY unset -> today's trust-the-LAN behavior, unauthenticated
    requests must keep working (nobody has generated a key yet)."""
    monkeypatch.delenv("DAIMON_API_KEY", raising=False)
    resp = client.get("/v1/recommend")
    assert resp.status_code == 200


def test_configured_api_key_rejects_missing_header(client, monkeypatch):
    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")
    resp = client.get("/v1/recommend")
    assert resp.status_code == 401


def test_configured_api_key_rejects_wrong_key(client, monkeypatch):
    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")
    resp = client.get("/v1/recommend", headers={"X-Daimon-Key": "wrong-key"})
    assert resp.status_code == 401


def test_configured_api_key_accepts_matching_key(client, monkeypatch):
    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")
    resp = client.get("/v1/recommend", headers={"X-Daimon-Key": "secret-123"})
    assert resp.status_code == 200


def test_health_stays_open_even_with_a_configured_key(client, monkeypatch):
    """/health is a harmless status probe — exempt by design (see auth_middleware.py)."""
    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")
    resp = client.get("/health")
    assert resp.status_code == 200


def test_account_bootstrap_stays_open_with_a_configured_key(client, monkeypatch):
    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")
    resp = client.get("/api/auth/config")
    assert resp.status_code == 200


# ─── Loopback exemption (espeja host-rs http_tests/auth.rs) ──────────────────


def test_loopback_peer_without_origin_passes_without_key(loopback_client, monkeypatch):
    """curl / scripts / la app nativa: procesos locales del mismo usuario."""
    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")
    resp = loopback_client.get("/v1/recommend")
    assert resp.status_code == 200


def test_loopback_peer_with_trusted_origin_passes_without_key(loopback_client, monkeypatch):
    """La app de escritorio en Linux: webview WebKitGTK, esquema tauri://."""
    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")
    resp = loopback_client.get("/v1/recommend", headers={"Origin": "tauri://localhost"})
    assert resp.status_code == 200


def test_loopback_peer_with_foreign_origin_still_needs_key(loopback_client, monkeypatch):
    """Una página hostil en un navegador local llega por loopback, pero su
    Origin la delata — y no puede falsificarlo."""
    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")
    resp = loopback_client.get("/v1/recommend", headers={"Origin": "https://evil.example"})
    assert resp.status_code == 401


# ─── Lo que NO es local aunque llegue por loopback ──────────────────────────


@pytest.mark.parametrize(
    "origin",
    [
        "https://maquina.tail1234.ts.net",  # el tailnet de CUALQUIERA, no el de Lucas
        "https://x.otro-tailnet.ts.net:8443",
    ],
)
def test_a_tailnet_page_in_the_local_browser_still_needs_the_key(loopback_client, monkeypatch, origin):
    """Una página servida por Tailscale Funnel de un tercero, abierta en el
    navegador de esta máquina, llega por loopback. `*.ts.net` no es "de casa":
    sin la key no pasa (antes pasaba, y de ahí a `/v1/editor/terminal`)."""
    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")

    resp = loopback_client.get("/v1/recommend", headers={"Origin": origin})

    assert resp.status_code == 401
    # Con la key sí: un cliente legítimo por tailnet la manda siempre.
    ok = loopback_client.get("/v1/recommend", headers={"Origin": origin, "X-Daimon-Key": "secret-123"})
    assert ok.status_code == 200


@pytest.mark.parametrize("host", ["evil.example", "evil.example:8082", "maquina.tail1234.ts.net"])
def test_a_rebound_hostname_does_not_get_the_loopback_exemption(loopback_client, monkeypatch, host):
    """DNS rebinding: la página hostil apunta su dominio a 127.0.0.1 y sus pedidos
    quedan same-origin (sin `Origin`). El `Host` la delata."""
    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")

    resp = loopback_client.get("/v1/recommend", headers={"Host": host})

    assert resp.status_code == 401


@pytest.mark.parametrize(
    "host", ["127.0.0.1:8082", "localhost:8180", "[::1]:8082", "daimon.localhost", "LOCALHOST:8082"]
)
def test_local_hostnames_keep_the_loopback_exemption(loopback_client, monkeypatch, host):
    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")

    assert loopback_client.get("/v1/recommend", headers={"Host": host}).status_code == 200


def test_the_key_is_not_handed_to_a_rebound_or_foreign_page(loopback_client, monkeypatch):
    """`/v1/local/bootstrap` entrega la key: mismo filtro que la exención."""
    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")
    monkeypatch.setenv("DAIMON_LOCAL_BOOTSTRAP", "1")

    assert loopback_client.get("/v1/local/bootstrap").json() == {"api_key": "secret-123"}
    assert loopback_client.get("/v1/local/bootstrap", headers={"Origin": "tauri://localhost"}).status_code == 200
    assert loopback_client.get("/v1/local/bootstrap", headers={"Host": "evil.example"}).status_code in (401, 404)
    assert loopback_client.get("/v1/local/bootstrap", headers={"Origin": "https://x.tail1234.ts.net"}).status_code in (
        401,
        404,
    )
    assert loopback_client.get("/v1/local/bootstrap", headers={"Origin": "https://evil.example"}).status_code in (
        401,
        404,
    )


def test_cors_can_be_narrowed_to_one_tailnet(monkeypatch):
    from daimon_host import origins

    # Sin la variable (aunque la máquina que corre el test la tenga puesta).
    monkeypatch.delenv("DAIMON_TAILNET", raising=False)
    assert origins.trusted_browser_origin("https://pc.otro.ts.net")
    assert origins.trusted_browser_origin("https://pc.tail1234.ts.net")
    monkeypatch.setenv("DAIMON_TAILNET", "tail1234.ts.net")
    assert origins.trusted_browser_origin("https://pc.tail1234.ts.net")
    assert origins.trusted_browser_origin("https://pc.tail1234.ts.net:8443")
    assert not origins.trusted_browser_origin("https://pc.otro.ts.net")
    assert not origins.trusted_browser_origin("https://tail1234.ts.net.evil.example")
    # La lista exacta de casa no depende del tailnet.
    assert origins.trusted_browser_origin("tauri://localhost")


# ─── Un navegador que abre una dirección, y el host sin clave ────────────────


@pytest.mark.parametrize("path", ["/v1/local/bootstrap", "/v1/editor/read?path=README.md", "/v1/recommend"])
def test_opening_an_address_does_not_hand_over_the_key_nor_a_file(loopback_client, monkeypatch, path):
    """El navegador del agente está en esta máquina y al navegar no manda Origin."""
    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")
    monkeypatch.setenv("DAIMON_LOCAL_BOOTSTRAP", "1")
    assert loopback_client.get(path).status_code == 200
    opened = loopback_client.get(path, headers={"Sec-Fetch-Mode": "navigate"})
    assert opened.status_code == 401
    assert "secret-123" not in opened.text


def test_opening_the_login_return_page_still_works_and_both_doors_know_the_same_ones(loopback_client, monkeypatch):
    from daimon_host.auth_middleware import LOGIN_RETURNS

    monkeypatch.setenv("DAIMON_API_KEY", "secret-123")
    for path in LOGIN_RETURNS:
        assert loopback_client.get(path, headers={"Sec-Fetch-Mode": "navigate"}).status_code != 401, path
    rust = (Path(__file__).resolve().parents[2] / "host-rs" / "src" / "auth.rs").read_text(encoding="utf-8")
    listed = rust.split("const LOGIN_RETURNS", 1)[1].split("];", 1)[0]
    assert set(re.findall(r'"(/[^"]+)"', listed)) == LOGIN_RETURNS


def test_without_a_key_a_foreign_page_is_still_refused(loopback_client, monkeypatch):
    monkeypatch.delenv("DAIMON_API_KEY", raising=False)
    assert loopback_client.get("/v1/recommend").status_code == 200
    assert loopback_client.get("/v1/recommend", headers={"Origin": "tauri://localhost"}).status_code == 200
    assert loopback_client.get("/v1/recommend", headers={"Origin": "https://evil.example"}).status_code == 401
    assert loopback_client.get("/v1/recommend", headers={"Host": "evil.example"}).status_code == 401
