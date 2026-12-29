"""Archivos que sólo lee la persona: claves y configuración con la clave de la nube."""

from __future__ import annotations

import contextlib
import json
import os
import tempfile
from pathlib import Path

from .procesos import swap


def private_json_write(path: Path, payload: object) -> None:
    """Atomically persist JSON without a world-readable creation window."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    temporary = Path(temporary_name)
    try:
        if hasattr(os, "fchmod"):
            os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(payload, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        swap(temporary, path)
        os.chmod(path, 0o600)
    except BaseException:
        with contextlib.suppress(OSError):
            os.close(fd)
        temporary.unlink(missing_ok=True)
        raise
