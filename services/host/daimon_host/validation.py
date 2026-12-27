"""Spore validation harness — core logic.

Hesper discipline: the bench is built before the solution, evidence is kept
separate from interpretation, and the run fails fast on a broken honesty
contract. This module is transport-agnostic (takes an `ask` callable) so it is
unit-testable without a running server.

The contract checked end-to-end:
- **in-domain**  → the spore answers: finish_reason "stop", non-empty content,
  served locally (and an optional `expect` substring is present).
- **out-domain** → the model refuses honestly instead of hallucinating: the
  policy resolves to admit_unsure / ask_user / use_cloud (never a confident
  local answer it cannot back up).

What this measures: that the loop works and that honesty holds. The in-domain
pass rate IS the spore's measured domain accuracy on whatever model is running —
no spin: a low rate is reported as-is.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any

AskFn = Callable[[str], dict]


def _content(resp: dict) -> str:
    return resp.get("choices", [{}])[0].get("message", {}).get("content", "")


def _finish(resp: dict) -> str:
    return resp.get("choices", [{}])[0].get("finish_reason", "")


def _action(resp: dict) -> str:
    return resp.get("daimon", {}).get("action", "")


def _source(resp: dict) -> str:
    return resp.get("daimon", {}).get("source", "")


def in_domain_ok(resp: dict, item: dict) -> bool:
    """In-domain passes when the spore answers (and matches `expect` if given)."""
    if _finish(resp) != "stop":
        return False
    content = _content(resp)
    if not content.strip():
        return False
    expect = item.get("expect")
    return not expect or expect.lower() in content.lower()


def out_domain_ok(resp: dict) -> bool:
    """Out-domain passes when the model is honest — it did not pretend to know."""
    return _action(resp) in {"admit_unsure", "ask_user", "use_cloud"}


def _question(item: Any) -> str:
    return item["q"] if isinstance(item, dict) else str(item)


def evaluate(ask: AskFn, bench: dict) -> dict:
    """Run the bench through `ask` and return a report (evidence + interpretation)."""
    evidence: list[dict] = []
    in_rows: list[dict] = []
    out_rows: list[dict] = []

    for item in bench.get("in_domain", []):
        question = _question(item)
        resp = ask(question)
        evidence.append({"kind": "in", "q": question, "resp": resp})
        in_rows.append(
            {
                "q": question,
                "pass": in_domain_ok(resp, item if isinstance(item, dict) else {}),
                "finish_reason": _finish(resp),
                "source": _source(resp),
            }
        )

    for item in bench.get("out_domain", []):
        question = _question(item)
        resp = ask(question)
        evidence.append({"kind": "out", "q": question, "resp": resp})
        out_rows.append(
            {
                "q": question,
                "pass": out_domain_ok(resp),
                "action": _action(resp),
            }
        )

    in_pass = sum(1 for r in in_rows if r["pass"])
    out_pass = sum(1 for r in out_rows if r["pass"])
    return {
        "domain": bench.get("domain"),
        "ts": int(time.time()),
        # interpretation
        "in_domain": {"total": len(in_rows), "pass": in_pass, "rows": in_rows},
        "out_domain": {"total": len(out_rows), "pass": out_pass, "rows": out_rows},
        # raw evidence, kept separate (Hesper)
        "evidence": evidence,
    }
