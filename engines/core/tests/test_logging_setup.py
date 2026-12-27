"""Tests del JsonFormatter (antes sin cobertura).

El formato JSON es el contrato con journalctl/loki: si una linea deja de ser JSON
valido, o se pierden los campos extra, el logging remoto se vuelve inutil.
"""

from __future__ import annotations

import json
import logging

from daimon_core.logging_setup import JsonFormatter


def _record(**extra: object) -> logging.LogRecord:
    record = logging.LogRecord(
        name="daimon.test",
        level=logging.WARNING,
        pathname=__file__,
        lineno=1,
        msg="fallo %s",
        args=("x",),
        exc_info=None,
    )
    for key, value in extra.items():
        setattr(record, key, value)
    return record


def test_json_formatter_emits_parseable_line() -> None:
    payload = json.loads(JsonFormatter().format(_record()))

    assert payload["level"] == "WARNING"
    assert payload["logger"] == "daimon.test"
    assert payload["msg"] == "fallo x"
    assert payload["ts"].endswith("Z")


def test_json_formatter_includes_extra_fields() -> None:
    payload = json.loads(JsonFormatter().format(_record(failed=["LLM", "misMEM"])))

    assert payload["failed"] == ["LLM", "misMEM"]


def test_json_formatter_repr_falls_back_for_unserializable_extra() -> None:
    payload = json.loads(JsonFormatter().format(_record(obj=object())))

    assert payload["obj"].startswith("<object object")


def test_json_formatter_includes_exception() -> None:
    try:
        raise ValueError("boom")
    except ValueError:
        import sys

        record = _record()
        record.exc_info = sys.exc_info()

    payload = json.loads(JsonFormatter().format(record))

    assert "ValueError: boom" in payload["exc"]
