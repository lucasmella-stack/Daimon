"""Propiedades: lo que viene de afuera nunca revienta el host de una forma inesperada."""

from __future__ import annotations

import contextlib
from typing import Any

from hypothesis import given
from hypothesis import strategies as st

from daimon_host.mismem_client import _saved_on
from daimon_host.observer import clean_idea
from daimon_host.provider_connections import normalize_base_url, normalize_provider, parse_model_catalog
from daimon_host.system_health import parse_meminfo, parse_nvidia_smi, parse_proc_stat

_json = st.recursive(
    st.none() | st.booleans() | st.integers() | st.floats() | st.text(),
    lambda inner: st.lists(inner, max_size=4) | st.dictionaries(st.text(max_size=8), inner, max_size=4),
    max_leaves=12,
)


@given(_json)
def test_un_catalogo_cualquiera_da_ids_de_texto_o_typeerror(payload: Any) -> None:
    try:
        models = parse_model_catalog(payload)
    except TypeError:
        return
    assert all(isinstance(model, str) and model == model.strip() and model for model in models)
    assert len(models) == len(set(models))


@given(st.text())
def test_una_url_o_se_rechaza_o_queda_sin_credenciales(value: str) -> None:
    try:
        url = normalize_base_url(value)
    except ValueError:
        return
    assert url.startswith(("http://", "https://"))
    assert "@" not in url.split("/")[2]
    assert normalize_base_url(url) == url


@given(st.text())
def test_un_proveedor_invalido_siempre_es_valueerror(value: str) -> None:
    with contextlib.suppress(ValueError):
        assert normalize_provider(normalize_provider(value)) == normalize_provider(value)


@given(st.one_of(st.none(), st.integers(), st.floats(), st.text(), st.booleans()))
def test_una_fecha_de_memoria_rara_no_tira_el_turno(value: Any) -> None:
    saved = _saved_on(value)
    assert saved is None or (len(saved) >= 10 and saved[-3] == "-")


@given(st.text())
def test_leer_el_sistema_no_revienta_con_texto_cualquiera(text: str) -> None:
    parse_proc_stat(text)
    parse_meminfo(text)
    parse_nvidia_smi(text)
    clean_idea(text)
