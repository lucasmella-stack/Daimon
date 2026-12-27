"""Coding baseline harness — core logic (HumanEval / MBPP style).

Hesper "physical training": a repeatable, reproducible benchmark that measures
actual coding ability and reports pass@1 as-is (no spin). Transport-agnostic
(takes an `ask` callable) so it is unit-testable without a server.

SECURITY: `run_problem` executes model-generated code in a subprocess with a
timeout. Only run trusted benchmark problems (HumanEval/MBPP and your own); for
untrusted models prefer a container/VM. The subprocess + timeout is the same
isolation HumanEval's own harness uses, no more.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

AskFn = Callable[[str], str]

_FENCE = re.compile(r"```(?:python)?\s*\n(.*?)```", re.DOTALL)
# Column-0 constructs that mark the end of one solution. A base (non-instruct)
# model emits the answer then keeps going (re-defining, extra functions) until
# max tokens; these patterns start a new top-level line, so they never match the
# indented body of the function under test.
_STOP = ("\nclass ", "\ndef ", "\n#", "\nif __name__", "\nprint(", "\nassert ")


@dataclass(frozen=True)
class Problem:
    """A single benchmark problem (HumanEval/MBPP format)."""

    task_id: str
    prompt: str
    test: str
    entry_point: str


def load_problems(path: str | Path) -> list[Problem]:
    """Load problems from a JSONL file (HumanEval schema)."""
    problems: list[Problem] = []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        data = json.loads(line)
        problems.append(
            Problem(
                task_id=data["task_id"],
                prompt=data["prompt"],
                test=data["test"],
                entry_point=data["entry_point"],
            )
        )
    return problems


def extract_code(completion: str) -> str:
    """Pull code out of a model reply.

    Returns the fenced block if present; otherwise the text unchanged. Leading
    whitespace is preserved on the no-fence path because a body-only completion
    relies on its indentation.
    """
    match = _FENCE.search(completion)
    if match:
        return match.group(1).strip()
    return completion


def truncate_at_stop(text: str) -> str:
    """Cut a completion at the first new top-level construct.

    A base model continues past its answer until the token budget runs out; the
    trailing re-definitions would make the assembled program invalid Python. The
    function body is indented, so column-0 patterns only ever match the ramble.
    """
    cut = len(text)
    for pat in _STOP:
        idx = text.find(pat)
        if idx != -1:
            cut = min(cut, idx)
    return text[:cut]


def build_prompt(problem: Problem) -> str:
    """The instruction sent to the model for one problem."""
    return (
        "Completá esta función de Python. Devolvé solo el código, sin "
        f"explicaciones ni texto extra:\n\n{problem.prompt}"
    )


def assemble_program(problem: Problem, completion: str) -> str:
    """Build the runnable program: solution + test harness + check() call."""
    code = truncate_at_stop(extract_code(completion))
    # noqa SIM108: cada rama lleva su propio comentario; un ternario los dejaría
    # sueltos y ya no se sabría cuál explica qué.
    if f"def {problem.entry_point}" in code:  # noqa: SIM108
        body = code.lstrip("\n")  # full function returned
    else:
        body = problem.prompt + code  # body-only continuation; keep its indent
    return f"{body}\n\n{problem.test}\n\ncheck({problem.entry_point})\n"


def run_problem(problem: Problem, completion: str, *, timeout: float = 10.0) -> dict:
    """Execute the assembled program in a subprocess; return a result row."""
    program = assemble_program(problem, completion)
    started = time.perf_counter()
    with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8") as handle:
        handle.write(program)
        temp_path = handle.name

    try:
        proc = subprocess.run(
            [sys.executable, temp_path],
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        passed = proc.returncode == 0
        error = "" if passed else (proc.stderr.strip().splitlines()[-1:] or [""])[0]
    except subprocess.TimeoutExpired:
        passed, error = False, f"timeout >{timeout}s"
    finally:
        Path(temp_path).unlink(missing_ok=True)

    return {
        "task_id": problem.task_id,
        "passed": passed,
        "error": error,
        "duration_s": round(time.perf_counter() - started, 3),
    }


def evaluate(
    ask: AskFn,
    problems: list[Problem],
    *,
    timeout: float = 10.0,
    make_prompt: Callable[[Problem], str] = build_prompt,
) -> dict:
    """Run pass@1 over the problems and return a report (evidence + interpretation).

    `make_prompt` builds the per-problem input. Default is an instruction (for
    chat/instruct models); pass `lambda p: p.prompt` for a base completion model.
    """
    rows: list[dict] = []
    evidence: list[dict] = []

    for problem in problems:
        completion = ask(make_prompt(problem))
        evidence.append({"task_id": problem.task_id, "completion": completion})
        rows.append(run_problem(problem, completion, timeout=timeout))

    passed = sum(1 for r in rows if r["passed"])
    total = len(rows)
    return {
        "ts": int(time.time()),
        "total": total,
        "passed": passed,
        "pass_at_1": round(passed / total, 4) if total else 0.0,
        "rows": rows,
        "evidence": evidence,
    }
