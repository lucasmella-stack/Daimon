"""Unit tests for the routing calibration harness (transport-agnostic)."""

from __future__ import annotations

import pytest

from daimon_host.routing_eval import (
    RoutingCase,
    evaluate,
    expected_calibration_error,
    load_cases,
)


@pytest.fixture
def cases() -> list[RoutingCase]:
    return [
        RoutingCase(input="corré clippy", expected_spore="rust-tooling"),
        RoutingCase(input="hacé un commit", expected_spore="git-helper"),
    ]


def test_load_cases_reads_jsonl(tmp_path):
    path = tmp_path / "cases.jsonl"
    path.write_text(
        '{"input": "x", "expected_spore": "a"}\n\n{"input": "y", "expected_spore": "b"}\n',
        encoding="utf-8",
    )
    loaded = load_cases(path)
    assert [c.expected_spore for c in loaded] == ["a", "b"]


def test_evaluate_scores_a_perfect_router(cases):
    # A router that always resolves correctly with full confidence.
    def route(user_input: str) -> dict:
        spore = "rust-tooling" if "clippy" in user_input else "git-helper"
        return {"spore": spore, "path_confidence": 1.0}

    report = evaluate(route, cases)
    assert report["accuracy"] == 1.0
    assert report["passed"] == 2
    assert report["ece"] == 0.0


def test_evaluate_flags_a_wrong_resolution(cases):
    # Always picks the wrong spore, yet asserts high confidence -> bad calibration.
    def route(_: str) -> dict:
        return {"spore": "wrong", "path_confidence": 0.9}

    report = evaluate(route, cases)
    assert report["accuracy"] == 0.0
    assert report["ece"] == pytest.approx(0.9, abs=1e-9)


def test_evaluate_handles_a_missing_resolution(cases):
    # A deferred/empty route counts as incorrect, never crashes.
    report = evaluate(lambda _: {}, cases)
    assert report["accuracy"] == 0.0
    assert report["rows"][0]["resolved"] is None


def test_ece_is_zero_when_confidence_matches_accuracy():
    # 80% confidence, correct 8 of 10 times -> perfectly calibrated.
    rows = [{"confidence": 0.8, "correct": i < 8} for i in range(10)]
    result = expected_calibration_error(rows, bins=10)
    assert result["ece"] == pytest.approx(0.0, abs=1e-9)


def test_ece_detects_overconfidence():
    # Asserts 0.9 but right only half the time -> ECE ~0.4.
    rows = [{"confidence": 0.9, "correct": i < 5} for i in range(10)]
    result = expected_calibration_error(rows, bins=10)
    assert result["ece"] == pytest.approx(0.4, abs=1e-6)


def test_ece_empty_is_zero():
    assert expected_calibration_error([], bins=10)["ece"] == 0.0
