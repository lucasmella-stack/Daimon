"""Tests for the push pipeline: device store, FCM sender (seamed), and the
/v1/devices + /v1/push endpoints."""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.device_store import Device, DeviceStore
from daimon_host.push_sender import PushSender
from daimon_host.routes.devices_routes import build_devices_router

# ─── DeviceStore ───────────────────────────────────────────────────────────


def test_register_adds_a_device(tmp_path):
    store = DeviceStore(tmp_path / "devices.json")
    assert store.register(Device(token="tok-1")) is True
    assert store.tokens() == ["tok-1"]


def test_register_is_idempotent_on_token(tmp_path):
    store = DeviceStore(tmp_path / "devices.json")
    store.register(Device(token="tok-1", label="phone"))
    added = store.register(Device(token="tok-1", label="phone-renamed"))
    assert added is False  # already existed
    devices = store.list()
    assert len(devices) == 1
    assert devices[0].label == "phone-renamed"  # refreshed


def test_unregister_removes_a_device(tmp_path):
    store = DeviceStore(tmp_path / "devices.json")
    store.register(Device(token="tok-1"))
    store.register(Device(token="tok-2"))
    assert store.unregister("tok-1") is True
    assert store.tokens() == ["tok-2"]
    assert store.unregister("nope") is False


def test_store_survives_a_corrupt_file(tmp_path):
    path = tmp_path / "devices.json"
    path.write_text("{ not json", encoding="utf-8")
    store = DeviceStore(path)
    assert store.list() == []  # falls back, doesn't raise


# ─── PushSender (seamed, no real FCM) ──────────────────────────────────────


def test_sender_no_ops_when_unconfigured():
    sender = PushSender()  # no service account, no seams
    assert sender.is_configured() is False
    result = sender.send_to_all(["tok-1"], "t", "b")
    assert result.sent == 0
    assert result.skipped_reason == "not_configured"


def test_sender_fans_out_to_all_tokens():
    posted: list[dict] = []
    sender = PushSender(
        post_fn=lambda _tok, _proj, message: posted.append(message),
        token_fn=lambda: "fake-access-token",
    )
    sender._project_id = "demo-project"  # skip loading a real SA file
    result = sender.send_to_all(["tok-1", "tok-2"], "Hola", "mensaje", {"n": 3})
    assert result.sent == 2
    assert posted[0]["token"] == "tok-1"
    assert posted[0]["notification"] == {"title": "Hola", "body": "mensaje"}
    assert posted[0]["data"] == {"n": "3"}  # coerced to string


def test_sender_collects_invalid_tokens_for_pruning():
    def flaky_post(_tok, _proj, message):
        if message["token"] == "stale":
            raise RuntimeError("404 UNREGISTERED")

    sender = PushSender(post_fn=flaky_post, token_fn=lambda: "t")
    sender._project_id = "demo"
    result = sender.send_to_all(["good", "stale"], "t", "b")
    assert result.sent == 1
    assert result.invalid_tokens == ["stale"]


# ─── Endpoints ─────────────────────────────────────────────────────────────


def _client(tmp_path, sender: PushSender | None = None) -> TestClient:
    app = FastAPI()
    app.include_router(build_devices_router(store=DeviceStore(tmp_path / "devices.json"), sender=sender))
    return TestClient(app)


def test_register_endpoint_persists_and_counts(tmp_path):
    client = _client(tmp_path)
    body = client.post("/v1/devices/register", json={"token": "abcdefgh12345678"}).json()
    assert body == {"registered": True, "new": True, "devices": 1}
    listing = client.get("/v1/devices").json()
    assert listing["count"] == 1
    assert listing["devices"][0]["token_suffix"] == "12345678"
    assert listing["push_configured"] is False


def test_push_test_endpoint_skips_when_unconfigured(tmp_path):
    client = _client(tmp_path)
    client.post("/v1/devices/register", json={"token": "tok-1"})
    body = client.post("/v1/push/test", json={}).json()
    assert body["sent"] == 0
    assert body["skipped_reason"] == "not_configured"


def test_push_test_prunes_invalid_tokens(tmp_path):
    def flaky_post(_tok, _proj, message):
        if message["token"] == "stale":
            raise RuntimeError("not found")

    sender = PushSender(post_fn=flaky_post, token_fn=lambda: "t")
    sender._project_id = "demo"
    client = _client(tmp_path, sender=sender)
    client.post("/v1/devices/register", json={"token": "good"})
    client.post("/v1/devices/register", json={"token": "stale"})

    body = client.post("/v1/push/test", json={"title": "Hi", "body": "yo"}).json()
    assert body["sent"] == 1
    assert body["invalid_pruned"] == 1
    # The stale token was pruned from the store.
    assert client.get("/v1/devices").json()["count"] == 1
