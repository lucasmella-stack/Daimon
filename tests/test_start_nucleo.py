"""scripts/start-nucleo.sh (y su par .ps1): el enrutador de la visión local (12/11/2026)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _repo(tmp_path: Path, models: tuple[str, ...] = ("charla", "ocr", "vista")) -> tuple[Path, dict[str, str]]:
    (tmp_path / "scripts").mkdir()
    shutil.copy(ROOT / "scripts/start-nucleo.sh", tmp_path / "scripts")
    shutil.copy(ROOT / "scripts/start-nucleo.ps1", tmp_path / "scripts")
    spy = tmp_path / "llama-server"
    spy.write_text('#!/usr/bin/env python3\nimport sys,json\nprint(json.dumps(sys.argv[1:]))\n')
    spy.chmod(0o755)
    vision = tmp_path / "modelos" / "nucleo"
    vision.mkdir(parents=True)
    files = {
        "charla": ("gemma-4-E2B_q4_0-it.gguf",),
        "ocr": ("GLM-OCR-Q8_0.gguf", "mmproj-GLM-OCR-Q8_0.gguf"),
        "vista": ("Qwen3VL-2B-Instruct-Q4_K_M.gguf", "mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf"),
    }
    for name in models:
        for f in files[name]:
            (vision / f).touch()
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(
        DAIMON_NUCLEO_CONFIG="/dev/null", DAIMON_NUCLEO_BIN=str(spy), DAIMON_MODEL_DIR=str(tmp_path / "modelos")
    )
    return tmp_path, env


def _bash(repo: Path, env: dict[str, str], **extra) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["bash", str(repo / "scripts/start-nucleo.sh")], env={**env, **extra}, cwd=repo, capture_output=True, text=True
    )


def _sections(ini: Path) -> dict[str, dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    current = None
    for line in ini.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith(";"):
            continue
        if line.startswith("["):
            current = line.strip("[]")
            out[current] = {}
        elif current is not None:
            key, _, value = line.partition("=")
            out[current][key.strip()] = value.strip()
    return out


def test_the_router_serves_the_three_models_on_the_processor(tmp_path):
    repo, env = _repo(tmp_path)
    done = _bash(repo, env)
    assert done.returncode == 0, done.stdout + done.stderr
    ini = repo / ".daimon-runtime/nucleo-models.ini"
    args = json.loads(done.stdout.strip().splitlines()[-1])
    assert args == ["--host", "127.0.0.1", "--port", "8005", "--models-preset", str(ini), "--models-max", "3"]
    sections = _sections(ini)
    assert sections["*"]["device"] == "none"
    charla, ocr, vista = sections["daimon-charla"], sections["daimon-ocr"], sections["daimon-vista"]
    assert charla["model"].endswith("nucleo/gemma-4-E2B_q4_0-it.gguf") and "mmproj" not in charla
    assert (charla["threads"], charla["c"], charla["reasoning-budget"]) == ("6", "8192", "0")
    assert charla["chat-template-kwargs"] == '{"enable_thinking":false}'
    assert (ocr["threads"], ocr["image-max-tokens"], ocr["no-mmproj-offload"]) == ("3", "512", "true")
    assert vista["image-max-tokens"] == "256"


def test_the_voice_has_normal_priority_and_the_vision_low(tmp_path):
    # Medido el 12/11: con la visión en prioridad normal, Mellum caía de 26 a 5 tok/s mientras ella
    # leía; la charla no puede esperar (la voz), así que va con la prioridad de siempre.
    repo, env = _repo(tmp_path)
    _bash(repo, env)
    sections = _sections(repo / ".daimon-runtime/nucleo-models.ini")
    assert "prio" not in sections["daimon-charla"] and "prio" not in sections["*"]
    assert sections["daimon-ocr"]["prio"] == sections["daimon-vista"]["prio"] == "-1"
    # Y los hilos duermen en vez de girar: con poll 50 la charla caía a 2–4 tok/s con Mellum al lado.
    assert sections["*"]["poll"] == "0"


def test_host_goes_first_so_the_llm_pattern_never_matches_the_router(tmp_path):
    repo, env = _repo(tmp_path)
    args = json.loads(_bash(repo, env).stdout.strip().splitlines()[-1])
    assert args[0] == "--host"


def test_port_threads_and_budgets_come_from_the_environment(tmp_path):
    repo, env = _repo(tmp_path)
    done = _bash(
        repo, env, DAIMON_NUCLEO_PORT="18005", DAIMON_NUCLEO_THREADS="2", DAIMON_OCR_IMAGE_TOKENS="768",
        DAIMON_CHARLA_THREADS="4", DAIMON_CHARLA_CTX="4096",
    )
    args = json.loads(done.stdout.strip().splitlines()[-1])
    assert args[args.index("--port") + 1] == "18005"
    sections = _sections(repo / ".daimon-runtime/nucleo-models.ini")
    assert sections["daimon-ocr"]["threads"] == "2" and sections["daimon-ocr"]["image-max-tokens"] == "768"
    assert (sections["daimon-charla"]["threads"], sections["daimon-charla"]["c"]) == ("4", "4096")


def test_with_one_model_missing_it_serves_the_other(tmp_path):
    repo, env = _repo(tmp_path, models=("ocr",))
    done = _bash(repo, env)
    assert done.returncode == 0 and "AVISO: daimon-vista no está instalado" in done.stdout
    assert "AVISO: daimon-charla no está instalado" in done.stdout
    assert set(_sections(repo / ".daimon-runtime/nucleo-models.ini")) == {"*", "daimon-ocr"}


def test_without_models_it_does_not_start(tmp_path):
    repo, env = _repo(tmp_path, models=())
    done = _bash(repo, env)
    assert done.returncode == 1 and "no está instalado" in done.stdout
    assert "--models-preset" not in done.stdout


@pytest.mark.parametrize("bad", ["0", "tres", "a[$(id)]"])
def test_a_bad_number_stops_before_writing_anything(tmp_path, bad):
    repo, env = _repo(tmp_path)
    done = _bash(repo, env, DAIMON_NUCLEO_THREADS=bad)
    assert done.returncode == 1 and "entero positivo" in done.stdout
    assert not (repo / ".daimon-runtime/nucleo-models.ini").exists()


@pytest.mark.skipif(shutil.which("pwsh") is None, reason="sin PowerShell")
@pytest.mark.parametrize("models", [("charla", "ocr", "vista"), ("vista",), ("charla",)])
def test_the_windows_launcher_writes_the_same_presets(tmp_path, models):
    repo, env = _repo(tmp_path, models=models)
    assert _bash(repo, env).returncode == 0
    linux = _sections(repo / ".daimon-runtime/nucleo-models.ini")
    (repo / ".daimon-runtime/nucleo-models.ini").unlink()
    done = subprocess.run(
        ["pwsh", "-NoProfile", "-File", str(repo / "scripts/start-nucleo.ps1")],
        env=env,
        cwd=repo,
        capture_output=True,
        text=True,
    )
    assert done.returncode == 0, done.stdout + done.stderr
    assert _sections(repo / ".daimon-runtime/nucleo-models.ini") == linux
    assert json.loads(done.stdout.strip().splitlines()[-1])[:2] == ["--host", "127.0.0.1"]


@pytest.mark.parametrize("lanzador", ["sh", "ps1"])
def test_the_environment_wins_over_the_config_file_like_in_the_launcher(tmp_path, lanzador):
    # 12/11 (/optimus): el lanzador decide puerto y ventana con el entorno primero; si acá ganaba el
    # archivo, el host miraba :8015 con 2048 y el núcleo arrancaba en :9005 con 4096.
    if lanzador == "ps1" and shutil.which("pwsh") is None:
        pytest.skip("sin PowerShell")
    repo, env = _repo(tmp_path)
    config = repo / "nucleo.env"
    config.write_text(
        "DAIMON_CHARLA_CTX=4096\nDAIMON_NUCLEO_PORT=9005\nDAIMON_CHARLA_THREADS=4\nexport DAIMON_NUCLEO_THREADS=2\n",
        encoding="utf-8",
    )
    env = {**env, "DAIMON_NUCLEO_CONFIG": str(config), "DAIMON_CHARLA_CTX": "2048", "DAIMON_NUCLEO_PORT": "8015"}
    comando = (
        ["bash", str(repo / "scripts/start-nucleo.sh")]
        if lanzador == "sh"
        else ["pwsh", "-NoProfile", "-File", str(repo / "scripts/start-nucleo.ps1")]
    )
    done = subprocess.run(comando, env=env, cwd=repo, capture_output=True, text=True)
    assert done.returncode == 0, done.stdout + done.stderr
    args = json.loads(done.stdout.strip().splitlines()[-1])
    sections = _sections(repo / ".daimon-runtime/nucleo-models.ini")
    assert args[args.index("--port") + 1] == "8015"
    assert sections["daimon-charla"]["c"] == "2048"
    # Lo que el entorno no trae sigue saliendo del archivo, con o sin `export`.
    assert sections["daimon-charla"]["threads"] == "4" and sections["daimon-ocr"]["threads"] == "2"


def test_por_defecto_la_charla_queda_en_el_procesador(tmp_path):
    repo, env = _repo(tmp_path)
    assert _bash(repo, env).returncode == 0
    charla = _sections(repo / ".daimon-runtime/nucleo-models.ini")["daimon-charla"]
    assert "device" not in charla and "n-gpu-layers" not in charla


@pytest.mark.parametrize("lanzador", ["sh", "ps1"])
def test_con_capas_en_la_placa_la_charla_va_a_la_placa_y_la_vision_no(tmp_path, lanzador):
    """22/11: «poné la charla en la placa». Medido el 21/11: lee ~3× (3 turnos en frío 70–91 s → 11 s)
    y entra al lado de Mellum con 28 capas de expertos en RAM. La visión sigue en el procesador."""
    if lanzador == "ps1" and shutil.which("pwsh") is None:
        pytest.skip("sin PowerShell")
    repo, env = _repo(tmp_path)
    comando = (
        ["bash", str(repo / "scripts/start-nucleo.sh")]
        if lanzador == "sh"
        else ["pwsh", "-NoProfile", "-File", str(repo / "scripts/start-nucleo.ps1")]
    )
    done = subprocess.run(
        comando, env={**env, "DAIMON_CHARLA_GPU_LAYERS": "99"}, cwd=repo, capture_output=True, text=True
    )
    assert done.returncode == 0, done.stdout + done.stderr
    sections = _sections(repo / ".daimon-runtime/nucleo-models.ini")
    assert sections["*"]["device"] == "none"
    charla = sections["daimon-charla"]
    assert (charla["device"], charla["n-gpu-layers"], charla["flash-attn"]) == ("CUDA0", "99", "on")
    assert "device" not in sections["daimon-ocr"] and "device" not in sections["daimon-vista"]


@pytest.mark.parametrize("lanzador", ["sh", "ps1"])
def test_capas_en_la_placa_que_no_son_un_numero_no_arrancan(tmp_path, lanzador):
    if lanzador == "ps1" and shutil.which("pwsh") is None:
        pytest.skip("sin PowerShell")
    repo, env = _repo(tmp_path)
    comando = (
        ["bash", str(repo / "scripts/start-nucleo.sh")]
        if lanzador == "sh"
        else ["pwsh", "-NoProfile", "-File", str(repo / "scripts/start-nucleo.ps1")]
    )
    done = subprocess.run(
        comando, env={**env, "DAIMON_CHARLA_GPU_LAYERS": "todas"}, cwd=repo, capture_output=True, text=True
    )
    assert done.returncode != 0 and "CHARLA_GPU_LAYERS" in done.stdout


def test_otro_nucleo_al_lado_escribe_su_archivo_de_modelos_en_otro_lado(tmp_path):
    # scripts/daimon-o levanta el suyo con su carpeta: con un solo archivo pisaba el del núcleo de Daimon.
    repo, env = _repo(tmp_path)
    propio = tmp_path / "otra" / "nucleo-models.ini"
    done = _bash(repo, env, DAIMON_NUCLEO_PRESET=str(propio))
    assert done.returncode == 0, done.stdout + done.stderr
    assert json.loads(done.stdout.strip().splitlines()[-1])[5] == str(propio)
    assert "daimon-charla" in _sections(propio)
    assert not (repo / ".daimon-runtime/nucleo-models.ini").exists()
    # El lanzador reconoce al núcleo por ese nombre de archivo: con otro, `daimon down` no lo vería.
    mal = _bash(repo, env, DAIMON_NUCLEO_PRESET=str(tmp_path / "otra" / "modelos.ini"))
    assert mal.returncode != 0 and "nucleo-models.ini" in mal.stdout


@pytest.mark.skipif(shutil.which("pwsh") is None, reason="sin PowerShell")
def test_en_windows_otro_nucleo_tambien_escribe_su_archivo_en_otro_lado(tmp_path):
    repo, env = _repo(tmp_path)
    propio = tmp_path / "otra" / "nucleo-models.ini"

    def _ps1(preset: Path) -> subprocess.CompletedProcess:
        return subprocess.run(
            ["pwsh", "-NoProfile", "-File", str(repo / "scripts/start-nucleo.ps1")],
            env={**env, "DAIMON_NUCLEO_PRESET": str(preset)},
            cwd=repo,
            capture_output=True,
            text=True,
            check=False,
        )

    done = _ps1(propio)
    assert done.returncode == 0, done.stdout + done.stderr
    assert "daimon-charla" in _sections(propio)
    assert not (repo / ".daimon-runtime/nucleo-models.ini").exists()
    mal = _ps1(tmp_path / "otra" / "modelos.ini")
    assert mal.returncode != 0 and "nucleo-models.ini" in mal.stdout
