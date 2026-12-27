"""El extracto de un machete de herramienta: datos exactos + las secciones que responden."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from daimon_host import chat_pipeline as cp
from daimon_host import docs_cache
from daimon_host.backends import ChatMessage
from daimon_host.docs_cache import MAX_SECTION_CHARS, RETRY_AFTER_FAILURE_SECS, DocsCache, split_machete

MACHETE = """# uv (Astral) — Reference manual

## Canonical facts (key = value)

- uv.install.dir = ~/.local/bin

## Installation

curl -LsSf https://astral.sh/uv/install.sh | sh

## Managing dependencies

uv add requests ; uv add --dev pytest ; uv remove requests

## Lock file

uv lock writes uv.lock ; uv sync installs from it
"""

WORDS = ["install", "curl", "add", "dev", "pytest", "remove", "lock", "sync", "dependencia", "desarrollo"]


def fake_embed(calls: list[int] | None = None):
    """Bolsa de palabras: alcanza para que «dependencia de desarrollo» se parezca a `uv add --dev`."""

    def embed(texts: list[str]) -> np.ndarray:
        if calls is not None:
            calls.append(len(texts))
        rows = []
        for text in texts:
            low = text.lower()
            vec = [float(word in low) for word in WORDS]
            if "dependencia" in low or "desarrollo" in low:
                vec[WORDS.index("add")] = vec[WORDS.index("dev")] = 1.0
            rows.append(vec)
        return np.array(rows, dtype=np.float32) + 1e-3

    return embed


@pytest.fixture(autouse=True)
def _excerpts_on(monkeypatch: pytest.MonkeyPatch) -> None:
    # conftest los apaga para el resto de la suite.
    monkeypatch.setenv("DAIMON_DOCS_EXCERPT", "1")


def cache(tmp_path: Path, embed=None) -> DocsCache:
    corpora = tmp_path / "corpora"
    corpora.mkdir(exist_ok=True)
    (corpora / "uv_corpus.md").write_text(MACHETE, encoding="utf-8")
    (corpora / "daimon_corpus.md").write_text(MACHETE, encoding="utf-8")
    return DocsCache(corpora=corpora, cache_dir=tmp_path / "vec", embed=embed or fake_embed())


def test_split_keeps_the_title_the_facts_and_one_piece_per_section() -> None:
    machete = split_machete(MACHETE)
    assert machete.title.startswith("# uv")
    assert machete.facts.startswith("## Canonical facts") and "~/.local/bin" in machete.facts
    assert [s.splitlines()[0] for s in machete.sections] == [
        "## Installation",
        "## Managing dependencies",
        "## Lock file",
    ]


def test_a_long_section_is_cut_by_paragraphs_keeping_its_heading() -> None:
    long = "# t\n\n## Big\n\n" + "\n\n".join("p" * 600 for _ in range(6))
    sections = split_machete(long).sections
    assert len(sections) > 1 and all(len(s) <= MAX_SECTION_CHARS + 20 for s in sections)
    assert sections[1].startswith("## Big (sigue)")


def test_the_excerpt_carries_the_facts_and_the_section_that_answers(tmp_path: Path) -> None:
    out = cache(tmp_path).excerpt("uv", "¿cómo agrego una dependencia de desarrollo?", sections=1)
    assert out is not None
    assert "~/.local/bin" in out and "uv add --dev pytest" in out
    assert "curl -LsSf" not in out and "uv lock" not in out


def test_vectors_are_computed_once_per_machete_version(tmp_path: Path) -> None:
    calls: list[int] = []
    cache(tmp_path, fake_embed(calls)).excerpt("uv", "lock")
    cache(tmp_path, fake_embed(calls)).excerpt("uv", "lock")
    # Primera vez: 3 secciones + la pregunta. Segunda: sólo la pregunta (los vectores, de disco).
    assert calls == [3, 1, 1]


def test_without_embeddings_the_whole_machete_is_used(tmp_path: Path) -> None:
    def broken(_texts: list[str]) -> np.ndarray:
        raise OSError("el sidecar de embeddings no contesta")

    assert cache(tmp_path, broken).excerpt("uv", "lock") is None


def test_daimon_own_machetes_are_never_cut(tmp_path: Path) -> None:
    assert cache(tmp_path).excerpt("daimon", "lock") is None


def test_it_can_be_turned_off_to_measure(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_DOCS_EXCERPT", "0")
    assert cache(tmp_path).excerpt("uv", "lock") is None


def _inject(monkeypatch: pytest.MonkeyPatch, excerpt: str | None) -> str:
    monkeypatch.setattr(cp, "_fetch_tool_knowledge", lambda _q: ("MANUAL ENTERO", "git_manual"))
    # raising=False: el experto nativo puede no estar y este test tiene que andar con y sin él.
    monkeypatch.setattr(cp, "get_native_expert", lambda: SimpleNamespace(answer=lambda _d, _q: None), raising=False)
    asked: list[str] = []
    monkeypatch.setattr(
        cp,
        "get_docs_cache",
        lambda: SimpleNamespace(excerpt=lambda lib, _q: asked.append(lib) or excerpt),
    )
    msgs, routed = cp._inject_knowledge([ChatMessage(role="user", content="¿cómo deshago el último commit?")])
    assert routed == "git_manual" and asked == ["git"]
    return msgs[0].content


def test_the_chat_gets_the_excerpt_instead_of_the_whole_manual(monkeypatch: pytest.MonkeyPatch) -> None:
    content = _inject(monkeypatch, "EXTRACTO")
    assert "EXTRACTO" in content and "MANUAL ENTERO" not in content


def test_without_an_excerpt_the_chat_gets_the_whole_manual_as_before(monkeypatch: pytest.MonkeyPatch) -> None:
    assert "MANUAL ENTERO" in _inject(monkeypatch, None)


def test_a_paragraph_longer_than_the_cap_is_cut_by_lines() -> None:
    table = "\n".join(f"| fila {i} | " + "x" * 80 + " |" for i in range(60))
    sections = split_machete(f"# t\n\n## Tabla\n\n{table}").sections
    assert len(sections) > 1 and all(len(s) <= MAX_SECTION_CHARS + 20 for s in sections)


def test_a_single_line_longer_than_the_cap_is_split_not_dropped() -> None:
    line = "uv " + " ".join(f"--flag-{i}" for i in range(600))
    sections = split_machete(f"# t\n\n## Flags\n\n{line}").sections
    assert all(len(s) <= MAX_SECTION_CHARS + 20 for s in sections)
    assert "--flag-599" in "".join(sections)


def test_a_broken_vectors_file_is_recomputed_not_kept(tmp_path: Path) -> None:
    calls: list[int] = []
    cache(tmp_path, fake_embed(calls)).excerpt("uv", "lock")
    stored = next((tmp_path / "vec").glob("uv-*.npy"))
    stored.write_bytes(b"medio archivo")
    calls.clear()
    assert cache(tmp_path, fake_embed(calls)).excerpt("uv", "lock") is not None
    assert calls == [3, 1]


def test_with_the_sidecar_down_a_turn_does_not_wait_for_it_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = [1000.0]
    monkeypatch.setattr(docs_cache.time, "monotonic", lambda: now[0])
    tries: list[int] = []

    def down(texts: list[str]) -> np.ndarray:
        tries.append(len(texts))
        raise OSError("el sidecar de embeddings no contesta")

    docs = cache(tmp_path, down)
    assert docs.excerpt("uv", "lock") is None
    assert docs.excerpt("uv", "lock") is None
    assert len(tries) == 1
    now[0] += RETRY_AFTER_FAILURE_SECS + 1
    docs.excerpt("uv", "lock")
    assert len(tries) == 2


def test_vectors_from_another_embedding_model_are_thrown_away(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    now = [1000.0]
    monkeypatch.setattr(docs_cache.time, "monotonic", lambda: now[0])
    cache(tmp_path).excerpt("uv", "lock")

    def wider(texts: list[str]) -> np.ndarray:
        return np.hstack([fake_embed()(texts), np.zeros((len(texts), 4), dtype=np.float32)])

    docs = cache(tmp_path, wider)
    assert docs.excerpt("uv", "lock") is None  # no recorta la pregunta en silencio
    now[0] += RETRY_AFTER_FAILURE_SECS + 1
    out = docs.excerpt("uv", "¿cómo agrego una dependencia de desarrollo?", sections=1)
    assert out is not None and "uv add --dev pytest" in out
