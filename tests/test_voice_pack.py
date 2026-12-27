"""Tests para el conversor de voice packs (scripts/voice_pack.py).

normalize_voice_id decide el nombre de la CARPETA del pack y el id que viaja por
HTTP, asi que es la frontera donde un id sucio se convertiria en un path raro.
Es una funcion pura y hasta ahora no tenia ni un test.
"""

from __future__ import annotations

import pytest

from scripts.voice_pack import normalize_voice_id


def test_lowercases_and_keeps_valid_id() -> None:
    assert normalize_voice_id("Marvin") == "marvin"


def test_collapses_separators_into_single_dash() -> None:
    assert normalize_voice_id("Daniela  De   Prueba") == "daniela-de-prueba"


def test_strips_leading_and_trailing_dashes() -> None:
    assert normalize_voice_id("  --marvin--  ") == "marvin"


def test_drops_path_traversal_and_separators() -> None:
    """Un id con ../ no debe poder escaparse de voice-packs/."""
    normalized = normalize_voice_id("../../etc/passwd")

    assert normalized == "etc-passwd"
    assert "/" not in normalized
    assert ".." not in normalized


def test_accented_characters_are_replaced() -> None:
    assert normalize_voice_id("Adrian Munoz") == "adrian-munoz"


@pytest.mark.parametrize("value", ["", "   ", "---", "!!!"])
def test_rejects_ids_with_no_usable_characters(value: str) -> None:
    """Un id vacio crearia el pack en la raiz de voice-packs/ en vez de una subcarpeta."""
    with pytest.raises(ValueError):
        normalize_voice_id(value)
