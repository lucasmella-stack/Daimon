"""Valida esquema, unicidad y cobertura de los datasets de routing."""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path
from typing import TypedDict


ROOT = Path(__file__).resolve().parent.parent
EVAL = ROOT / "eval"


class RoutingCase(TypedDict):
    input: str
    expected_domain: str | None


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def load_cases(path: Path) -> list[RoutingCase]:
    cases: list[RoutingCase] = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        raw = json.loads(line)
        require(set(raw) == {"input", "expected_domain"}, f"Schema inválido en {path.name}:{line_number}")
        require(isinstance(raw["input"], str) and bool(raw["input"].strip()), f"Input vacío en {path.name}:{line_number}")
        domain = raw["expected_domain"]
        require(domain is None or isinstance(domain, str), f"Dominio inválido en {path.name}:{line_number}")
        cases.append(raw)
    return cases


baseline = load_cases(EVAL / "spore_routing_cases.jsonl")
idott = load_cases(EVAL / "spore_routing_idott_cases.jsonl")
all_cases = baseline + idott
manifest = json.loads((ROOT / "services" / "host-rs" / "spores_manifest.json").read_text(encoding="utf-8"))
manifest_domains = {spore["domain"] for spore in manifest["spores"]}

# El N=105 es un artefacto publicado; ampliarlo en sitio rompería reproducibilidad.
require(len(baseline) == 105, "El snapshot histórico debe conservar N=105")
baseline_counts = Counter(case["expected_domain"] for case in baseline)
require(baseline_counts[None] == 15, "El snapshot debe conservar 15 casos off-domain")
require(all(count == 5 for domain, count in baseline_counts.items() if domain is not None), "Baseline desbalanceado")
require(len(idott) == 5 and {case["expected_domain"] for case in idott} == {"idott"}, "Suite idott inválida")

normalized_inputs = [case["input"].casefold().strip() for case in all_cases]
require(len(normalized_inputs) == len(set(normalized_inputs)), "Hay inputs duplicados")
covered_domains = {case["expected_domain"] for case in all_cases if case["expected_domain"] is not None}
require(covered_domains == manifest_domains, f"Cobertura distinta al manifest: {sorted(manifest_domains - covered_domains)}")

print(f"OK: {len(all_cases)} casos únicos, {len(covered_domains)} dominios y 15 off-domain.")
