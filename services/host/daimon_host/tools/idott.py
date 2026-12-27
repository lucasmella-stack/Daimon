"""iDott locator as a daimon tool — the first fusion of the two systems.

Asks the iDott Express API (Bearer JWT) for the user's iTags and answers
"where is X": fuzzy name match, location + battery + last update. Transport is
seam-injected so tests never open a socket.

Env:
    DAIMON_IDOTT_API_URL: e.g. http://localhost:3001 (the Express server).
    DAIMON_IDOTT_TOKEN: JWT from /api/auth/login.
"""

from __future__ import annotations

import json
import os
import urllib.request
from collections.abc import Callable

from .registry import Tool, ToolError

# Seam: (url, bearer_token) -> parsed JSON body.
FetchFn = Callable[[str, str], dict]

DEFAULT_TIMEOUT_SECS = 8.0


def _http_fetch(url: str, token: str) -> dict:
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(req, timeout=DEFAULT_TIMEOUT_SECS) as resp:  # noqa: S310
        return json.loads(resp.read().decode("utf-8"))


def _summarize(tag: dict) -> dict:
    """The fields an assistant needs to answer 'where is it?'."""
    return {
        "name": tag.get("name"),
        "latitude": tag.get("latitude") or tag.get("lat"),
        "longitude": tag.get("longitude") or tag.get("lng"),
        "battery": tag.get("battery") or tag.get("battery_level"),
        "updated_at": tag.get("updated_at") or tag.get("last_seen"),
        "alerts_enabled": tag.get("alerts_enabled"),
    }


def build_idott_tool(fetch_fn: FetchFn | None = None) -> Tool | None:
    """Build the locate tool, or None when iDott is not configured.

    A missing env config means the tool simply doesn't exist in the registry —
    the host boots identically with or without an iDott deployment nearby.
    """
    base = os.environ.get("DAIMON_IDOTT_API_URL")
    token = os.environ.get("DAIMON_IDOTT_TOKEN")
    if fetch_fn is None and (not base or not token):
        return None
    fetch = fetch_fn or _http_fetch
    base_url = (base or "http://localhost:3001").rstrip("/")
    bearer = token or ""

    def locate(params: dict) -> dict:
        try:
            body = fetch(f"{base_url}/api/itags", bearer)
        except Exception as exc:  # noqa: BLE001 — upstream down is a tool-level error
            raise ToolError(f"iDott API unreachable: {exc}") from exc
        tags = body.get("itags", [])
        query = params.get("query", "").strip().lower()
        if not query:
            return {"itags": [_summarize(t) for t in tags]}
        matches = [t for t in tags if query in str(t.get("name", "")).lower()]
        if not matches:
            return {"itags": [], "message": f"No iTag matches {query!r}"}
        return {"itags": [_summarize(t) for t in matches]}

    return Tool(
        name="idott_locate",
        description=(
            "Locate the user's tracked objects (iDott iTags): position, battery "
            "and last update. Empty query lists everything."
        ),
        parameters={
            "properties": {"query": {"type": "string", "description": "Object name to find (optional)."}},
            "required": [],
        },
        executor=locate,
        keywords=("idott", "itag", "localiza", "locate", "rastrea", "tracker"),
    )
