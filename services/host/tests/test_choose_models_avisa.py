"""16/12 (optimus): si la API no da su lista, el motivo queda en el log, no sólo «todavía no me dio»."""

from __future__ import annotations

import logging

from daimon_host import model_choice
from daimon_host.model_choice import choose_models
from daimon_host.provider_connections import ProviderConnectionStore


def test_la_api_caida_queda_en_el_log(tmp_path, monkeypatch, caplog) -> None:
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    store.create(
        provider="aimlapi", label="aimlapi", base_url="https://api.aimlapi.com/v1", default_model="m", api_key="k" * 20
    )

    class Caida:
        def __init__(self, _store) -> None: ...

        def models(self, _connection_id: str) -> dict:
            raise ConnectionError("sin red")

    monkeypatch.setattr(model_choice, "ProviderGateway", Caida)
    with caplog.at_level(logging.WARNING):
        said = choose_models(store, conexion="aimlapi", agregar=["muse ember"], quitar=[])

    assert said.startswith("error: «aimlapi» todavía no me dio su lista")
    assert any("aimlapi" in r.getMessage() and "ConnectionError" in r.getMessage() for r in caplog.records)
