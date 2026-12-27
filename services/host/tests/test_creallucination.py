"""Tests for the cre-allucination integration cable.

Both seams (HTTP transport and the model backend) are faked, so the full
request -> decide -> inject -> answer flow is exercised with no socket and no GPU.
"""

from __future__ import annotations

from pathlib import Path

from daimon_host.backends.base import BackendResult, ChatMessage
from daimon_host.creallucination import (
    CreAllucinationClient,
    SporeDecision,
    SporeRouter,
)


class FakeBackend:
    """A SporeBackend-shaped double that records what was loaded and asked."""

    name = "fake"
    model_id = "fake-model"

    def __init__(self) -> None:
        self.loaded_spores: list[Path] | None = None
        self.generated: list[ChatMessage] | None = None
        self.update_calls = 0

    def update_spores(self, paths: list[Path]) -> None:
        self.loaded_spores = paths
        self.update_calls += 1

    def generate(self, messages: list[ChatMessage]) -> BackendResult:
        self.generated = messages
        return BackendResult(content="ok", model_id=self.model_id)


# --- SporeDecision -----------------------------------------------------------


def test_decision_parses_an_inject_response() -> None:
    d = SporeDecision.from_response({"action": "inject", "spore": "uv_qwen15b", "domain": "uv", "confidence": 0.8})
    assert d.injects
    assert d.spore == "uv_qwen15b"
    assert d.domain == "uv"


def test_decision_parses_an_abstain_response() -> None:
    d = SporeDecision.from_response({"action": "abstain", "reason": "high_entropy"})
    assert not d.injects
    assert d.reason == "high_entropy"


def test_decision_without_spore_does_not_inject() -> None:
    # Defensive: an "inject" action with no spore name must not try to load.
    d = SporeDecision.from_response({"action": "inject"})
    assert not d.injects


# --- CreAllucinationClient ---------------------------------------------------


def test_select_posts_input_and_parses_decision() -> None:
    calls: list[tuple[str, dict]] = []

    def fake_post(url: str, payload: dict) -> dict:
        calls.append((url, payload))
        return {"action": "inject", "spore": "uv_qwen15b", "domain": "uv", "candidates": 4}

    client = CreAllucinationClient("http://host:8080/", post_fn=fake_post)
    decision = client.select("how do I use uv")

    assert decision.injects
    assert calls[0][0] == "http://host:8080/v1/spore/select"
    assert calls[0][1] == {"input": "how do I use uv"}


def test_confirm_posts_the_observation() -> None:
    calls: list[tuple[str, dict]] = []

    def fake_post(url: str, payload: dict) -> dict:
        calls.append((url, payload))
        return {}

    client = CreAllucinationClient("http://host:8080", post_fn=fake_post)
    client.confirm(2, was_correct=True)

    assert calls[0][0] == "http://host:8080/v1/spore/confirm"
    assert calls[0][1] == {"spore_index": 2, "was_correct": True}


# --- SporeRouter -------------------------------------------------------------


def _client_returning(response: dict) -> CreAllucinationClient:
    return CreAllucinationClient("http://h", post_fn=lambda _url, _p: response)


def test_router_injects_the_chosen_spore(tmp_path: Path) -> None:
    (tmp_path / "uv_qwen15b.spore").write_bytes(b"x")  # dummy artifact
    backend = FakeBackend()
    router = SporeRouter(
        _client_returning({"action": "inject", "spore": "uv_qwen15b", "domain": "uv"}),
        backend,
        tmp_path,
    )

    result = router.answer("how do I use uv")

    assert backend.loaded_spores == [tmp_path / "uv_qwen15b.spore"]
    assert backend.generated == [ChatMessage(role="user", content="how do I use uv")]
    assert result.content == "ok"


def test_router_abstain_answers_from_the_base_model(tmp_path: Path) -> None:
    backend = FakeBackend()
    router = SporeRouter(
        _client_returning({"action": "abstain", "reason": "high_entropy"}),
        backend,
        tmp_path,
    )

    router.answer("what time is it in Tokyo")

    assert backend.loaded_spores == []  # no spore -> base model


def test_router_falls_back_to_base_when_the_spore_file_is_missing(tmp_path: Path) -> None:
    # The decision names a spore, but the artifact isn't on disk.
    backend = FakeBackend()
    router = SporeRouter(
        _client_returning({"action": "inject", "spore": "ghost", "domain": "x"}),
        backend,
        tmp_path,
    )

    router.answer("anything")

    assert backend.loaded_spores == []  # missing artifact -> base, never crash


def test_select_and_load_skips_reinjecting_the_same_spore(tmp_path: Path) -> None:
    (tmp_path / "uv_qwen15b.spore").write_bytes(b"x")
    backend = FakeBackend()
    router = SporeRouter(
        _client_returning({"action": "inject", "spore": "uv_qwen15b", "domain": "uv"}),
        backend,
        tmp_path,
    )

    router.select_and_load("how do I use uv")
    router.select_and_load("more uv questions")

    assert backend.update_calls == 1  # loaded once, not re-injected every turn


def test_select_and_load_reloads_when_the_spore_changes(tmp_path: Path) -> None:
    (tmp_path / "uv_qwen15b.spore").write_bytes(b"x")
    (tmp_path / "polars_qwen15b.spore").write_bytes(b"x")
    backend = FakeBackend()
    decisions = iter(
        [
            {"action": "inject", "spore": "uv_qwen15b", "domain": "uv"},
            {"action": "inject", "spore": "polars_qwen15b", "domain": "polars"},
        ]
    )
    client = CreAllucinationClient("http://h", post_fn=lambda _u, _p: next(decisions))
    router = SporeRouter(client, backend, tmp_path)

    router.select_and_load("uv question")
    router.select_and_load("polars question")

    assert backend.update_calls == 2
    assert backend.loaded_spores == [tmp_path / "polars_qwen15b.spore"]


def test_router_resolves_a_name_already_ending_in_spore(tmp_path: Path) -> None:
    (tmp_path / "polars_qwen15b.spore").write_bytes(b"x")
    backend = FakeBackend()
    router = SporeRouter(
        _client_returning({"action": "inject", "spore": "polars_qwen15b.spore", "domain": "polars"}),
        backend,
        tmp_path,
    )

    router.answer("lazyframe select in polars")

    assert backend.loaded_spores == [tmp_path / "polars_qwen15b.spore"]


def test_resync_forces_a_reload_after_external_spore_mutation(tmp_path: Path) -> None:
    (tmp_path / "uv_qwen15b.spore").write_bytes(b"x")
    backend = FakeBackend()
    router = SporeRouter(
        _client_returning({"action": "inject", "spore": "uv_qwen15b", "domain": "uv"}),
        backend,
        tmp_path,
    )

    router.select_and_load("how do I use uv")
    # Something mutates the backend behind the router's back (A/B base arm).
    backend.update_spores([])
    router.select_and_load("more uv")  # same spore -> would normally skip
    assert backend.loaded_spores == []  # stale: the router didn't know

    router.resync()
    router.select_and_load("more uv again")
    assert backend.loaded_spores == [tmp_path / "uv_qwen15b.spore"]  # reloaded
