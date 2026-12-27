"""Minimal .env loader (dependency-free).

Loads ``KEY=VALUE`` lines from a ``.env`` file into ``os.environ`` without
overriding variables already present in the real environment. Keeps secrets out
of source: ``.env`` is gitignored; only ``.env.example`` is committed.
"""

from __future__ import annotations

import os
from pathlib import Path


def load_dotenv(path: str | Path | None = None) -> bool:
    """Load a .env file into os.environ. Returns True if a file was read.

    Existing environment variables win — the .env only fills in what is unset.
    """
    target = Path(path) if path else Path.cwd() / ".env"
    if not target.exists():
        return False

    for raw in target.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value
    return True
