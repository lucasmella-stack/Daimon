"""Stdlib logging con formatter JSON opcional para integracion con journalctl/loki."""

from __future__ import annotations

import json
import logging
import os
import sys
import time
from typing import Any

_RESERVED = {
    "args",
    "msg",
    "levelname",
    "levelno",
    "pathname",
    "filename",
    "module",
    "exc_info",
    "exc_text",
    "stack_info",
    "lineno",
    "funcName",
    "created",
    "msecs",
    "relativeCreated",
    "thread",
    "threadName",
    "processName",
    "process",
    "name",
    "taskName",
    "message",
}


class JsonFormatter(logging.Formatter):
    """Emite cada record como una linea JSON estable y parseable."""

    def format(self, record: logging.LogRecord) -> str:
        ts = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(record.created))
        payload: dict[str, Any] = {
            "ts": f"{ts}.{int(record.msecs):03d}Z",
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        if record.exc_info:
            payload["exc"] = self.formatException(record.exc_info)
        for k, v in record.__dict__.items():
            if k in _RESERVED or k in payload or k.startswith("_"):
                continue
            try:
                json.dumps(v)
                payload[k] = v
            except (TypeError, ValueError):
                payload[k] = repr(v)
        return json.dumps(payload, ensure_ascii=False)


def configure_logging(default_level: str = "INFO") -> None:
    """Idempotente. Respeta DAIMON_LOG_FORMAT=text|json y DAIMON_LOG_LEVEL."""
    fmt = os.environ.get("DAIMON_LOG_FORMAT", "text").lower()
    level = os.environ.get("DAIMON_LOG_LEVEL", default_level).upper()
    root = logging.getLogger()
    if getattr(root, "_daimon_configured", False):
        return
    handler = logging.StreamHandler(stream=sys.stderr)
    if fmt == "json":
        handler.setFormatter(JsonFormatter())
    else:
        handler.setFormatter(
            logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s")
        )
    root.handlers = [handler]
    root.setLevel(level)
    root._daimon_configured = True  # type: ignore[attr-defined]
