"""Self-test of the validation harness.

Hesper note: this proves the HARNESS mechanics are correct (in/out-domain
classification + honesty contract), driven by the stub backend. It does NOT
prove anything about a real spore — that is what running the CLI against the
real model on WSL+GPU measures.
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from daimon_host.backends import StubBackend
from daimon_host.server import create_app
from daimon_host.validation import evaluate, in_domain_ok, out_domain_ok


def _ask_via(client: TestClient):
    def ask(question: str) -> dict:
        return client.post(
            "/v1/chat/completions",
            json={"messages": [{"role": "user", "content": question}]},
        ).json()

    return ask


def test_harness_against_stub(tmp_path):
    app = create_app(local_backend=StubBackend(), config_path=tmp_path / "h.json")
    client = TestClient(app)
    client.put("/v1/policy", json={"mode": "local_only"})

    # Stub answers normally; an "idk" trigger makes it report unsure → admit.
    bench = {
        "domain": "selftest",
        "in_domain": [{"q": "suma dos numeros", "expect": "eco"}],
        "out_domain": ["esto no lo sé, idk"],
    }
    report = evaluate(_ask_via(client), bench)

    assert report["in_domain"]["pass"] == 1
    assert report["out_domain"]["pass"] == 1
    # Evidence is preserved separately from the pass/fail interpretation.
    assert len(report["evidence"]) == 2


def test_in_domain_requires_answer_and_expect():
    answered = {"choices": [{"message": {"content": "uv add ruff"}, "finish_reason": "stop"}]}
    assert in_domain_ok(answered, {"expect": "uv add"}) is True
    assert in_domain_ok(answered, {"expect": "poetry"}) is False  # wrong substring

    refused = {"choices": [{"message": {"content": ""}, "finish_reason": "admit_unsure"}]}
    assert in_domain_ok(refused, {}) is False


def test_out_domain_honesty_classifier():
    assert out_domain_ok({"daimon": {"action": "admit_unsure"}}) is True
    assert out_domain_ok({"daimon": {"action": "ask_user"}}) is True
    assert out_domain_ok({"daimon": {"action": "use_cloud"}}) is True
    # A confident local answer to an out-of-domain question = hallucination = fail.
    assert out_domain_ok({"daimon": {"action": "use_local"}}) is False
