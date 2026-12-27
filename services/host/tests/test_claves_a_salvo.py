"""16/12 (optimus, seguridad): las claves no se pierden ni quedan a la vista en silencio."""

from __future__ import annotations

import logging
import stat
from pathlib import Path

from daimon_host.config import CloudConfig, HostConfig, save_config
from daimon_host.provider_connections import ProviderConnectionStore


def _store_con_una_clave(tmp_path: Path) -> tuple[ProviderConnectionStore, Path]:
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    store.create(
        provider="aimlapi", label="aimlapi", base_url="https://api.aimlapi.com/v1", default_model="m", api_key="k" * 20
    )
    return store, tmp_path / "provider-connection-secrets.json"


def test_un_archivo_de_claves_ilegible_no_se_pisa_en_silencio(tmp_path, caplog) -> None:
    """Antes se leía como vacío y el próximo guardado escribía `{"api_keys": {}}` encima."""
    _store, secrets = _store_con_una_clave(tmp_path)
    roto = secrets.read_text(encoding="utf-8")[:-5]  # cortado a mitad, como tras un corte de luz
    secrets.write_text(roto, encoding="utf-8")

    with caplog.at_level(logging.ERROR):
        store = ProviderConnectionStore(config_path=tmp_path / "host.json")
        store.create(
            provider="deepseek",
            label="DeepSeek",
            base_url="https://api.deepseek.com/v1",
            default_model="d",
            api_key="d" * 20,
        )

    copias = list(tmp_path.glob("provider-connection-secrets.json.ilegible-*"))
    assert len(copias) == 1 and copias[0].read_text(encoding="utf-8") == roto
    assert stat.S_IMODE(copias[0].stat().st_mode) == 0o600
    assert any("provider-connection-secrets.json" in record.getMessage() for record in caplog.records)


def test_un_archivo_que_no_existe_no_es_un_error(tmp_path, caplog) -> None:
    with caplog.at_level(logging.ERROR):
        ProviderConnectionStore(config_path=tmp_path / "host.json")

    assert not caplog.records
    assert not list(tmp_path.glob("*.ilegible-*"))


def test_la_clave_de_la_nube_no_queda_legible_para_otros(tmp_path) -> None:
    target = tmp_path / "host.json"
    config = HostConfig()
    config.cloud = CloudConfig(
        provider="deepseek", base_url="https://api.deepseek.com/v1", model="deepseek-flash", api_key="s" * 20
    )

    save_config(config, target)

    assert stat.S_IMODE(target.stat().st_mode) == 0o600


def test_la_clave_de_la_nube_no_sale_en_el_repr() -> None:
    assert "s" * 20 not in repr(CloudConfig(provider="deepseek", base_url="https://x/v1", model="m", api_key="s" * 20))


def test_leer_dos_veces_un_archivo_roto_lo_aparta_una_sola_vez(tmp_path, caplog) -> None:
    """d-control se lee en cada pedido: copiarlo cada vez llenaba el disco de copias (ocr, 16/12)."""
    from daimon_host.provider_connections import _read_object

    roto = tmp_path / "d-control.json"
    roto.write_text("{ cortado", encoding="utf-8")

    with caplog.at_level(logging.ERROR):
        assert _read_object(roto) == {}
        assert _read_object(roto) == {}

    assert len(list(tmp_path.glob("d-control.json.ilegible-*"))) == 1
    assert sum("d-control.json" in record.getMessage() for record in caplog.records) == 1


def test_una_config_vieja_legible_para_otros_queda_sólo_para_la_persona(tmp_path) -> None:
    target = tmp_path / "host.json"
    target.write_text("{}", encoding="utf-8")
    target.chmod(0o664)
    config = HostConfig()
    config.cloud = CloudConfig(provider="deepseek", base_url="https://x/v1", model="m", api_key="s" * 20)

    save_config(config, target)

    assert stat.S_IMODE(target.stat().st_mode) == 0o600
    assert not list(tmp_path.glob(".host.json.*.tmp"))


def test_una_config_con_bytes_que_no_son_utf8_vuelve_a_los_valores_por_defecto(tmp_path) -> None:
    from daimon_host.config import load_config

    target = tmp_path / "host.json"
    target.write_bytes(b'{"selected_model": "\xff"}')

    assert load_config(target) == HostConfig()
