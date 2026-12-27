"""Read-only misMEM viewer endpoints with server-side authentication."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from ..mismem_client import MisMemClient, MisMemViewerError

_LAYERS = {"episode", "memory", "trait"}


def build_memory_viewer_router(client: MisMemClient) -> APIRouter:
    router = APIRouter(prefix="/v1/memory", tags=["memory"])

    def fetch(endpoint: str, params: dict | None = None) -> dict:
        try:
            return client.viewer_json(endpoint, params)
        except MisMemViewerError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    @router.get("/stats")
    def stats() -> dict:
        return fetch("stats")

    @router.get("/recent")
    def recent(
        layer: str = "episode",
        scope: str | None = Query(default=None, max_length=120),
        limit: int = Query(default=50, ge=1, le=200),
    ) -> dict:
        if layer not in _LAYERS:
            raise HTTPException(status_code=422, detail="invalid memory layer")
        return fetch("recent", {"layer": layer, "scope": scope, "limit": limit})

    @router.get("/search")
    def search(
        q: str = Query(min_length=1, max_length=500),
        scope: str | None = Query(default=None, max_length=120),
        limit: int = Query(default=20, ge=1, le=50),
    ) -> dict:
        return fetch("search", {"q": q.strip(), "scope": scope, "limit": limit})

    return router
