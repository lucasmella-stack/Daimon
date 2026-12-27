"""16/12 (optimus, inventario de tests): casos de borde de los tildados que no tenían prueba propia."""

from __future__ import annotations

from pathlib import Path

import pytest

from daimon_host.model_choice import MAX_CANDIDATES, choose_models
from daimon_host.provider_connections import ProviderConnectionStore


def _api(store: ProviderConnectionStore, label: str, *, key: bool = True) -> str:
    created = store.create(
        provider="custom",
        label=label,
        base_url=f"https://{label.replace(' ', '-')}.example/v1",
        default_model="m",
        api_key="k" * 20 if key else None,
    )
    return created["id"]


@pytest.fixture()
def store(tmp_path: Path) -> ProviderConnectionStore:
    return ProviderConnectionStore(config_path=tmp_path / "host.json")


# --- chosen_elsewhere / chosen_owner ------------------------------------------------------------


def test_los_tildados_de_la_activa_no_se_ofrecen_como_de_otra_api(store) -> None:
    activa = _api(store, "activa")
    store.set_chosen(activa, ["a/uno"])
    store.activate(activa)

    assert store.chosen_elsewhere() == []
    assert store.chosen_owner("a/uno") is None


def test_una_api_sin_clave_no_ofrece_sus_tildados(store) -> None:
    sin_clave = _api(store, "sinclave", key=False)
    store.set_chosen(sin_clave, ["a/uno"])

    assert store.chosen_elsewhere() == []


def test_un_modelo_tildado_en_dos_apis_sale_una_vez_de_la_mas_vieja(store) -> None:
    vieja, nueva = _api(store, "vieja"), _api(store, "nueva")
    store.set_chosen(nueva, ["a/uno"])
    store.set_chosen(vieja, ["a/uno"])

    offered = store.chosen_elsewhere()

    assert [(item["id"], item["connection_id"]) for item in offered] == [("a/uno", vieja)]
    owner = store.chosen_owner("a/uno")
    assert owner is not None and owner.id == vieja


def test_lo_ya_listado_no_se_repite(store) -> None:
    otra = _api(store, "otra")
    store.set_chosen(otra, ["a/uno", "a/dos"])

    assert [item["id"] for item in store.chosen_elsewhere(listed=["a/uno"])] == ["a/dos"]


def test_un_modelo_que_nadie_tildo_no_tiene_dueno(store) -> None:
    _api(store, "otra")

    assert store.chosen_owner("a/nadie") is None
    assert store.chosen_owner(None) is None


# --- _find_connection, por choose_models ----------------------------------------------------------


def test_sin_ninguna_api_conectada_lo_dice(store) -> None:
    said = choose_models(store, conexion="", agregar=["x"], quitar=[])

    assert said == "error: no hay ninguna API conectada; se conecta en Cerebro → Modelos o pidiéndome «conectate a…»"


def test_un_nombre_que_calza_con_dos_apis_pregunta_cual(store) -> None:
    _api(store, "openrouter uno")
    _api(store, "openrouter dos")

    said = choose_models(store, conexion="openrouter", agregar=["x"], quitar=[])

    assert said == "error: «openrouter» puede ser «openrouter uno», «openrouter dos»; decime cuál"


def test_sin_nombre_y_sin_activa_con_varias_pide_cual(store) -> None:
    _api(store, "una")
    _api(store, "otra")

    said = choose_models(store, conexion="", agregar=["x"], quitar=[])

    assert said == "error: no hay una nube activa; decime de qué conexión son los modelos"


def test_sin_nombre_con_una_sola_api_usa_esa(store) -> None:
    unica = _api(store, "unica")
    store.update_catalog(unica, ["a/uno"])

    assert choose_models(store, conexion="", agregar=["uno"], quitar=[]) == "Sumé al selector de «unica»: a/uno."


def test_con_muchos_candidatos_nombra_algunos_y_cuenta_el_resto(store) -> None:
    api = _api(store, "muchos")
    catalog = [f"a/flash-{number}" for number in range(MAX_CANDIDATES + 3)]
    store.update_catalog(api, catalog)

    said = choose_models(store, conexion="muchos", agregar=["flash"], quitar=[])

    assert said == f"«flash» puede ser {', '.join(catalog[:MAX_CANDIDATES])} y 3 más: ¿cuál?"
    assert store.list()[0]["chosen_models"] == []
