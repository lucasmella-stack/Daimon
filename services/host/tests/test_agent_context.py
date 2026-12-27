from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.agent_context import AgentContextStore, build_agent_context_router


def _client(tmp_path):
    app = FastAPI()
    store = AgentContextStore(tmp_path / "context")
    app.include_router(build_agent_context_router(store))
    return TestClient(app), store


def test_uploads_private_image_and_utf8_text_context(tmp_path):
    client, store = _client(tmp_path)
    png = b"\x89PNG\r\n\x1a\n" + b"minimal"
    image = client.post(
        "/v1/agent-context/attachments",
        files={"file": ("captura.png", png, "image/png")},
        data={"tenant_id": "personal"},
    )
    text = client.post(
        "/v1/agent-context/attachments",
        files={"file": ("error.txt", b"trace UTF-8", "text/plain")},
        data={"tenant_id": "personal"},
    )
    assert image.status_code == text.status_code == 201
    resolved = store.resolve_many([image.json()["id"], text.json()["id"]])
    assert [item["kind"] for item in resolved] == ["image", "text"]
    assert resolved[1]["data"] == b"trace UTF-8"


def test_rejects_svg_spoofed_images_and_oversized_text(tmp_path):
    client, _store = _client(tmp_path)
    svg = client.post(
        "/v1/agent-context/attachments",
        files={"file": ("attack.svg", b"<svg/>", "image/svg+xml")},
    )
    spoofed = client.post(
        "/v1/agent-context/attachments",
        files={"file": ("fake.png", b"not png", "image/png")},
    )
    oversized = client.post(
        "/v1/agent-context/attachments",
        files={"file": ("huge.txt", b"x" * (1024 * 1024 + 1), "text/plain")},
    )
    assert svg.status_code == spoofed.status_code == oversized.status_code == 400
