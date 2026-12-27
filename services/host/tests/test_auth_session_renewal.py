"""La sesión se renueva con el uso: quien abre Daimon seguido no vuelve a loguearse.

El 5/10/2026 la app pidió login de nuevo: la sesión de GitHub era del 5/9 y
vencía a los 30 días de CREADA, se usara o no. Ahora vence a los 30 días de la
última vez que se usó.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from test_auth_routes import FakeGithubClient, make_client

from daimon_host import auth_store
from daimon_host.auth_store import AuthStore

DAY = 24 * 60 * 60
T0 = 1_800_000_000


class Clock:
    def __init__(self) -> None:
        self.now = T0

    def time(self) -> float:
        return float(self.now)


@pytest.fixture()
def clock(monkeypatch) -> Clock:
    fake = Clock()
    monkeypatch.setattr(auth_store.time, "time", fake.time)
    return fake


def _session(tmp_path: Path) -> tuple[AuthStore, str]:
    store = AuthStore(tmp_path / "auth.sqlite3")
    user = store.create_password_user(
        email="lucas@example.com", username="lucas", password="correct-horse-battery", name="Lucas"
    )
    return store, store.create_session(user, duration_days=30)


def _expires_at(store: AuthStore) -> int:
    with sqlite3.connect(store.database_path) as connection:
        return connection.execute("SELECT expires_at FROM sessions").fetchone()[0]


def test_a_session_in_use_outlives_its_first_thirty_days(tmp_path, clock):
    store, token = _session(tmp_path)

    clock.now = T0 + 29 * DAY
    assert store.get_session_user(token, renew_days=30) is not None
    # 45 días después del login, 16 después del último uso: sigue adentro.
    clock.now = T0 + 45 * DAY
    assert store.get_session_user(token, renew_days=30) is not None


def test_a_session_nobody_uses_still_expires(tmp_path, clock):
    store, token = _session(tmp_path)

    clock.now = T0 + 29 * DAY
    assert store.get_session_user(token, renew_days=30) is not None
    clock.now = T0 + 29 * DAY + 30 * DAY + 1
    assert store.get_session_user(token, renew_days=30) is None


def test_an_expired_session_is_not_brought_back_by_asking(tmp_path, clock):
    store, token = _session(tmp_path)

    clock.now = T0 + 30 * DAY + 1
    assert store.get_session_user(token, renew_days=30) is None
    assert store.get_session_user(token, renew_days=30) is None


def test_renewal_does_not_write_on_every_request(tmp_path, clock):
    store, token = _session(tmp_path)
    first = _expires_at(store)

    # La app pregunta a cada rato: sólo se corre el vencimiento cuando ya se gastó un día.
    clock.now = T0 + 3600
    store.get_session_user(token, renew_days=30)
    assert _expires_at(store) == first

    clock.now = T0 + DAY + 1
    store.get_session_user(token, renew_days=30)
    assert _expires_at(store) == T0 + DAY + 1 + 30 * DAY


def test_without_renewal_the_lifetime_is_fixed(tmp_path, clock):
    store, token = _session(tmp_path)

    clock.now = T0 + 29 * DAY
    assert store.get_session_user(token) is not None
    assert _expires_at(store) == T0 + 30 * DAY


def test_opening_the_app_renews_the_session(tmp_path, clock):
    client = make_client(tmp_path, FakeGithubClient())
    token = client.post(
        "/api/auth/register",
        json={"email": "lucas@example.com", "username": "lucas", "password": "correct-horse-battery"},
    ).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}

    clock.now = T0 + 29 * DAY
    assert client.get("/api/auth/me", headers=headers).status_code == 200
    clock.now = T0 + 45 * DAY
    assert client.get("/api/auth/me", headers=headers).status_code == 200
    # Y quien no vuelve en un mes, sí tiene que entrar de nuevo.
    clock.now = T0 + 45 * DAY + 30 * DAY + 1
    assert client.get("/api/auth/me", headers=headers).status_code == 401
