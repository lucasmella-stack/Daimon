"""El aviso que el host escribe adelante queda una sola vez, lo repita el modelo o no."""

from __future__ import annotations

import pytest

from daimon_host.said_first import WithoutRepeat, with_said_first

AVISO = "Ojo: hoy no es lunes, es domingo 29 de noviembre de 2026."
RESTO = "Probá avena con fruta."


def _por_partes(texto: str, tamano: int) -> str:
    filtro = WithoutRepeat(AVISO)
    return "".join(filtro.feed(texto[i : i + tamano]) for i in range(0, len(texto), tamano))


@pytest.mark.parametrize("tamano", [1, 2, 3, 7, 20, 57, 58, 59, 500])
def test_el_aviso_repetido_al_principio_se_saca_llegue_como_llegue(tamano: int):
    assert _por_partes(f"{AVISO}\n\n{RESTO}", tamano) == RESTO
    assert _por_partes(f"\n {AVISO} {RESTO}", tamano) == RESTO


@pytest.mark.parametrize("tamano", [1, 3, 20, 500])
def test_lo_que_no_es_el_aviso_pasa_tal_cual(tamano: int):
    for texto in (
        RESTO,
        "Ojo: hoy no es lunes, pero casi. " + RESTO,  # empieza igual y se aparta
        "Ojo con el azúcar. " + RESTO,
        f"Buen día.\n\n{AVISO}\n\n{RESTO}",  # el aviso más adelante no se toca
        "  con espacios adelante",
        "",
    ):
        assert _por_partes(texto, tamano) == texto


@pytest.mark.parametrize("tamano", [1, 5, 500])
def test_si_el_texto_es_solo_el_aviso_o_un_pedazo_de_el_no_queda_nada(tamano: int):
    assert _por_partes(AVISO, tamano) == ""
    assert _por_partes(AVISO + "\n\n", tamano) == ""
    assert _por_partes(AVISO[:20], tamano) == ""  # la respuesta se cortó en medio del aviso


def test_despues_del_aviso_solo_se_comen_los_espacios_que_le_siguen():
    assert _por_partes(f"{AVISO}\n\n{RESTO}\n\nOtra cosa.", 4) == f"{RESTO}\n\nOtra cosa."


def test_la_respuesta_lleva_el_aviso_adelante_una_sola_vez():
    esperado = f"{AVISO}\n\n{RESTO}"
    assert with_said_first(AVISO, RESTO) == esperado
    assert with_said_first(AVISO, f"{AVISO}\n\n{RESTO}") == esperado
    assert with_said_first(f"  {AVISO} ", f"{AVISO} {RESTO}\n") == esperado
    # Si el modelo no agregó nada, queda el aviso solo, sin renglones vacíos colgando.
    assert with_said_first(AVISO, AVISO) == AVISO
    assert with_said_first(AVISO, "  ") == AVISO
