"""El perfil del traje hecho variables: escribirlas con marca, adoptar sin pisar lo afinado a mano."""

from __future__ import annotations

import json
from pathlib import Path

from daimon_host import daimon_o
from daimon_host.model_catalog import catalog_model, gguf_index

MARCA = "# Escrito por el traje"


def _llenar(root: Path) -> None:
    """Los archivos de Daimon-O del tamaño del catálogo, sin ocupar disco."""
    for index, file in enumerate(catalog_model("daimon-o").files):
        carpeta = root / ("nucleo" if index % 2 else "catalogo/daimon-o")
        carpeta.mkdir(parents=True, exist_ok=True)
        with open(carpeta / file.name, "wb") as handle:
            handle.truncate(file.size)


def _papel(
    model_id: str,
    rank: int,
    *,
    capas: int,
    ctx: int,
    hilos: int,
    ubatch: int = 512,
    n_cpu_moe: int | None = None,
    apagado: bool = False,
) -> dict:
    return {
        "model_id": model_id,
        "rank": rank,
        "perillas": {"capas_placa": capas, "n_cpu_moe": n_cpu_moe, "ctx": ctx, "ubatch": ubatch, "hilos": hilos},
        "medicion": None,
        "lento": False,
        "apagado": apagado,
        "fijo": False,
        "fecha": "2026-12-14T00:00:00Z",
    }


def _perfil_de_referencia(**cambios) -> dict:
    """Un perfil con los números de `REFERENCE` (la 1650 de 4 GB y 12 hilos) y los defaults del
    lanzador para la charla y la visión, así que da las mismas variables que `engine_envs` hoy."""
    papeles = {
        "charla": _papel("daimon-o", 2, capas=99, ctx=8192, hilos=6),
        "codigo": _papel("daimon-o", 1, capas=99, n_cpu_moe=28, ctx=32768, hilos=8),
        "capturas": _papel("daimon-o", 1, capas=0, ctx=4096, hilos=3),
        "imagenes": _papel("daimon-o", 1, capas=0, ctx=4096, hilos=3),
    }
    papeles.update(cambios)
    return {
        "version": 1,
        "huella": {
            "placa": "NVIDIA GeForce GTX 1650",
            "vram_mb": 4096,
            "ram_mb": 31445,
            "nucleos": 6,
            "motor": "llama.cpp",
        },
        "papeles": papeles,
        "anterior": None,
    }


def test_escribe_con_marca_y_respeta_sin_marca(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path / "modelos"))
    _llenar(tmp_path / "modelos")
    config = tmp_path / "config"
    config.mkdir()
    # Lo que afinó a mano alguien antes: sin la marca del traje, no se toca.
    (config / daimon_o.NUCLEO_ENV).write_text("DAIMON_A_MANO=1\n", encoding="utf-8")

    estado = daimon_o.escribir_perfil(_perfil_de_referencia(), config)

    assert estado == {daimon_o.NUCLEO_ENV: "sin-marca", daimon_o.CODE_ENV: "escrito"}
    assert (config / daimon_o.NUCLEO_ENV).read_text(encoding="utf-8") == "DAIMON_A_MANO=1\n"
    escrito = (config / daimon_o.CODE_ENV).read_text(encoding="utf-8").splitlines()
    assert escrito[0] == MARCA
    assert any(line.startswith("DAIMON_LLM_GGUF=") for line in escrito)
    # Una vez con marca, el traje la pisa cuando recalibra.
    assert daimon_o.escribir_perfil(_perfil_de_referencia(), config)[daimon_o.CODE_ENV] == "escrito"


def test_adoptar_guarda_copia(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path / "modelos"))
    _llenar(tmp_path / "modelos")
    config = tmp_path / "config"
    config.mkdir()
    (config / daimon_o.NUCLEO_ENV).write_text("VIEJO=1\n", encoding="utf-8")
    (config / "perfil-maquina.json").write_text(json.dumps(_perfil_de_referencia()), encoding="utf-8")

    assert daimon_o.main(["adoptar", "--config", str(config)]) == 0

    assert (config / (daimon_o.NUCLEO_ENV + ".antes-del-traje")).read_text(encoding="utf-8") == "VIEJO=1\n"
    assert (config / daimon_o.NUCLEO_ENV).read_text(encoding="utf-8").splitlines()[0] == MARCA


def test_perfil_reference_da_las_mismas_variables(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path / "modelos"))
    root = tmp_path / "modelos"
    _llenar(root)
    perfil = _perfil_de_referencia()
    paths = daimon_o.locate(catalog_model("daimon-o"), root)
    llama = Path("/motor/bin/llama-server")

    desde_perfil = daimon_o.envs_de_perfil(perfil, daimon_o.role_paths_from(perfil, gguf_index(root)), llama, root)

    assert desde_perfil == daimon_o.engine_envs(paths, llama, cores=12, root=root)


def test_un_papel_apagado_no_escribe_sus_variables_de_modelo(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path / "modelos"))
    root = tmp_path / "modelos"
    _llenar(root)
    perfil = _perfil_de_referencia(codigo=_papel("daimon-o", 1, capas=0, ctx=16384, hilos=4, apagado=True))

    envs = daimon_o.envs_de_perfil(perfil, daimon_o.role_paths_from(perfil, gguf_index(root)), Path("/m"), root)

    assert "DAIMON_LLM_GGUF" not in envs[daimon_o.CODE_ENV]
    assert envs[daimon_o.CODE_ENV]["DAIMON_LLM_APAGADO"] == "1"
    assert envs[daimon_o.NUCLEO_ENV]["DAIMON_CHARLA_GGUF"].endswith("gemma-4-E2B_q4_0-it.gguf")


def test_cada_papel_apagado_del_nucleo_marca_su_variable_y_no_su_gguf(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path / "modelos"))
    root = tmp_path / "modelos"
    _llenar(root)
    perfil = _perfil_de_referencia(
        charla=_papel("daimon-o", 2, capas=99, ctx=8192, hilos=6, apagado=True),
        capturas=_papel("daimon-o", 1, capas=0, ctx=4096, hilos=3, apagado=True),
        imagenes=_papel("daimon-o", 1, capas=0, ctx=4096, hilos=3, apagado=True),
    )

    nucleo = daimon_o.envs_de_perfil(perfil, daimon_o.role_paths_from(perfil, gguf_index(root)), Path("/m"), root)[
        daimon_o.NUCLEO_ENV
    ]

    assert nucleo["DAIMON_CHARLA_APAGADO"] == "1"
    assert nucleo["DAIMON_OCR_APAGADO"] == "1"
    assert nucleo["DAIMON_VISTA_APAGADO"] == "1"
    for gguf in (
        "DAIMON_CHARLA_GGUF",
        "DAIMON_OCR_GGUF",
        "DAIMON_OCR_MMPROJ",
        "DAIMON_VISTA_GGUF",
        "DAIMON_VISTA_MMPROJ",
    ):
        assert gguf not in nucleo, gguf


def test_un_papel_activo_no_lleva_marca_de_apagado(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path / "modelos"))
    root = tmp_path / "modelos"
    _llenar(root)
    perfil = _perfil_de_referencia()

    envs = daimon_o.envs_de_perfil(perfil, daimon_o.role_paths_from(perfil, gguf_index(root)), Path("/m"), root)

    assert "DAIMON_LLM_APAGADO" not in envs[daimon_o.CODE_ENV]
    assert "DAIMON_OCR_APAGADO" not in envs[daimon_o.NUCLEO_ENV]
