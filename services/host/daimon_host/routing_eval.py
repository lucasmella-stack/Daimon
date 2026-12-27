"""Routing calibration harness — the Hesper measurement for the Bayesian cortex.

The binary router defers each tie to a small model. This harness asks the only
question Hesper cares about, with no spin: across a labelled set of requests,

  1. how often does the model break a tie correctly (the confusion matrix), and
  2. when the cortex asserts a confidence, is it earned (calibration / ECE)?

Transport-agnostic like `baseline.py`: it takes a `route` callable so it is
unit-testable without a server. The CLI wrapper in `scripts/run_routing_eval.py`
wires it to a running host's `/v1/route/bayes` endpoint.
"""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

# A router takes a user input and returns the cortex's decision for it:
#   {"spore": str | None, "path_confidence": float, "choices": [...]}
# matching the /v1/route/bayes response shape.
RouteFn = Callable[[str], dict]


@dataclass(frozen=True)
class RoutingCase:
    """One labelled routing request: the input and the spore it should reach."""

    input: str
    expected_spore: str


def load_cases(path: str | Path) -> list[RoutingCase]:
    """Load labelled routing cases from a JSONL file.

    Each line is `{"input": "...", "expected_spore": "..."}`.
    """
    cases: list[RoutingCase] = []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        data = json.loads(line)
        cases.append(RoutingCase(input=data["input"], expected_spore=data["expected_spore"]))
    return cases


def _bin_index(confidence: float, bins: int) -> int:
    """Bucket a confidence in [0, 1]; 1.0 falls into the last bin."""
    clamped = min(max(confidence, 0.0), 1.0)
    return min(int(clamped * bins), bins - 1)


def expected_calibration_error(rows: list[dict], bins: int = 10) -> dict:
    """Compute ECE and a per-bin reliability breakdown over evaluated rows.

    Mirrors `daimon_cortex::metrics::calibration` so the Python report and the
    Rust runtime agree on the definition. Returns the headline ECE plus the bins.
    """
    if not rows:
        return {"ece": 0.0, "bins": []}

    buckets: list[dict] = [{"count": 0, "conf_sum": 0.0, "correct": 0} for _ in range(bins)]
    for row in rows:
        idx = _bin_index(row["confidence"], bins)
        buckets[idx]["count"] += 1
        buckets[idx]["conf_sum"] += row["confidence"]
        buckets[idx]["correct"] += int(row["correct"])

    total = len(rows)
    ece = 0.0
    report_bins: list[dict] = []
    for i, bucket in enumerate(buckets):
        count = bucket["count"]
        mean_conf = bucket["conf_sum"] / count if count else 0.0
        accuracy = bucket["correct"] / count if count else 0.0
        if count:
            ece += (count / total) * abs(accuracy - mean_conf)
        report_bins.append(
            {
                "lower": i / bins,
                "upper": (i + 1) / bins,
                "count": count,
                "mean_confidence": round(mean_conf, 4),
                "accuracy": round(accuracy, 4),
            }
        )
    return {"ece": round(ece, 4), "bins": report_bins}


def evaluate(route: RouteFn, cases: list[RoutingCase], *, bins: int = 10) -> dict:
    """Route every case and report accuracy + calibration (evidence, no spin).

    For each case the resolved spore is compared to the label; `path_confidence`
    is the cortex's asserted confidence for that decision. The report is the raw
    rows plus accuracy, mean confidence, and ECE — everything needed to judge
    whether the cortex's confidences are honest.
    """
    rows: list[dict] = []
    for case in cases:
        result = route(case.input)
        resolved = result.get("spore")
        confidence = float(result.get("path_confidence", 0.0))
        correct = resolved == case.expected_spore
        rows.append(
            {
                "input": case.input,
                "expected": case.expected_spore,
                "resolved": resolved,
                "confidence": round(confidence, 4),
                "correct": correct,
            }
        )

    total = len(rows)
    passed = sum(1 for r in rows if r["correct"])
    mean_conf = sum(r["confidence"] for r in rows) / total if total else 0.0
    calibration = expected_calibration_error(rows, bins=bins)

    return {
        "ts": int(time.time()),
        "total": total,
        "passed": passed,
        "accuracy": round(passed / total, 4) if total else 0.0,
        "mean_confidence": round(mean_conf, 4),
        "ece": calibration["ece"],
        "bins": calibration["bins"],
        "rows": rows,
    }
