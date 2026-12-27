"""Armar Daimon-O: encontrar sus archivos, escribir la configuración de los motores y bajar lo que falte."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from daimon_host import daimon_o, model_download
from daimon_host.model_catalog import catalog_model
from daimon_host.model_download import DownloadStatus


def _fill(root: Path, *, skip: str | None = None) -> None:
    """Los archivos de Daimon-O repartidos en subcarpetas, como quedan en una máquina de verdad."""
    model = catalog_model("daimon-o")
    for index, file in enumerate(model.files):
        if file.name == skip:
            continue
        folder = root / ("nucleo" if index % 2 else "catalogo/daimon-o")
        folder.mkdir(parents=True, exist_ok=True)
        # Del tamaño del catálogo sin ocupar disco: un archivo «con agujeros».
        with open(folder / file.name, "wb") as handle:
            handle.truncate(file.size)


def test_encuentra_cada_archivo_este_donde_este(tmp_path):
    _fill(tmp_path)
    model = catalog_model("daimon-o")

    found = daimon_o.locate(model, tmp_path)

    assert set(found) == {file.name for file in model.files}
    assert all(path.is_file() and path.name == name for name, path in found.items())
    assert daimon_o.locate(model, tmp_path / "no-existe") == {}


def test_una_copia_cortada_no_cuenta_como_instalada(tmp_path):
    _fill(tmp_path)
    model = catalog_model("daimon-o")
    cortado = daimon_o.locate(model, tmp_path)["GLM-OCR-Q8_0.gguf"]
    cortado.write_bytes(b"a medias")

    assert "GLM-OCR-Q8_0.gguf" not in daimon_o.locate(model, tmp_path)
    assert len(daimon_o.locate(model, tmp_path)) == len(model.files) - 1


def test_las_variables_apuntan_a_los_archivos_y_al_motor(tmp_path):
    _fill(tmp_path)
    paths = daimon_o.locate(catalog_model("daimon-o"), tmp_path)

    envs = daimon_o.engine_envs(paths, Path("/motor/bin/llama-server"), cores=12, root=tmp_path)

    nucleo, code = envs[daimon_o.NUCLEO_ENV], envs[daimon_o.CODE_ENV]
    assert nucleo["DAIMON_NUCLEO_BIN"] == code["DAIMON_LLAMA_BIN"] == "/motor/bin/llama-server"
    assert nucleo["DAIMON_CHARLA_GGUF"].endswith("gemma-4-E2B_q4_0-it.gguf")
    assert nucleo["DAIMON_OCR_MMPROJ"].endswith("mmproj-GLM-OCR-Q8_0.gguf")
    assert "DAIMON_LLM_GGUF" not in nucleo
    assert code["DAIMON_LLM_GGUF"].endswith("Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf")
    # Mellum es sólo texto: sin esto el lanzador buscaría el proyector de Gemma.
    assert code["DAIMON_LLM_MMPROJ"] == "none"
    assert code["DAIMON_THREADS"] == "8"
    assert daimon_o.engine_envs(paths, Path("/m"), cores=2, root=tmp_path)[daimon_o.CODE_ENV]["DAIMON_THREADS"] == "2"


#: Las variables que pone el perfil de la máquina.
_TUNED = (
    "DAIMON_CTX",
    "DAIMON_THREADS",
    "DAIMON_GPU_LAYERS",
    "DAIMON_N_CPU_MOE",
    "DAIMON_UBATCH",
    "DAIMON_DRAFT_TYPE",
    "DAIMON_DRAFT_TOKENS",
    "DAIMON_CHECKPOINT_MIN_STEP",
)


def test_los_numeros_de_los_motores_salen_del_perfil_de_la_maquina(tmp_path):
    _fill(tmp_path)
    paths = daimon_o.locate(catalog_model("daimon-o"), tmp_path)
    otra = daimon_o.MachineProfile(
        name="otra",
        charla_gpu_layers=0,
        ctx=8192,
        max_threads=14,
        spare_threads=2,
        gpu_layers=40,
        n_cpu_moe=4,
        ubatch=1024,
        draft_type="ngram-mod",
        draft_tokens=3,
        checkpoint_min_step=128,
    )

    envs = daimon_o.engine_envs(paths, Path("/m"), cores=16, root=tmp_path, profile=otra)

    nucleo, code = envs[daimon_o.NUCLEO_ENV], envs[daimon_o.CODE_ENV]
    assert nucleo["DAIMON_CHARLA_GPU_LAYERS"] == "0"
    assert {key: code[key] for key in _TUNED} == {
        "DAIMON_CTX": "8192",
        "DAIMON_THREADS": "14",
        "DAIMON_GPU_LAYERS": "40",
        "DAIMON_N_CPU_MOE": "4",
        "DAIMON_UBATCH": "1024",
        "DAIMON_DRAFT_TYPE": "ngram-mod",
        "DAIMON_DRAFT_TOKENS": "3",
        "DAIMON_CHECKPOINT_MIN_STEP": "128",
    }
    # Lo que no depende de la máquina no cambia con el perfil.
    assert code["DAIMON_LLM_ALIAS"] == "mellum2.1" and code["DAIMON_LLM_THINKING"] == "1"


def test_sin_perfil_se_usan_los_numeros_medidos_en_la_1650(tmp_path):
    _fill(tmp_path)
    paths = daimon_o.locate(catalog_model("daimon-o"), tmp_path)

    envs = daimon_o.engine_envs(paths, Path("/m"), cores=12, root=tmp_path)

    assert daimon_o.REFERENCE.name == "gtx-1650-4gb"
    assert envs[daimon_o.NUCLEO_ENV]["DAIMON_CHARLA_GPU_LAYERS"] == "99"
    assert {key: envs[daimon_o.CODE_ENV][key] for key in _TUNED} == {
        "DAIMON_CTX": "32768",
        "DAIMON_THREADS": "8",
        "DAIMON_GPU_LAYERS": "99",
        "DAIMON_N_CPU_MOE": "28",
        "DAIMON_UBATCH": "512",
        "DAIMON_DRAFT_TYPE": "draft-mtp,ngram-mod",
        "DAIMON_DRAFT_TOKENS": "1",
        "DAIMON_CHECKPOINT_MIN_STEP": "256",
    }


def test_sin_un_archivo_no_se_configura_a_medias(tmp_path, monkeypatch):
    _fill(tmp_path, skip="GLM-OCR-Q8_0.gguf")
    paths = daimon_o.locate(catalog_model("daimon-o"), tmp_path)

    with pytest.raises(ValueError, match="GLM-OCR-Q8_0.gguf"):
        daimon_o.engine_envs(paths, Path("/m"), cores=8, root=tmp_path)
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path))
    assert daimon_o.main(["configurar", "--bin", "/m", "--config-dir", str(tmp_path / "cfg")]) == 1
    assert not (tmp_path / "cfg").exists()


def test_la_configuracion_la_lee_bash_y_no_se_pisa(tmp_path):
    config = tmp_path / "cfg"
    envs = {daimon_o.NUCLEO_ENV: {"DAIMON_CHARLA_GGUF": "/pesos/con espacio/g.gguf"}, daimon_o.CODE_ENV: {"A": "1"}}

    assert daimon_o.write_envs(envs, config) == {daimon_o.NUCLEO_ENV: True, daimon_o.CODE_ENV: True}
    read = subprocess.run(
        ["bash", "-c", f'set -a; source "{config / daimon_o.NUCLEO_ENV}"; printf %s "$DAIMON_CHARLA_GGUF"'],
        capture_output=True,
        text=True,
        check=True,
    )
    assert read.stdout == "/pesos/con espacio/g.gguf"

    # Lo que alguien afinó para su máquina no se toca.
    (config / daimon_o.CODE_ENV).write_text("A=afinado\n", encoding="utf-8")
    again = daimon_o.write_envs({daimon_o.CODE_ENV: {"A": "2"}}, config)
    assert again == {daimon_o.CODE_ENV: False}
    assert (config / daimon_o.CODE_ENV).read_text(encoding="utf-8") == "A=afinado\n"


def test_con_todo_en_la_maquina_no_se_baja_nada(tmp_path, monkeypatch, capsys):
    _fill(tmp_path)
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path))
    monkeypatch.setattr(model_download, "start_download", lambda _id: pytest.fail("no tenía que bajar"))

    assert daimon_o.main(["bajar"]) == 0
    assert "no se baja nada" in capsys.readouterr().out


@pytest.mark.parametrize(("final", "code"), [("complete", 0), ("error", 5), ("paused", 5)])
def test_bajar_termina_segun_como_termino_la_descarga(tmp_path, monkeypatch, capsys, final, code):
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path))
    status = DownloadStatus(model_id="daimon-o", status=final, total_bytes=10, done_bytes=10, error="se cortó")
    monkeypatch.setattr(model_download, "start_download", lambda _id: status)

    assert daimon_o.main(["bajar"]) == code
    out = capsys.readouterr().out
    assert ("verificado" in out) is (code == 0)
    assert ("sigue desde donde quedó" in out) is (code == 5)


def test_sin_disco_bajar_lo_dice_y_falla(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path))

    def _sin_disco(_id: str) -> DownloadStatus:
        raise model_download.DiskFullError("Falta disco: quedan por bajar 14.6 GB y hay 1.0 GB libres.")

    monkeypatch.setattr(model_download, "start_download", _sin_disco)

    assert daimon_o.main(["bajar"]) == 4
    assert "Falta disco" in capsys.readouterr().out


def test_configurar_escribe_los_dos_archivos_y_dice_cual_ya_estaba(tmp_path, monkeypatch, capsys):
    _fill(tmp_path / "pesos")
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path / "pesos"))
    config = tmp_path / "cfg"
    args = ["configurar", "--bin", "/motor/bin/llama-server", "--config-dir", str(config)]

    assert daimon_o.main(args) == 0
    assert capsys.readouterr().out.count("escrito") == 2
    assert "DAIMON_NUCLEO_BIN=/motor/bin/llama-server" in (config / daimon_o.NUCLEO_ENV).read_text(encoding="utf-8")
    assert "DAIMON_LLM_ALIAS=mellum2.1" in (config / daimon_o.CODE_ENV).read_text(encoding="utf-8")

    assert daimon_o.main(args) == 0
    assert capsys.readouterr().out.count("ya existía, no se tocó") == 2


@pytest.mark.parametrize(
    ("vram", "disk", "code", "says"),
    [
        (4.0, 40.0, 0, "Daimon-O: entra"),
        (4.0, 3.0, 1, "Falta disco"),
        # Sin placa (o con una chica) no es un no: se puede con el procesador, y el script lo ofrece.
        (0.0, 40.0, 3, "sólo con el procesador"),
        (2.0, 40.0, 3, "sólo con el procesador"),
    ],
)
def test_evaluar_dice_si_entra_y_que_conviene_si_no(tmp_path, monkeypatch, capsys, vram, disk, code, says):
    from daimon_host.hardware import HardwareProfile

    hardware = HardwareProfile(
        gpu_name="NVIDIA GeForce GTX 1650" if vram else None,
        vram_gb=vram,
        ram_gb=30.7,
        cpu_cores=12,
        free_disk_gb=disk,
    )
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path))
    monkeypatch.setattr(daimon_o, "probe", lambda: hardware)

    assert daimon_o.main(["evaluar"]) == code
    assert says in capsys.readouterr().out


def test_bajar_espera_a_que_la_descarga_termine_y_muestra_el_avance(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path))
    status = DownloadStatus(model_id="daimon-o", total_bytes=100, current_file="a.gguf")
    steps = iter([(50, "running"), (100, "complete")])

    def _avanza(_seconds: float) -> None:
        status.done_bytes, status.status = next(steps)

    monkeypatch.setattr(model_download, "start_download", lambda _id: status)
    monkeypatch.setattr(daimon_o.time, "sleep", _avanza)

    assert daimon_o.main(["bajar"]) == 0
    out = capsys.readouterr().out
    assert "  0 %  a.gguf" in out and " 50 %  a.gguf" in out and "verificado" in out


def _equipo(*, ram: float = 124.0, disk: float = 400.0, vram: float = 0.0):
    from daimon_host.hardware import HardwareProfile

    return HardwareProfile(
        gpu_name="NVIDIA GeForce GTX 1650" if vram else None,
        vram_gb=vram,
        ram_gb=ram,
        cpu_cores=32,
        free_disk_gb=disk,
    )


@pytest.mark.parametrize(
    ("ram", "disk", "code", "says"),
    [(124.0, 400.0, 0, "sólo con el procesador"), (8.0, 400.0, 1, "GB de RAM"), (124.0, 3.0, 1, "Falta disco")],
)
def test_evaluar_sin_placa_mira_la_memoria_y_el_disco(tmp_path, monkeypatch, capsys, ram, disk, code, says):
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path))
    monkeypatch.setattr(daimon_o, "probe", lambda: _equipo(ram=ram, disk=disk))

    assert daimon_o.main(["evaluar", "--sin-placa"]) == code
    out = capsys.readouterr().out
    assert says in out
    # A quien no tiene placa no se le manda a buscar otro modelo a la app.
    assert "gemma-4-e4b" not in out


def test_sin_placa_y_sin_memoria_evaluar_dice_que_no_entra(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path))
    monkeypatch.setattr(daimon_o, "probe", lambda: _equipo(ram=8.0))

    assert daimon_o.main(["evaluar"]) == 1
    assert "sólo con el procesador" not in capsys.readouterr().out


CPUINFO_16_NUCLEOS_32_HILOS = "\n\n".join(
    f"processor\t: {hilo}\nphysical id\t: 0\ncore id\t\t: {hilo % 16}\ncpu cores\t: 16" for hilo in range(32)
)


def test_los_nucleos_fisicos_no_cuentan_los_hilos_dobles():
    assert daimon_o.physical_cores(CPUINFO_16_NUCLEOS_32_HILOS, logical=32) == 16
    # Dos procesadores: los mismos números de núcleo en cada zócalo son núcleos distintos.
    dos = (
        CPUINFO_16_NUCLEOS_32_HILOS
        + "\n\n"
        + CPUINFO_16_NUCLEOS_32_HILOS.replace("physical id\t: 0", "physical id\t: 1")
    )
    assert daimon_o.physical_cores(dos, logical=64) == 32
    # Sin esos datos (otro sistema, un contenedor) vale lo que diga el sistema.
    assert daimon_o.physical_cores("", logical=8) == 8


def test_los_nucleos_fisicos_son_solo_los_que_el_proceso_puede_usar(monkeypatch):
    # Un contenedor ve en /proc/cpuinfo el equipo entero aunque le hayan dado unos pocos
    # procesadores: los hilos 0 y 16 son el mismo núcleo, el 1 y el 17 otro.
    assert daimon_o.physical_cores(CPUINFO_16_NUCLEOS_32_HILOS, logical=32, allowed={0, 1, 16, 17}) == 2
    assert daimon_o.physical_cores(CPUINFO_16_NUCLEOS_32_HILOS, logical=32, allowed={0, 1, 2, 3}) == 4
    # Sin datos de núcleos, los procesadores permitidos mandan sobre los que tenga el equipo.
    assert daimon_o.physical_cores("", allowed={0, 1, 2, 3}) == 4

    # Leyendo el sistema, pregunta solo cuáles le tocan.
    monkeypatch.setattr(daimon_o, "_system_cpuinfo", lambda: CPUINFO_16_NUCLEOS_32_HILOS)
    monkeypatch.setattr(daimon_o, "_allowed_cpus", lambda: {0, 16})
    assert daimon_o.physical_cores() == 1


def test_el_perfil_solo_procesador_no_manda_nada_a_la_placa(tmp_path):
    _fill(tmp_path)
    paths = daimon_o.locate(catalog_model("daimon-o"), tmp_path)

    envs = daimon_o.engine_envs(paths, Path("/m"), cores=16, root=tmp_path, profile=daimon_o.cpu_profile(16))

    nucleo, code = envs[daimon_o.NUCLEO_ENV], envs[daimon_o.CODE_ENV]
    assert nucleo["DAIMON_CHARLA_GPU_LAYERS"] == "0"
    # La charla con todos los núcleos; los dos de visión trabajan a la vez y se los reparten.
    assert nucleo["DAIMON_CHARLA_THREADS"] == "16" and nucleo["DAIMON_NUCLEO_THREADS"] == "8"
    assert code["DAIMON_GPU_LAYERS"] == "0" and code["DAIMON_THREADS"] == "16"
    # Sin placa no hay expertos que dejar afuera de ella.
    assert "DAIMON_N_CPU_MOE" not in code
    assert code["DAIMON_CTX"] == "32768" and code["DAIMON_LLM_ALIAS"] == "mellum2.1"


@pytest.mark.parametrize(
    ("fisicos", "charla", "vision", "codigo"), [(2, "2", "2", "2"), (6, "6", "3", "6"), (64, "16", "8", "16")]
)
def test_los_hilos_del_perfil_solo_procesador_siguen_a_los_nucleos(tmp_path, fisicos, charla, vision, codigo):
    _fill(tmp_path)
    paths = daimon_o.locate(catalog_model("daimon-o"), tmp_path)

    envs = daimon_o.engine_envs(paths, Path("/m"), cores=fisicos, root=tmp_path, profile=daimon_o.cpu_profile(fisicos))

    nucleo, code = envs[daimon_o.NUCLEO_ENV], envs[daimon_o.CODE_ENV]
    assert (nucleo["DAIMON_CHARLA_THREADS"], nucleo["DAIMON_NUCLEO_THREADS"], code["DAIMON_THREADS"]) == (
        charla,
        vision,
        codigo,
    )


def test_con_placa_no_se_escriben_hilos_del_nucleo(tmp_path):
    """La máquina de referencia usa los que trae `start-nucleo.sh`: lo medido no cambia."""
    _fill(tmp_path)
    paths = daimon_o.locate(catalog_model("daimon-o"), tmp_path)

    nucleo = daimon_o.engine_envs(paths, Path("/m"), cores=12, root=tmp_path)[daimon_o.NUCLEO_ENV]

    assert "DAIMON_CHARLA_THREADS" not in nucleo and "DAIMON_NUCLEO_THREADS" not in nucleo


def test_configurar_sin_placa_escribe_el_perfil_solo_procesador(tmp_path, monkeypatch, capsys):
    _fill(tmp_path / "pesos")
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path / "pesos"))
    monkeypatch.setattr(daimon_o, "physical_cores", lambda *_a, **_k: 16)
    config = tmp_path / "cfg"

    assert (
        daimon_o.main(["configurar", "--bin", "/motor/bin/llama-server", "--config-dir", str(config), "--sin-placa"])
        == 0
    )

    assert "DAIMON_CHARLA_GPU_LAYERS=0" in (config / daimon_o.NUCLEO_ENV).read_text(encoding="utf-8")
    codigo = (config / daimon_o.CODE_ENV).read_text(encoding="utf-8")
    assert "DAIMON_GPU_LAYERS=0" in codigo and "DAIMON_THREADS=16" in codigo and "DAIMON_N_CPU_MOE" not in codigo


def test_configurar_sin_placa_avisa_si_quedo_la_configuracion_de_una_instalacion_con_placa(
    tmp_path, monkeypatch, capsys
):
    """Los archivos que ya existen no se pisan: si eran de una instalación con placa, Daimon-O
    seguiría pidiéndola y no arrancaría. Se dice cuál borrar."""
    _fill(tmp_path / "pesos")
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(tmp_path / "pesos"))
    config = tmp_path / "cfg"
    base = ["configurar", "--bin", "/motor/bin/llama-server", "--config-dir", str(config)]
    assert daimon_o.main(base) == 0
    capsys.readouterr()

    assert daimon_o.main([*base, "--sin-placa"]) == 1

    out = capsys.readouterr().out
    assert "AVISO" in out and str(config / daimon_o.CODE_ENV) in out and str(config / daimon_o.NUCLEO_ENV) in out
    # Repetir la instalación sin placa sobre una sin placa no avisa nada.
    for name in (daimon_o.NUCLEO_ENV, daimon_o.CODE_ENV):
        (config / name).unlink()
    assert daimon_o.main([*base, "--sin-placa"]) == 0
    assert daimon_o.main([*base, "--sin-placa"]) == 0
    assert "AVISO" not in capsys.readouterr().out
