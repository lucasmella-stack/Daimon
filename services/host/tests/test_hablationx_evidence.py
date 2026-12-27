"""Evidencia de Hablationx: el id sale del contenido, es estable y detecta ediciones."""

from __future__ import annotations

import pytest

from daimon_host.hablationx.evidence import (
    Authority,
    Confidence,
    EvidenceLedger,
    EvidenceRecord,
    Limitation,
    canonical_json,
    sha256_hex,
)


def test_canonical_json_ordena_claves_y_no_deja_espacios():
    assert canonical_json({"b": 1, "a": {"z": 2, "y": "ñ"}}) == '{"a":{"y":"ñ","z":2},"b":1}'


def test_mismo_contenido_mismo_id_y_editar_lo_detecta():
    record = EvidenceRecord(
        subject="desktop",
        operation="click",
        params={"x": 10, "y": 20},
        result={"status": "done"},
        confidence=Confidence.OBSERVED,
        authority=Authority.OUR_RUN,
        limitations=(Limitation("screen", "se comprueba después"),),
        ts=123.0,
    )
    assert record.id == sha256_hex(canonical_json(record._canonical_payload()))
    twin = EvidenceRecord(
        subject="desktop",
        operation="click",
        params={"x": 10, "y": 20},
        result={"status": "done"},
        confidence=Confidence.OBSERVED,
        authority=Authority.OUR_RUN,
        limitations=(Limitation("screen", "se comprueba después"),),
        ts=123.0,
    )
    assert twin.id == record.id
    with pytest.raises(ValueError):
        EvidenceRecord(
            subject="desktop",
            operation="click",
            params={"x": 99},
            result={"status": "done"},
            id=record.id,
        )


def test_ledger_guarda_y_escribe_jsonl(tmp_path):
    path = tmp_path / "evidencia.jsonl"
    ledger = EvidenceLedger(path)
    record = ledger.record("desktop", "type", {"text": "hola"}, {"status": "done"}, ts=5.0)
    assert ledger.records == [record]
    line = path.read_text(encoding="utf-8").strip()
    assert '"operation":"type"' in line and record.id in line
