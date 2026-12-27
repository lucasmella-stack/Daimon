"""Las escaleras de modelos por papel: el orden, los archivos y el JSON que lee la app de Rust."""

from __future__ import annotations

import json
import types
from pathlib import Path

from daimon_host import daimon_o, model_download
from daimon_host.model_catalog import LADDERS, Rung, catalog_model, escalera_report

ROLES = {"charla", "codigo", "capturas", "imagenes"}
RUNG_KEYS = {"role", "rank", "model_id", "files", "vram_gb", "ram_gb", "basis", "moe", "installed", "downloadable"}


def test_escaleras_ordenadas_y_con_archivos_del_catalogo():
    assert set(LADDERS) == ROLES
    for role, rungs in LADDERS.items():
        assert all(isinstance(rung, Rung) for rung in rungs), role
        # Los puestos van de 1 para arriba, sin huecos, en el orden en que están.
        assert [rung.rank for rung in rungs] == list(range(1, len(rungs) + 1)), role
        for rung in rungs:
            assert rung.role == role
            model = catalog_model(rung.model_id)
            assert model is not None, rung.model_id
            names = {file.name for file in model.files}
            for variable, name in rung.files.items():
                assert name in names, f"{variable} apunta a {name}, que no está en {rung.model_id}"


def test_escalera_json(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path))

    assert daimon_o.main(["escalera"]) == 0

    data = json.loads(capsys.readouterr().out)
    assert set(data) == ROLES
    assert data["charla"][1]["model_id"] == "daimon-o"
    assert isinstance(data["charla"][1]["installed"], bool)
    assert isinstance(data["charla"][1]["downloadable"], bool)
    for role, rungs in data.items():
        for rung in rungs:
            assert set(rung) == RUNG_KEYS, role


def test_bajar_sin_disco_sale_4(tmp_path: Path, monkeypatch, capsys):
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path))
    monkeypatch.setattr(
        model_download.shutil, "disk_usage", lambda _path: types.SimpleNamespace(total=1, used=1, free=0)
    )

    assert daimon_o.main(["bajar", "gemma-4-e4b"]) == 4
    assert "Falta disco" in capsys.readouterr().out


def test_puesto_con_el_nombre_pero_otro_tamano_no_figura_instalado(tmp_path):
    # Un GGUF cortado tiene el nombre bien: la calibración no puede darlo por instalado.
    (tmp_path / "Qwen3-1.7B-Q8_0.gguf").write_bytes(b"cortado")

    assert escalera_report(tmp_path)["charla"][2]["installed"] is False


def test_puesto_con_el_tamano_del_catalogo_figura_instalado(tmp_path):
    size = catalog_model("qwen3-1.7b").files[0].size
    with (tmp_path / "Qwen3-1.7B-Q8_0.gguf").open("wb") as handle:
        handle.truncate(size)

    assert escalera_report(tmp_path)["charla"][2]["installed"] is True
