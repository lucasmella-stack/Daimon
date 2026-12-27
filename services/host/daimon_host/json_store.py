"""Shared shell for the small JSON-file stores (device tokens, screened calls).

A personal tool keeps these as plain JSON files, so each store repeats the same
"read tolerantly, write with parent dirs" boilerplate; this centralizes it. The
caller still owns shape validation — these helpers only handle I/O and malformed
files.
"""

from __future__ import annotations

import json
from pathlib import Path


def read_json(path: Path, default: object) -> object:
    """Parse a JSON file, returning `default` if it's missing or malformed.

    Args:
        path: File to read.
        default: Value returned when the file is absent or not valid JSON.

    Returns:
        The parsed JSON (caller must validate its shape) or `default`.
    """
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def write_json(path: Path, data: object) -> None:
    """Write `data` as pretty UTF-8 JSON, creating parent dirs as needed."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
