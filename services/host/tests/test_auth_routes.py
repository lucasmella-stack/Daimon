"""Integration tests for persistent local GitHub account routes."""

from __future__ import annotations

import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from daimon_host.auth_routes import AuthStore
from daimon_host.backends import StubBackend
from daimon_host.server import create_app


class FakeGithubClient:
    """Deterministic GitHub device-flow double; no network in auth tests."""

    def __init__(self) -> None:
        self.approved = False
        self.client_ids: list[str] = []

    def request_device_code(self, client_id: str) -> dict[str, object]:
        self.client_ids.append(client_id)
        return {
            "device_code": "device-secret",
            "user_code": "ABCD-EFGH",
            "verification_uri": "https://github.com/login/device",
            "expires_in": 900,
            "interval": 1,
        }

    def poll_access_token(self, client_id: str, device_code: str) -> dict[str, object]:
        assert client_id == "github-client-id"
        assert device_code == "device-secret"
        return {"access_token": "github-access-token"} if self.approved else {"error": "authorization_pending"}

    def get_user(self, access_token: str) -> dict[str, object]:
        assert access_token == "github-access-token"
        return {"id": 42, "login": "lucasmella-stack", "name": "Lucas Mella"}

    def get_emails(self, access_token: str) -> list[dict[str, object]]:
        assert access_token == "github-access-token"
        return [
            {"email": "other@example.com", "verified": True, "primary": False},
            {"email": "lucas@example.com", "verified": True, "primary": True},
        ]


def make_client(tmp_path: Path, github: FakeGithubClient) -> TestClient:
    app = create_app(
        local_backend=StubBackend(),
        cloud_backend=None,
        auth_store=AuthStore(tmp_path / "auth.sqlite3"),
        github_client=github,
    )
    return TestClient(app)


def test_device_flow_creates_a_persistent_session(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_GITHUB_CLIENT_ID", "github-client-id")
    github = FakeGithubClient()
    client = make_client(tmp_path, github)

    assert client.get("/api/auth/config").json() == {"githubEnabled": True}
    started = client.post("/api/auth/github/device")
    assert started.status_code == 200
    assert started.json()["userCode"] == "ABCD-EFGH"
    assert github.client_ids == ["github-client-id"]

    waiting = client.post("/api/auth/github/device/poll", json={"device_code": "device-secret"})
    assert waiting.status_code == 202
    assert waiting.json() == {"status": "pending", "retryAfter": 5}

    github.approved = True
    completed = client.post("/api/auth/github/device/poll", json={"device_code": "device-secret"})
    assert completed.status_code == 200
    body = completed.json()
    assert body["user"] == {
        "id": "github:42",
        "email": "lucas@example.com",
        "username": "lucasmella-stack",
        "name": "Lucas Mella",
    }
    assert body["token"] != "github-access-token"

    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {body['token']}"})
    assert me.status_code == 200
    assert me.json() == body["user"]

    with sqlite3.connect(tmp_path / "auth.sqlite3") as connection:
        stored = connection.execute("SELECT token_hash FROM sessions").fetchone()[0]
    assert stored != body["token"]
    assert "github-access-token" not in stored


def test_device_flow_requires_github_configuration(tmp_path, monkeypatch):
    monkeypatch.delenv("DAIMON_GITHUB_CLIENT_ID", raising=False)
    client = make_client(tmp_path, FakeGithubClient())

    assert client.get("/api/auth/config").json() == {"githubEnabled": False}
    response = client.post("/api/auth/github/device")
    assert response.status_code == 503
    assert "GitHub no está configurado" in response.json()["detail"]


def test_device_flow_requires_a_verified_email(tmp_path, monkeypatch):
    class NoVerifiedEmailGithub(FakeGithubClient):
        def get_emails(self, access_token: str) -> list[dict[str, object]]:
            return [{"email": "private@example.com", "verified": False, "primary": True}]

    monkeypatch.setenv("DAIMON_GITHUB_CLIENT_ID", "github-client-id")
    github = NoVerifiedEmailGithub()
    github.approved = True
    client = make_client(tmp_path, github)

    response = client.post("/api/auth/github/device/poll", json={"device_code": "device-secret"})
    assert response.status_code == 400
    assert "email verificado" in response.json()["detail"]


def test_password_account_registers_and_logs_in_by_email_or_username(tmp_path, monkeypatch):
    monkeypatch.delenv("DAIMON_GITHUB_CLIENT_ID", raising=False)
    database = tmp_path / "auth.sqlite3"
    client = make_client(tmp_path, FakeGithubClient())

    registered = client.post(
        "/api/auth/register",
        json={
            "email": " Lucas@Example.com ",
            "username": " Lucas.Mella ",
            "password": "correct-horse-battery",
            "name": "Lucas Mella",
        },
    )
    assert registered.status_code == 200
    body = registered.json()
    assert body["user"] == {
        "id": body["user"]["id"],
        "email": "lucas@example.com",
        "username": "lucas.mella",
        "name": "Lucas Mella",
    }
    assert body["user"]["id"].startswith("account:")

    by_email = client.post(
        "/api/auth/login",
        json={"identifier": "LUCAS@EXAMPLE.COM", "password": "correct-horse-battery"},
    )
    by_username = client.post(
        "/api/auth/login",
        json={"identifier": "LUCAS.MELLA", "password": "correct-horse-battery"},
    )
    assert by_email.status_code == 200
    assert by_username.status_code == 200
    assert by_email.json()["user"] == body["user"]
    assert by_username.json()["user"] == body["user"]

    with sqlite3.connect(database) as connection:
        password_hash, password_salt = connection.execute(
            "SELECT password_hash, password_salt FROM users WHERE email = ?",
            ("lucas@example.com",),
        ).fetchone()
    assert password_hash != "correct-horse-battery"
    assert "correct-horse-battery" not in password_hash
    assert password_salt


def test_password_auth_rejects_duplicates_and_wrong_password(tmp_path):
    client = make_client(tmp_path, FakeGithubClient())
    account = {
        "email": "lucas@example.com",
        "username": "lucas",
        "password": "safe-password",
    }
    assert client.post("/api/auth/register", json=account).status_code == 200

    duplicate_email = client.post(
        "/api/auth/register",
        json={**account, "username": "another-user"},
    )
    duplicate_username = client.post(
        "/api/auth/register",
        json={**account, "email": "another@example.com"},
    )
    wrong_password = client.post(
        "/api/auth/login",
        json={"identifier": "lucas", "password": "not-the-password"},
    )
    assert duplicate_email.status_code == 409
    assert duplicate_username.status_code == 409
    assert wrong_password.status_code == 401


def test_github_only_database_is_migrated_without_losing_sessions(tmp_path):
    database = tmp_path / "legacy.sqlite3"
    with sqlite3.connect(database) as connection:
        connection.executescript(
            """
            CREATE TABLE users (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                name TEXT,
                github_id TEXT NOT NULL UNIQUE,
                github_login TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE sessions (
                token_hash TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL
            );
            INSERT INTO users VALUES (
                'github:42', 'lucas@example.com', 'Lucas', '42', 'lucas', 1, 1
            );
            INSERT INTO sessions VALUES (
                'stored-hash', 'github:42', 1, 4102444800
            );
            """
        )

    store = AuthStore(database)
    with sqlite3.connect(database) as connection:
        columns = {row[1] for row in connection.execute("PRAGMA table_info(users)")}
        session = connection.execute("SELECT user_id FROM sessions").fetchone()
    assert {"username", "password_hash", "password_salt"}.issubset(columns)
    assert session == ("github:42",)
    assert (
        store.create_password_user(
            email="new@example.com",
            username="new-user",
            password="safe-password",
            name=None,
        ).username
        == "new-user"
    )
