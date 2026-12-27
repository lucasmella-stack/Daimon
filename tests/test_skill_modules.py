"""Contrato de los módulos de skill que Cerebro carga como estados nativos.

Una skill entra a Daimon por el mismo camino que un corpus de conocimiento:
`corpora/<dominio>_corpus.md` (lo que Cerebro lista y lo que se compila a KV) y
`services/host-rs/spores/public/<dominio>/spore.toml` (las palabras clave que
usa el router). Si los dos se separan, el router activa una cosa y el experto
responde con otra; por eso el contenido debe ser idéntico.
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CORPORA = ROOT / "corpora"
SPORES = ROOT / "services" / "host-rs" / "spores" / "public"

SKILLS = ("skill_brainstorming", "skill_tdd", "skill_debugging", "skill_verification")
MAX_CORPUS_BYTES = 6000
EXCERPT = 900


def _corpus(domain: str) -> str:
    return (CORPORA / f"{domain}_corpus.md").read_text(encoding="utf-8")


def _spore(domain: str) -> str:
    return (SPORES / domain / "spore.toml").read_text(encoding="utf-8")


def _spore_content(domain: str) -> str:
    m = re.search(r"content = '''\n(.*?)'''", _spore(domain), re.DOTALL)
    assert m, f"{domain}: spore.toml sin bloque content"
    return m.group(1)


def _keywords(domain: str) -> list[str]:
    # Mismo parser que kernel_routes._keywords: lo que Cerebro muestra y lo que
    # el router usa salen de la misma línea.
    m = re.search(r"^keywords\s*=\s*\[(.*?)\]", _spore(domain), re.MULTILINE | re.DOTALL)
    return re.findall(r'"([^"]+)"', m.group(1)) if m else []


def test_every_skill_has_a_corpus_sized_for_a_3b_model() -> None:
    for domain in SKILLS:
        path = CORPORA / f"{domain}_corpus.md"
        assert path.exists(), f"falta {path.name}"
        text = path.read_text(encoding="utf-8")
        assert text.startswith("# "), f"{domain}: el corpus empieza con un título"
        assert len(text.encode()) <= MAX_CORPUS_BYTES, (
            f"{domain}: {len(text.encode())} bytes; una skill para 3B activos se "
            f"reescribe corta, no se pega la original")


def test_canonical_facts_fit_the_excerpt_like_every_other_corpus() -> None:
    for domain in SKILLS:
        text = _corpus(domain)
        start = text.find("## Canonical facts")
        assert start != -1, f"{domain}: sin bloque 'Canonical facts'"
        end = text.find("\n## ", start + 1)
        assert 0 < end <= EXCERPT, f"{domain}: el bloque termina en {end} (> {EXCERPT})"


def test_skill_corpora_credit_their_origin_and_carry_no_real_name() -> None:
    for domain in SKILLS:
        head = _corpus(domain)[:600]
        assert "superpowers" in head and "MIT" in head, f"{domain}: falta atribución MIT a superpowers"
        assert "lucas" not in _corpus(domain).lower(), f"{domain}: sin nombres reales"


def test_router_spore_mirrors_the_corpus_exactly() -> None:
    for domain in SKILLS:
        spore = SPORES / domain / "spore.toml"
        assert spore.exists(), f"falta {spore}"
        text = _spore(domain)
        assert f'name = "{domain}"' in text
        assert f'trie_path = "knowledge/{domain}"' in text
        assert 'mode = "knowledge"' in text
        assert _spore_content(domain).strip() == _corpus(domain).strip(), (
            f"{domain}: el contenido del spore difiere del corpus — el router y el "
            f"experto responderían cosas distintas")


def test_skill_keywords_are_curated_and_do_not_collide_with_each_other() -> None:
    seen: dict[str, str] = {}
    for domain in SKILLS:
        kws = _keywords(domain)
        assert len(kws) >= 4, f"{domain}: {len(kws)} keywords; el router necesita señal"
        for kw in kws:
            assert kw == kw.strip().lower(), f"{domain}: keyword {kw!r} sin normalizar"
            assert kw not in seen, f"{kw!r} está en {seen[kw]} y en {domain}: el router no puede decidir"
            seen[kw] = domain
