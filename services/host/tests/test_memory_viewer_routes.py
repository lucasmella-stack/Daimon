"""Contract tests for Daimon's non-secret, read-only misMEM proxy."""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.mismem_client import MisMemViewerError
from daimon_host.routes.memory_viewer_routes import build_memory_viewer_router


class _ViewerStub:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict | None]] = []

    def viewer_json(self, endpoint: str, params: dict | None = None) -> dict:
        self.calls.append((endpoint, params))
        return {"endpoint": endpoint, "params": params}


def _client(viewer) -> TestClient:
    app = FastAPI()
    app.include_router(build_memory_viewer_router(viewer))
    return TestClient(app)


def test_memory_viewer_proxy_forwards_only_validated_queries() -> None:
    viewer = _ViewerStub()
    client = _client(viewer)

    assert client.get("/v1/memory/stats").json()["endpoint"] == "stats"
    response = client.get("/v1/memory/recent", params={"layer": "memory", "scope": "daimon", "limit": 8})
    assert response.status_code == 200
    assert viewer.calls[-1] == (
        "recent",
        {"layer": "memory", "scope": "daimon", "limit": 8},
    )


def test_memory_viewer_proxy_rejects_unknown_layer_without_upstream_call() -> None:
    viewer = _ViewerStub()
    client = _client(viewer)

    response = client.get("/v1/memory/recent", params={"layer": "secret"})

    assert response.status_code == 422
    assert viewer.calls == []


def test_memory_viewer_proxy_maps_safe_upstream_failure() -> None:
    class FailingViewer:
        def viewer_json(self, endpoint: str, params: dict | None = None) -> dict:
            raise MisMemViewerError("misMEM viewer is unavailable", status_code=503)

    response = _client(FailingViewer()).get("/v1/memory/stats")

    assert response.status_code == 503
    assert response.json() == {"detail": "misMEM viewer is unavailable"}
