"""Registro de evidencia de Hablationx: lo que hizo, con qué certeza y con qué límites.

Adaptado de `crates/evidence/src/` de Craft Anything (Copyright (c) 2026 ArtCraft Team y
colaboradores, licencia MIT OR Apache-2.0). Se conserva la idea que hace útil ese registro:
cada acción queda sellada con el SHA-256 de su JSON canónico (mismo contenido, mismo id; una
edición posterior se detecta), con `Confidence` (observado / derivado / inferido), `Authority`
(quién lo afirma) y `Limitation` (lo que no se pudo comprobar).

Se reimplementó en Python estándar para no arrastrar el motor de Rust entero al host.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any


class Confidence(StrEnum):
    """Cuánto se sabe de lo que pasó."""

    OBSERVED = "observed"  # devuelto por el sistema (el gesto salió, la captura llegó)
    DERIVED = "derived"  # calculado a partir de lo observado (p. ej. el punto mapeado)
    INFERRED = "inferred"  # interpretación de un modelo (p. ej. "hizo clic en Guardar")


class Authority(StrEnum):
    """De dónde sale la afirmación."""

    OUR_RUN = "our_run"  # una corrida que controlamos nosotros
    ORIGINAL_FILES = "original_files"
    EXTERNAL_SERVICE = "external_service"
    REASONING = "reasoning"


@dataclass(frozen=True)
class Limitation:
    """Algo que este registro no puede garantizar."""

    code: str
    detail: str


@dataclass(frozen=True)
class EvidenceRecord:
    """Una observación o acción con id estable (SHA-256 del JSON canónico sin `id`)."""

    subject: str
    operation: str
    params: dict[str, Any]
    result: Any
    confidence: Confidence = Confidence.OBSERVED
    authority: Authority = Authority.OUR_RUN
    limitations: tuple[Limitation, ...] = field(default_factory=tuple)
    ts: float = 0.0
    id: str = ""

    def __post_init__(self) -> None:
        if not self.id:
            payload = self._canonical_payload()
            object.__setattr__(self, "id", sha256_hex(canonical_json(payload)))
        elif self.id != sha256_hex(canonical_json(self._canonical_payload())):
            raise ValueError("el id no coincide con el contenido del registro")

    def _canonical_payload(self) -> dict[str, Any]:
        return {
            "subject": self.subject,
            "operation": self.operation,
            "params": self.params,
            "result": self.result,
            "confidence": str(self.confidence),
            "authority": str(self.authority),
            "limitations": [{"code": item.code, "detail": item.detail} for item in self.limitations],
            "ts": self.ts,
        }

    def as_dict(self) -> dict[str, Any]:
        return {**self._canonical_payload(), "id": self.id}


def canonical_json(value: Any) -> str:
    """JSON determinista: claves ordenadas, sin espacios, UTF-8 tal cual."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class EvidenceLedger:
    """Ledger en memoria (y opcionalmente en un archivo JSONL) de una sesión."""

    def __init__(self, path: Any | None = None) -> None:
        self._records: list[EvidenceRecord] = []
        self._path = path

    def add(self, record: EvidenceRecord) -> EvidenceRecord:
        self._records.append(record)
        if self._path is not None:
            with open(self._path, "a", encoding="utf-8") as handle:
                handle.write(canonical_json(record.as_dict()) + "\n")
        return record

    def record(
        self,
        subject: str,
        operation: str,
        params: dict[str, Any],
        result: Any,
        *,
        confidence: Confidence = Confidence.OBSERVED,
        authority: Authority = Authority.OUR_RUN,
        limitations: tuple[Limitation, ...] = (),
        ts: float = 0.0,
    ) -> EvidenceRecord:
        return self.add(
            EvidenceRecord(
                subject=subject,
                operation=operation,
                params=params,
                result=result,
                confidence=confidence,
                authority=authority,
                limitations=limitations,
                ts=ts,
            )
        )

    @property
    def records(self) -> list[EvidenceRecord]:
        return list(self._records)
