"""Editar la cuenta desde Ajustes: nombre, usuario, email y contraseña."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient
from test_auth_routes import FakeGithubClient, make_client

PASSWORD = "correct-horse-battery"


def _register(client: TestClient, email: str = "lucas@example.com", username: str = "lucas") -> str:
    response = client.post(
        "/api/auth/register",
        json={"email": email, "username": username, "password": PASSWORD, "name": "Lucas"},
    )
    assert response.status_code == 200
    return response.json()["token"]


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_name_and_username_change_without_password(tmp_path: Path):
    client = make_client(tmp_path, FakeGithubClient())
    token = _register(client)

    response = client.patch(
        "/api/auth/me", headers=_auth(token), json={"name": "Lucas Mella", "username": " Lucas.Mella "}
    )

    assert response.status_code == 200
    assert response.json()["name"] == "Lucas Mella"
    assert response.json()["username"] == "lucas.mella"
    assert client.get("/api/auth/me", headers=_auth(token)).json()["username"] == "lucas.mella"


def test_email_change_asks_for_the_current_password(tmp_path: Path):
    client = make_client(tmp_path, FakeGithubClient())
    token = _register(client)

    without = client.patch("/api/auth/me", headers=_auth(token), json={"email": "nuevo@example.com"})
    wrong = client.patch(
        "/api/auth/me",
        headers=_auth(token),
        json={"email": "nuevo@example.com", "current_password": "otra-cosa-cualquiera"},
    )
    right = client.patch(
        "/api/auth/me",
        headers=_auth(token),
        json={"email": " Nuevo@Example.com ", "current_password": PASSWORD},
    )

    assert without.status_code == 400
    # 400 y no 401: un 401 hace que la app cierre la sesión.
    assert wrong.status_code == 400
    assert right.status_code == 200
    assert right.json()["email"] == "nuevo@example.com"


def test_taken_email_or_username_is_a_conflict(tmp_path: Path):
    client = make_client(tmp_path, FakeGithubClient())
    _register(client, "otra@example.com", "otra")
    token = _register(client)

    username = client.patch("/api/auth/me", headers=_auth(token), json={"username": "OTRA"})
    email = client.patch(
        "/api/auth/me",
        headers=_auth(token),
        json={"email": "otra@example.com", "current_password": PASSWORD},
    )

    assert username.status_code == 409
    assert email.status_code == 409


def test_invalid_values_are_rejected(tmp_path: Path):
    client = make_client(tmp_path, FakeGithubClient())
    token = _register(client)

    assert client.patch("/api/auth/me", headers=_auth(token), json={"username": "a b"}).status_code == 422
    assert client.patch("/api/auth/me", headers=_auth(token), json={"name": "   "}).status_code == 422


def test_editing_needs_a_session(tmp_path: Path):
    client = make_client(tmp_path, FakeGithubClient())

    assert client.patch("/api/auth/me", json={"name": "x"}).status_code == 401
    assert client.patch("/api/auth/me", headers=_auth("inventado"), json={"name": "x"}).status_code == 401
    assert (
        client.post(
            "/api/auth/password", json={"current_password": PASSWORD, "new_password": "otra-clave-larga"}
        ).status_code
        == 401
    )


def test_password_change_logs_out_the_other_sessions(tmp_path: Path):
    client = make_client(tmp_path, FakeGithubClient())
    token = _register(client)
    other = client.post("/api/auth/login", json={"identifier": "lucas", "password": PASSWORD}).json()["token"]

    wrong = client.post(
        "/api/auth/password",
        headers=_auth(token),
        json={"current_password": "no-es-esta", "new_password": "otra-clave-larga"},
    )
    right = client.post(
        "/api/auth/password",
        headers=_auth(token),
        json={"current_password": PASSWORD, "new_password": "otra-clave-larga"},
    )

    assert wrong.status_code == 400
    assert right.status_code == 204
    # Esta sesión sigue; la otra (otro equipo, alguien que la tenía) se cierra.
    assert client.get("/api/auth/me", headers=_auth(token)).status_code == 200
    assert client.get("/api/auth/me", headers=_auth(other)).status_code == 401
    old = client.post("/api/auth/login", json={"identifier": "lucas", "password": PASSWORD})
    new = client.post("/api/auth/login", json={"identifier": "lucas", "password": "otra-clave-larga"})
    assert old.status_code == 401
    assert new.status_code == 200


def test_short_new_password_is_rejected(tmp_path: Path):
    client = make_client(tmp_path, FakeGithubClient())
    token = _register(client)

    response = client.post(
        "/api/auth/password", headers=_auth(token), json={"current_password": PASSWORD, "new_password": "corta"}
    )

    assert response.status_code == 422
