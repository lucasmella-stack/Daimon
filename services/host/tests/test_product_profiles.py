"""Workbench/full release profiles: registry, API and actual router mounting."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from daimon_host.backends import StubBackend
from daimon_host.capabilities import resolve_product_profile
from daimon_host.server import create_app


def _route_paths(app) -> set[str]:
    paths: set[str] = set()

    def walk(routes) -> None:
        for route in routes:
            path = getattr(route, "path", "")
            if path:
                paths.add(path)
            nested = getattr(route, "routes", None)
            if nested is None:
                nested = getattr(getattr(route, "original_router", None), "routes", None)
            if nested:
                walk(nested)

    walk(app.routes)
    return paths


def _app(profile: str = "workbench"):
    return create_app(
        local_backend=StubBackend(),
        cloud_backend=None,
        profile=profile,
    )


def test_workbench_is_the_default(monkeypatch):
    monkeypatch.delenv("DAIMON_PROFILE", raising=False)
    profile = resolve_product_profile()
    assert profile.id == "workbench"
    assert profile.enabled_surfaces == {
        "home",
        "chat",
        "projects",
        "memory",
        "editor",
        "settings",
    }
    assert profile.module_enabled("agents")
    assert profile.module_enabled("spores")
    assert profile.module_enabled("projects")
    assert not profile.module_enabled("devices")


def test_full_profile_preserves_every_registered_module_and_surface():
    profile = resolve_product_profile("FULL")
    assert all(item["enabled"] for item in profile.as_dict()["modules"].values())
    assert all(item["enabled"] for item in profile.as_dict()["surfaces"].values())


def test_invalid_profile_fails_fast():
    with pytest.raises(ValueError, match="invalid DAIMON_PROFILE"):
        resolve_product_profile("workbenhc")


def test_workbench_mounts_core_tools_but_not_later_release_routers():
    paths = _route_paths(_app())
    assert "/v1/capabilities" in paths
    assert "/v1/chat/completions" in paths
    assert "/v1/editor/files" in paths
    assert "/v1/code/agent" in paths
    assert "/v1/browser/agent" in paths
    assert "/v1/spores" in paths
    assert "/v1/devices" not in paths


def test_capabilities_endpoint_reports_disabled_surfaces_and_requirements():
    body = TestClient(_app()).get("/v1/capabilities").json()
    assert body["profile"] == "workbench"
    assert body["surfaces"]["editor"]["enabled"] is True
    assert body["surfaces"]["radar"]["enabled"] is False
    assert body["modules"]["devices"]["enabled"] is False
    assert body["release_requirements"] == ["mismem", "cloud_provider", "api_key"]
    assert body["readiness"]["ready"] is False
    assert set(body["readiness"]["requirements"]) == {
        "mismem",
        "cloud_provider",
        "api_key",
    }
