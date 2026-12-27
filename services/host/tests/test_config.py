"""Dónde vive la configuración del host."""

from __future__ import annotations

from daimon_host.config import default_config_path


def test_la_carpeta_de_configuracion_se_puede_elegir(monkeypatch, tmp_path):
    monkeypatch.setenv("DAIMON_CONFIG_DIR", str(tmp_path))
    assert default_config_path() == tmp_path / "host.json"
    monkeypatch.setenv("DAIMON_CONFIG_DIR", " ")
    assert default_config_path().parent.name == "daimon"
