"""misMEM en el teléfono, por la puerta."""

from __future__ import annotations

from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from test_phone_pairing import _inner, _paired

from daimon_host.phone.door import PhoneDoor
from daimon_host.phone.mismem_door import COOKIE, MismemDoor, MismemPasses
from daimon_host.phone.store import PhoneStore


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def setup(tmp_path: Path):
    store = PhoneStore(tmp_path / "phone.db")
    clock = _Clock()
    seen: list[httpx.Request] = []

    def upstream(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path.startswith("/viewer"):
            return httpx.Response(200, html="<html><head><title>misMEM</title></head><body></body></html>")
        return httpx.Response(200, json={"memories": []})

    door = MismemDoor(MismemPasses(clock), "http://127.0.0.1:8183", transport=httpx.MockTransport(upstream))
    client = TestClient(PhoneDoor(_inner(), store, mismem=door), follow_redirects=False)
    return client, _paired(store), clock, seen


def _open(client: TestClient, token: str) -> httpx.Response:
    pase = client.post("/v1/phone/mismem-pass", headers={"Authorization": f"Bearer {token}"}).json()["pass"]
    return client.get(f"/viewer/?pase={pase}&theme=dark")


def test_el_pase_se_pide_con_la_llave_del_telefono_y_se_canjea_una_sola_vez(setup) -> None:  # noqa: ANN001
    client, token, _, _ = setup
    assert client.post("/v1/phone/mismem-pass").status_code == 401
    pase = client.post("/v1/phone/mismem-pass", headers={"Authorization": f"Bearer {token}"}).json()["pass"]

    res = client.get(f"/viewer/?pase={pase}&theme=dark")
    assert res.status_code == 303 and res.headers["location"] == "/viewer/?theme=dark"
    cookie = res.headers["set-cookie"]
    assert (
        cookie.startswith(f"{COOKIE}=")
        and "HttpOnly" in cookie
        and "SameSite=Strict" in cookie
        and "Max-Age=900" in cookie
    )
    # El mismo pase no abre otra sesión.
    assert client.get(f"/viewer/?pase={pase}").status_code == 403


def test_un_pase_vencido_no_sirve(setup) -> None:  # noqa: ANN001
    client, token, clock, _ = setup
    pase = client.post("/v1/phone/mismem-pass", headers={"Authorization": f"Bearer {token}"}).json()["pass"]
    clock.now += 61
    assert client.get(f"/viewer/?pase={pase}").status_code == 403


def test_sin_cookie_no_se_ve_nada_y_con_ella_pasan_las_lecturas_a_la_interfaz_local(setup) -> None:  # noqa: ANN001
    client, token, _, seen = setup
    assert client.get("/viewer/").status_code == 401
    assert client.get("/api/memories").status_code == 401
    _open(client, token)

    page = client.get("/viewer/")
    assert page.status_code == 200
    # El botón de olvidar no se ve en el teléfono.
    assert b"button.text-danger{display:none" in page.content
    assert client.get("/api/memories?scope=lucas").json() == {"memories": []}
    # Con el Host de la interfaz local y sin Origin: así la reconoce como suya.
    assert seen[-1].url.path == "/api/memories" and seen[-1].url.query == b"scope=lucas"
    assert seen[-1].headers["host"] == "127.0.0.1:8183" and "origin" not in seen[-1].headers


def test_olvidar_y_cualquier_escritura_no_pasan(setup) -> None:  # noqa: ANN001
    client, token, _, seen = setup
    _open(client, token)
    before = len(seen)
    assert client.post("/api/memory/m1/forget", json={}).status_code == 405
    assert client.get("/api/memory/m1/forget").status_code == 404
    assert client.get("/api/../mcp").status_code in (404, 401)
    assert client.get("/viewer/%2e%2e/mcp").status_code == 404
    assert len(seen) == before


def test_la_sesion_vence_a_los_15_minutos(setup) -> None:  # noqa: ANN001
    client, token, clock, _ = setup
    _open(client, token)
    assert client.get("/api/memories").status_code == 200
    clock.now += 15 * 60 + 1
    assert client.get("/api/memories").status_code == 401


def test_la_cookie_no_abre_la_api_de_daimon(setup) -> None:  # noqa: ANN001
    client, token, _, _ = setup
    _open(client, token)
    # La cookie es sólo de misMEM: para el resto sigue haciendo falta la llave.
    assert client.get("/v1/bots").status_code == 401
