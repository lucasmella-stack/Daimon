"""Tests for the spore-backed backend (no torch / GPU required)."""

from __future__ import annotations

from daimon_host.backends import ChatMessage, SporeBackend, build_local_backend
from daimon_host.backends.spore import _is_unsure


def _msgs(text: str) -> list[ChatMessage]:
    return [ChatMessage(role="user", content=text)]


def test_answer_maps_to_confident_result():
    """Happy path: a real answer → content set, not unsure."""
    backend = SporeBackend("fake.spore", ask_fn=lambda q: f"respuesta sobre: {q}")
    result = backend.generate(_msgs("cómo uso uv?"))
    assert result.unsure is False
    assert result.content == "respuesta sobre: cómo uso uv?"
    assert result.confidence is None


def test_i_dont_know_maps_to_unsure():
    """Edge: strict-mode 'I don't know.' → unsure=True, empty content."""
    backend = SporeBackend("fake.spore", ask_fn=lambda _q: "I don't know.")
    result = backend.generate(_msgs("algo fuera del manual"))
    assert result.unsure is True
    assert result.content == ""
    assert result.confidence == 0.1


def test_is_unsure_recognizes_variants():
    assert _is_unsure("I don't know.")
    assert _is_unsure("  no lo sé  ")
    assert _is_unsure("")
    assert not _is_unsure("uv add installs a package")


def test_unavailable_without_root(monkeypatch):
    """Without a configured ParasitCortex root, load() degrades cleanly."""
    monkeypatch.delenv("DAIMON_PARASITCORTEX_ROOT", raising=False)
    backend = SporeBackend("fake.spore")
    assert backend.available() is False


def test_factory_falls_back_to_stub_without_env(monkeypatch):
    """No spore and no general endpoint → host boots on the stub backend."""
    monkeypatch.delenv("DAIMON_SPORE_PATH", raising=False)
    monkeypatch.delenv("DAIMON_LLM_BASE_URL", raising=False)
    backend, status = build_local_backend()
    assert backend.name == "stub"
    assert "stub" in status


def test_question_includes_system_context() -> None:
    from daimon_host.backends.base import ChatMessage
    from daimon_host.backends.spore import SporeBackend

    q = SporeBackend._question_from(
        [
            ChatMessage(role="system", content="Live data: keys at home, battery 80%."),
            ChatMessage(role="user", content="where are my keys?"),
        ]
    )
    assert q.startswith("Live data:") and q.endswith("where are my keys?")


def test_question_without_system_is_just_the_user_turn() -> None:
    from daimon_host.backends.base import ChatMessage
    from daimon_host.backends.spore import SporeBackend

    q = SporeBackend._question_from([ChatMessage(role="user", content="hola")])
    assert q == "hola"
