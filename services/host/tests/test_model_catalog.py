"""El evaluador de modelos locales: qué entra en cada máquina y por qué."""

from __future__ import annotations

from daimon_host.hardware import HardwareProfile
from daimon_host.model_catalog import CATALOG, catalog_report, evaluate


def _hw(vram: float = 0.0, ram: float = 16.0, disk: float = 100.0) -> HardwareProfile:
    return HardwareProfile(
        gpu_name="GTX de prueba" if vram else None, vram_gb=vram, ram_gb=ram, cpu_cores=8, free_disk_gb=disk
    )


def _row(report: dict, model_id: str) -> dict:
    return next(row for row in report["models"] if row["id"] == model_id)


def test_la_maquina_de_referencia_corre_daimon_o_entero(tmp_path):
    report = catalog_report(_hw(vram=4.0, ram=30.7, disk=40.0), tmp_path)

    assert _row(report, "daimon-o")["fit"] == "entra"
    assert _row(report, "daimon-o")["runs_on"] == "placa"
    assert _row(report, "daimon-o")["downloadable"] is True
    assert report["recommended"] == "daimon-o"


def test_lo_que_entra_pero_no_se_puede_tener_no_se_recomienda(tmp_path, monkeypatch):
    """Sin tenerlo ni poder bajarlo, recomendarlo no sirve: va el más completo que sí se puede tener."""
    from dataclasses import replace

    from daimon_host import model_catalog

    sin_origen = tuple(
        replace(model, files=(*model.files[:-1], replace(model.files[-1], repo=None)))
        if model.id == "daimon-o"
        else model
        for model in model_catalog.CATALOG
    )
    monkeypatch.setattr(model_catalog, "CATALOG", sin_origen)

    report = catalog_report(_hw(vram=4.0, ram=30.7, disk=40.0), tmp_path)

    assert _row(report, "daimon-o")["fit"] == "entra"
    assert _row(report, "daimon-o")["downloadable"] is False
    assert report["recommended"] == "gemma-4-e4b"


def test_con_daimon_o_ya_instalado_es_el_recomendado(tmp_path):
    from daimon_host.model_catalog import CATALOG

    for file in next(model for model in CATALOG if model.id == "daimon-o").files:
        (tmp_path / file.name).write_bytes(b"x")

    assert catalog_report(_hw(vram=4.0, ram=30.7, disk=40.0), tmp_path)["recommended"] == "daimon-o"


def test_un_archivo_con_otro_nombre_local_cuenta_como_instalado(tmp_path):
    (tmp_path / "qwen3-1.7b-q8.gguf").write_bytes(b"x")

    assert _row(catalog_report(_hw(vram=8.0), tmp_path), "qwen3-1.7b")["installed"] is True


def test_sin_placa_daimon_o_no_entra_y_se_recomienda_el_que_si(tmp_path):
    report = catalog_report(_hw(vram=0.0, ram=16.0), tmp_path)

    entero = _row(report, "daimon-o")
    assert entero["fit"] == "no entra"
    assert "placa" in entero["reason"]
    otro = _row(report, "gemma-4-e4b")
    assert otro["fit"] == "entra justo"
    assert otro["runs_on"] == "procesador"
    assert report["recommended"] == "gemma-4-e4b"


def test_con_poca_ram_y_sin_placa_solo_queda_el_chico(tmp_path):
    report = catalog_report(_hw(vram=0.0, ram=6.0), tmp_path)

    assert [row["id"] for row in report["models"] if row["fit"] != "no entra"] == ["qwen3-1.7b"]
    assert report["recommended"] == "qwen3-1.7b"
    assert "RAM" in _row(report, "gemma-4-e4b")["reason"]


def test_sin_disco_no_entra_salvo_que_ya_este_instalado(tmp_path):
    hardware = _hw(vram=8.0, ram=32.0, disk=3.0)
    model = next(item for item in CATALOG if item.id == "gemma-4-e4b")

    falta = evaluate(model, hardware, installed=False)
    assert falta["fit"] == "no entra"
    assert "disco" in falta["reason"]
    # Ya bajado, el disco que ocupa no se vuelve a pedir.
    assert evaluate(model, hardware, installed=True)["fit"] == "entra"


def test_instalado_es_tener_todos_los_archivos_no_alguno(tmp_path):
    (tmp_path / "nucleo").mkdir()
    for name in ("gemma-4-E4B-it-Q4_0.gguf",):
        (tmp_path / "nucleo" / name).write_bytes(b"x")

    assert _row(catalog_report(_hw(vram=8.0), tmp_path), "gemma-4-e4b")["installed"] is False
    (tmp_path / "nucleo" / "mmproj-gemma-4-E4B-it-Q8_0.gguf").write_bytes(b"x")
    assert _row(catalog_report(_hw(vram=8.0), tmp_path), "gemma-4-e4b")["installed"] is True


def test_una_maquina_que_no_corre_nada_no_recibe_recomendacion(tmp_path):
    report = catalog_report(_hw(vram=0.0, ram=2.0), tmp_path)

    assert report["recommended"] is None
    assert all(row["fit"] == "no entra" for row in report["models"])


def test_el_equipo_se_mide_una_vez_por_minuto_no_en_cada_consulta(monkeypatch):
    """Mientras baja un modelo la app relee el catálogo cada segundo y medio: no puede lanzar nvidia-smi cada vez."""
    from daimon_host import model_catalog

    monkeypatch.setattr(model_catalog, "_probe_cache", None)
    calls = []
    clock = [1000.0]

    def probe():
        calls.append(1)
        return _hw(vram=4.0)

    for _ in range(5):
        model_catalog.cached_probe(probe, now=lambda: clock[0])
    assert len(calls) == 1
    clock[0] += 61
    model_catalog.cached_probe(probe, now=lambda: clock[0])
    assert len(calls) == 2


def test_todo_lo_que_muestra_el_catalogo_se_puede_poner_en_uso() -> None:
    """«Daimon-O sin código» se mostraba y sólo se podía descargar: confundía. Lo que se ofrece, se usa."""
    from daimon_host.model_catalog import CATALOG
    from daimon_host.usar_modelo import USABLE

    assert {model.id for model in CATALOG} == set(USABLE)
    assert all("sin código" not in f"{model.name} {model.does} {model.note or ''}" for model in CATALOG)


def test_las_capacidades_viajan_en_el_catalogo() -> None:
    from daimon_host.model_catalog import CATALOG

    por_id = {m.id: m.capabilities for m in CATALOG}
    assert por_id["gemma-4-e4b"] == ("chat", "images") and por_id["qwen3-1.7b"] == ("chat",)
    assert all(set(c) <= {"chat", "images", "captures", "code"} for c in por_id.values())
