"""Los espejos (carácter) viven en el kernel como hechos con 'es / no es'.

`corpora/kernel.json` es la fuente única: de ahí salen el corpus del kernel y su
bench. Cada espejo se declara como un hecho más — con `not` explícito, que es
exactamente la disciplina que el kernel ya exige para no confundir vecinos.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KERNEL = ROOT / "corpora" / "kernel.json"
SECTION = "Carácter (espejos)"
ELEMENTS = ("fire", "air", "water", "earth")


def _section() -> dict:
    data = json.loads(KERNEL.read_text(encoding="utf-8"))
    matches = [s for s in data["sections"] if s["title"] == SECTION]
    assert matches, f"kernel.json sin la sección {SECTION!r}"
    return matches[0]


def test_each_element_declares_a_defect_and_a_virtue_with_their_negation() -> None:
    facts = {f["key"]: f for f in _section()["facts"]}
    for element in ELEMENTS:
        for pole in ("defect", "virtue"):
            key = f"daimon.mirror.{element}.{pole}"
            assert key in facts, f"falta {key}"
            fact = facts[key]
            for field in ("value", "is", "not", "ask"):
                assert fact.get(field), f"{key}: sin {field}"


def test_mirrors_name_the_practice_that_replaces_the_impossible_steps() -> None:
    facts = {f["key"]: f["value"].lower() for f in _section()["facts"]}
    assert "daimon.mirror.practice" in facts, "falta el hecho de la práctica"
    assert "duda" in facts["daimon.mirror.practice"], "la práctica es el instante de duda antes de reportar"


def test_kernel_lint_passes_with_the_mirrors_in_place() -> None:
    result = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "build_kernel.py"), "--lint"],
        capture_output=True, text=True, check=False, cwd=ROOT,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_generated_kernel_corpus_carries_the_mirrors() -> None:
    corpus = (ROOT / "corpora" / "kernel_parasitcortex_corpus.md").read_text(encoding="utf-8")
    assert "daimon.mirror.earth.defect" in corpus, "regenerar con scripts/build_kernel.py"
