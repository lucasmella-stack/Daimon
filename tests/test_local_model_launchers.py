import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]

# El motor falso para los lanzadores de Windows. PowerShell 5.1 le saca las comillas a lo que les pasa a los
# programas: con la plantilla como argumento el motor de verdad no arrancaba, así que ahí va por el entorno.
WINDOWS_SPY = """#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
assert not [arg for arg in args if '"' in arg], "PowerShell 5.1 le saca las comillas"
template = os.environ.get("LLAMA_ARG_CHAT_TEMPLATE_KWARGS")
print(json.dumps(args + (["--chat-template-kwargs", template] if template else [])))
"""


def test_helper_has_its_own_context_and_disables_thinking(tmp_path):
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    shutil.copy(ROOT / "scripts/start-helper.sh", scripts)
    model = tmp_path / "helper.gguf"
    model.touch()
    spy = tmp_path / "llama-server"
    spy.write_text('#!/usr/bin/env python3\nimport sys,json\nprint(json.dumps(sys.argv[1:]))\n')
    spy.chmod(0o755)
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(DAIMON_HELPER_BIN=str(spy), DAIMON_HELPER_GGUF=str(model), DAIMON_HELPER_PORT="18002")
    result = subprocess.run(["bash", str(scripts / "start-helper.sh")], env=env, capture_output=True, text=True, check=True)
    args = json.loads(result.stdout)
    assert args[args.index("--port") + 1] == "18002"
    assert args[args.index("--parallel") + 1] == "1"
    assert json.loads(args[args.index("--chat-template-kwargs") + 1]) == {"enable_thinking": False}
    assert "--slot-save-path" not in args


@pytest.mark.skipif(shutil.which("pwsh") is None, reason="sin PowerShell")
def test_the_windows_helper_builds_the_same_command(tmp_path):
    model, spy = tmp_path / "helper.gguf", tmp_path / "llama-server"
    model.touch()
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(DAIMON_HELPER_BIN=str(spy), DAIMON_HELPER_GGUF=str(model), DAIMON_HELPER_PORT="18002")
    commands = []
    for shell, script in (["bash"], "start-helper.sh"), (["pwsh", "-NoProfile", "-File"], "start-helper.ps1"):
        spy.write_text(WINDOWS_SPY if script.endswith(".ps1") else WINDOWS_SPY.replace("assert not", "assert"))
        spy.chmod(0o755)
        result = subprocess.run(
            [*shell, str(ROOT / "scripts" / script)], env=env, cwd=tmp_path, capture_output=True, text=True, check=True
        )
        commands.append(json.loads(result.stdout.splitlines()[-1]))
    assert commands[0] == commands[1]


def test_n_cpu_moe_flag_only_appears_when_variable_is_set(tmp_path):
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    shutil.copy(ROOT / "scripts/start-llm.sh", scripts)
    model = tmp_path / "main.gguf"
    model.touch()
    spy = tmp_path / "llama-server"
    spy.write_text('#!/usr/bin/env python3\nimport sys,json\nprint(json.dumps(sys.argv[1:]))\n')
    spy.chmod(0o755)
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(DAIMON_LLAMA_BIN=str(spy), DAIMON_LLM_GGUF=str(model), DAIMON_N_CPU_MOE="40")
    result = subprocess.run(["bash", str(scripts / "start-llm.sh")], env=env, cwd=tmp_path, capture_output=True, text=True, check=True)
    args = json.loads(result.stdout.strip().splitlines()[-1])
    assert args[args.index("--n-cpu-moe") + 1] == "40"

    env2 = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env2.update(DAIMON_LLAMA_BIN=str(spy), DAIMON_LLM_GGUF=str(model))
    result2 = subprocess.run(["bash", str(scripts / "start-llm.sh")], env=env2, cwd=tmp_path, capture_output=True, text=True, check=True)
    args2 = json.loads(result2.stdout.strip().splitlines()[-1])
    assert "--n-cpu-moe" not in args2


def test_conflicting_moe_placement_flags_abort_with_a_clear_message(tmp_path):
    # Reviewer finding: DAIMON_CPU_MOE=1 (--cpu-moe, TODOS los expertos a CPU) y
    # DAIMON_N_CPU_MOE=N (--n-cpu-moe N, sólo N capas) son mutuamente excluyentes
    # en llama-server — pasar ambas hoy no avisa nada y deja que el binario elija
    # en silencio cuál gana.
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    shutil.copy(ROOT / "scripts/start-llm.sh", scripts)
    model = tmp_path / "main.gguf"
    model.touch()
    spy = tmp_path / "llama-server"
    spy.write_text('#!/usr/bin/env python3\nimport sys,json\nprint(json.dumps(sys.argv[1:]))\n')
    spy.chmod(0o755)
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(DAIMON_LLAMA_BIN=str(spy), DAIMON_LLM_GGUF=str(model),
               DAIMON_CPU_MOE="1", DAIMON_N_CPU_MOE="40")
    result = subprocess.run(["bash", str(scripts / "start-llm.sh")], env=env, cwd=tmp_path,
                             capture_output=True, text=True, check=False)
    assert result.returncode == 1
    assert "DAIMON_CPU_MOE" in result.stdout and "DAIMON_N_CPU_MOE" in result.stdout
    assert "==> llama-server" not in result.stdout


def test_missing_draft_never_launches_the_primary(tmp_path):
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    shutil.copy(ROOT / "scripts/start-llm.sh", scripts)
    model = tmp_path / "main.gguf"
    model.touch()
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(DAIMON_LLAMA_BIN="/bin/echo", DAIMON_LLM_GGUF=str(model),
               DAIMON_DRAFT_GGUF=str(tmp_path / "missing.gguf"), DAIMON_SLOT_PATH="slots")
    result = subprocess.run(["bash", str(scripts / "start-llm.sh")], env=env, cwd=tmp_path, capture_output=True, text=True, check=False)
    assert result.returncode == 1
    assert "draft GGUF no encontrado" in result.stdout
    assert "==> llama-server" not in result.stdout


def _llm_args(tmp_path, **extra):
    scripts = tmp_path / "scripts"
    scripts.mkdir(exist_ok=True)
    shutil.copy(ROOT / "scripts/start-llm.sh", scripts)
    model = tmp_path / "main.gguf"
    model.touch()
    mmproj = tmp_path / "mmproj.gguf"
    mmproj.touch()
    spy = tmp_path / "llama-server"
    spy.write_text('#!/usr/bin/env python3\nimport sys,json\nprint(json.dumps(sys.argv[1:]))\n')
    spy.chmod(0o755)
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(_launcher_env(spy, model, mmproj), **extra)
    result = subprocess.run(["bash", str(scripts / "start-llm.sh")], env=env, cwd=tmp_path,
                            capture_output=True, text=True, check=True)
    return json.loads(result.stdout.strip().splitlines()[-1]), result.stdout


def _launcher_env(spy, model, mmproj):
    return dict(DAIMON_LOCAL_MODEL_CONFIG="/dev/null", DAIMON_LLAMA_BIN=str(spy),
                DAIMON_LLM_GGUF=str(model), DAIMON_LLM_MMPROJ=str(mmproj))


def test_an_image_always_fits_in_the_ubatch_with_room_to_spare(tmp_path):
    # 29/10: con Gemma 4 la imagen se lee con atención no causal y tiene que entrar
    # ENTERA en una tanda (GGML_ASSERT n_ubatch >= n_tokens). 4/11: el techo por imagen
    # se pasa con fotos no cuadradas (640x360 tiró llama-server con techo 256 y tanda 256),
    # así que el techo queda en la mitad de la tanda. Con tanda 512 y techo 256 entraron todas.
    args, out = _llm_args(tmp_path, DAIMON_UBATCH="512", DAIMON_IMAGE_MIN_TOKENS="1024",
                          DAIMON_IMAGE_MAX_TOKENS="2048")
    assert args[args.index("--ubatch-size") + 1] == "512"
    assert args[args.index("--image-max-tokens") + 1] == "256"
    assert args[args.index("--image-min-tokens") + 1] == "256"
    assert "256" in out and "tanda" in out

    small, _ = _llm_args(tmp_path, DAIMON_UBATCH="256")
    assert small[small.index("--image-max-tokens") + 1] == "128"


def test_by_default_it_serves_gemma_with_the_measured_recipe(tmp_path):
    # 5/11: sin perfil arranca lo que corre en producción (Gemma 4 E4B, tanda 512, 256 por
    # imagen), no el Qwen de septiembre, cuyo 1024..2048 por imagen tira a Gemma.
    args, _ = _llm_args(tmp_path)
    assert args[args.index("--alias") + 1] == "gemma4-e4b"
    assert args[args.index("--ubatch-size") + 1] == "512"
    assert args[args.index("--image-min-tokens") + 1] == "256"
    assert args[args.index("--image-max-tokens") + 1] == "256"


def test_a_profile_with_its_own_budget_keeps_it(tmp_path):
    # El perfil de Qwen3-VL fija 1024..2048 con una tanda que los contiene.
    args, out = _llm_args(tmp_path, DAIMON_UBATCH="4096", DAIMON_IMAGE_MIN_TOKENS="1024",
                          DAIMON_IMAGE_MAX_TOKENS="2048")
    assert args[args.index("--image-min-tokens") + 1] == "1024"
    assert args[args.index("--image-max-tokens") + 1] == "2048"
    assert "tanda" not in out


def test_thinking_out_loud_is_off_unless_asked(tmp_path):
    args, _ = _llm_args(tmp_path)
    assert args[args.index("--reasoning-budget") + 1] == "0"
    assert json.loads(args[args.index("--chat-template-kwargs") + 1]) == {"enable_thinking": False}

    thinking, _ = _llm_args(tmp_path, DAIMON_LLM_THINKING="1")
    assert "--reasoning-budget" not in thinking
    assert "--chat-template-kwargs" not in thinking


def test_agent_mode_allows_thinking_but_stays_quiet_by_default(tmp_path):
    # 9/11: con `--reasoning-budget 0` el servidor no deja pensar ni aunque el pedido lo pida
    # (el pensamiento sale mezclado en la respuesta). En modo `agente` el presupuesto queda
    # abierto y la plantilla sigue callada por defecto: el chat y la voz no cambian, y el
    # agente de código lo prende en su pedido. Probado en el pod y acá con el binario de producción.
    args, _ = _llm_args(tmp_path, DAIMON_LLM_THINKING="agente")
    assert args[args.index("--reasoning-budget") + 1] == "-1"
    assert json.loads(args[args.index("--chat-template-kwargs") + 1]) == {
        "enable_thinking": False
    }
    assert (
        args.count("--reasoning-budget") == 1
        and args.count("--chat-template-kwargs") == 1
    )


def test_an_unknown_thinking_mode_stops_the_launcher(tmp_path):
    # Un valor mal escrito («agent», «si») caía en silencio en «apagado»: el host podía creer otra cosa.
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    shutil.copy(ROOT / "scripts/start-llm.sh", scripts)
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(DAIMON_LOCAL_MODEL_CONFIG="/dev/null", DAIMON_LLM_THINKING="agent")
    result = subprocess.run(
        ["bash", str(scripts / "start-llm.sh")],
        env=env,
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 1 and "DAIMON_LLM_THINKING" in result.stdout


def test_a_budget_already_inside_half_the_ubatch_is_kept(tmp_path):
    args, out = _llm_args(tmp_path, DAIMON_UBATCH="512", DAIMON_IMAGE_MIN_TOKENS="64",
                          DAIMON_IMAGE_MAX_TOKENS="200")
    assert args[args.index("--image-min-tokens") + 1] == "64"
    assert args[args.index("--image-max-tokens") + 1] == "200"
    assert "tanda" not in out


def test_a_low_floor_survives_when_only_the_ceiling_is_cut(tmp_path):
    args, _ = _llm_args(tmp_path, DAIMON_UBATCH="256", DAIMON_IMAGE_MIN_TOKENS="64")
    assert args[args.index("--image-min-tokens") + 1] == "64"
    assert args[args.index("--image-max-tokens") + 1] == "128"


def test_gemma_mtp_flags_reach_llama_server_only_when_set(tmp_path):
    # Medido el 4→5/11: MTP con n-max 5 y p-min 0,6 más checkpoints cada 256 tokens, sin --swa-full.
    draft = tmp_path / "mtp.gguf"
    draft.touch()
    args, _ = _llm_args(tmp_path, DAIMON_DRAFT_GGUF=str(draft), DAIMON_DRAFT_TYPE="draft-mtp",
                     DAIMON_DRAFT_TOKENS="5", DAIMON_DRAFT_P_MIN="0.6", DAIMON_CHECKPOINT_MIN_STEP="256")
    assert args[args.index("--spec-type") + 1] == "draft-mtp"
    assert args[args.index("--spec-draft-n-max") + 1] == "5"
    assert args[args.index("--spec-draft-p-min") + 1] == "0.6"
    assert args[args.index("--checkpoint-min-step") + 1] == "256"
    assert "--threads-draft" not in args

    plain, _ = _llm_args(tmp_path)
    assert not {"--spec-type", "--spec-draft-p-min", "--checkpoint-min-step"} & set(plain)


def test_a_text_only_model_is_served_blind_on_purpose(tmp_path):
    # 12/11: Mellum, el modelo de código, no tiene proyector. Sin `none` el lanzador le cargaba
    # el de Gemma (la ruta por defecto existe) y llama-server se caía al arrancar.
    args, out = _llm_args(tmp_path, DAIMON_LLM_MMPROJ="none")
    assert not {"--mmproj", "--image-min-tokens", "--image-max-tokens"} & set(args)
    assert "AVISO" not in out and "sin visión" in out


def test_an_mtp_head_inside_the_model_needs_no_draft_file(tmp_path):
    # 12/11: la MTP de Mellum viene dentro del mismo GGUF (27–28 tok/s con n-max 1 en la 1650).
    args, _ = _llm_args(tmp_path, DAIMON_DRAFT_TYPE="draft-mtp", DAIMON_DRAFT_TOKENS="1")
    assert "--model-draft" not in args
    assert args[args.index("--spec-type") + 1] == "draft-mtp"
    assert args[args.index("--spec-draft-n-max") + 1] == "1"


def test_a_separate_draft_still_gets_its_threads_when_asked(tmp_path):
    draft = tmp_path / "draft.gguf"
    draft.touch()
    args, _ = _llm_args(tmp_path, DAIMON_DRAFT_GGUF=str(draft), DAIMON_DRAFT_THREADS="2")
    assert args[args.index("--threads-draft") + 1] == "2"


def test_sleeping_threads_and_low_priority_only_when_asked(tmp_path):
    # 12/11: con el núcleo, Mellum arranca con poll 0 y nice 10 para que la charla le gane el procesador.
    args, out = _llm_args(tmp_path)
    assert "--poll" not in args and "prioridad" not in out
    args, out = _llm_args(tmp_path, DAIMON_LLM_POLL="0", DAIMON_LLM_NICE="10")
    assert args[args.index("--poll") + 1] == "0" and "nice 10" in out


def test_the_low_priority_reaches_llama_server_itself(tmp_path):
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    shutil.copy(ROOT / "scripts/start-llm.sh", scripts)
    (tmp_path / "main.gguf").touch()
    spy = tmp_path / "llama-server"
    spy.write_text("#!/usr/bin/env python3\nimport os\nprint(f'nice={os.nice(0)}')\n")
    spy.chmod(0o755)
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(_launcher_env(spy, tmp_path / "main.gguf", "none"), DAIMON_LLM_NICE="10")
    result = subprocess.run(["bash", str(scripts / "start-llm.sh")], env=env, cwd=tmp_path,
                            capture_output=True, text=True, check=True)
    assert result.stdout.strip().splitlines()[-1] == f"nice={min(19, os.nice(0) + 10)}"


@pytest.mark.parametrize(("var", "valor"), [("DAIMON_LLM_POLL", "101"), ("DAIMON_LLM_POLL", "x"),
                                            ("DAIMON_LLM_NICE", "20"), ("DAIMON_LLM_NICE", "-5")])
def test_a_bad_poll_or_nice_stops_the_launcher(tmp_path, var, valor):
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    shutil.copy(ROOT / "scripts/start-llm.sh", scripts)
    (tmp_path / "main.gguf").touch()
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(_launcher_env(tmp_path / "no-corre", tmp_path / "main.gguf", "none"), **{var: valor})
    result = subprocess.run(["bash", str(scripts / "start-llm.sh")], env=env, cwd=tmp_path,
                            capture_output=True, text=True, check=False)
    assert result.returncode == 1 and f"{var} tiene que ser" in result.stdout


def test_a_non_numeric_budget_stops_before_any_arithmetic(tmp_path):
    marker = tmp_path / "ran"
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    shutil.copy(ROOT / "scripts/start-llm.sh", scripts)
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(DAIMON_LOCAL_MODEL_CONFIG="/dev/null", DAIMON_UBATCH=f"a[$(touch {marker})]")
    result = subprocess.run(["bash", str(scripts / "start-llm.sh")], env=env, cwd=tmp_path,
                            capture_output=True, text=True, check=False)
    assert result.returncode == 1 and "DAIMON_UBATCH tiene que ser un número entero" in result.stdout
    assert not marker.exists()


def test_a_leading_zero_is_rejected_not_read_as_octal(tmp_path):
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    shutil.copy(ROOT / "scripts/start-llm.sh", scripts)
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(DAIMON_LOCAL_MODEL_CONFIG="/dev/null", DAIMON_UBATCH="0512")
    result = subprocess.run(["bash", str(scripts / "start-llm.sh")], env=env, cwd=tmp_path,
                            capture_output=True, text=True, check=False)
    assert result.returncode == 1 and "DAIMON_UBATCH tiene que ser un número entero" in result.stdout


@pytest.mark.skipif(shutil.which("pwsh") is None, reason="sin PowerShell")
@pytest.mark.parametrize(
    "extra",
    [
        {},
        {"DAIMON_UBATCH": "512"},
        {"DAIMON_UBATCH": "256", "DAIMON_IMAGE_MIN_TOKENS": "64"},
        {"DAIMON_UBATCH": "512", "DAIMON_IMAGE_MIN_TOKENS": "900", "DAIMON_IMAGE_MAX_TOKENS": "700"},
        {"DAIMON_DRAFT_TYPE": "draft-mtp", "DAIMON_DRAFT_TOKENS": "5", "DAIMON_DRAFT_P_MIN": "0.6",
         "DAIMON_CHECKPOINT_MIN_STEP": "256"},
        {"DAIMON_DRAFT_THREADS": "2"},
        {"DAIMON_LLM_THINKING": "1"},
        {"DAIMON_LLM_THINKING": "agente"},
        {"DAIMON_LLM_MMPROJ": "none"},
        {"DAIMON_DRAFT_GGUF": "", "DAIMON_DRAFT_TYPE": "draft-mtp", "DAIMON_DRAFT_TOKENS": "1"},
        {"DAIMON_LLM_POLL": "0"},
    ],
    ids=[
        "defaults",
        "tanda-512",
        "piso-bajo",
        "piso-sobre-techo",
        "mtp",
        "hilos-del-borrador",
        "pensar",
        "pensar-agente",
        "sin-vision",
        "mtp-adentro",
        "hilos-que-duermen",
    ],
)
def test_the_windows_launcher_builds_the_same_command(tmp_path, extra):
    # El techo de imagen y los flags de la MTP viven en los dos lanzadores; el de Windows
    # no tenía ningún test que lo corriera, sólo la paridad de nombres de flags.
    if any(k.startswith("DAIMON_DRAFT_") for k in extra) and "DAIMON_DRAFT_GGUF" not in extra:
        draft = tmp_path / "draft.gguf"
        draft.touch()
        extra = {"DAIMON_DRAFT_GGUF": str(draft), **extra}
    linux, _ = _llm_args(tmp_path, **extra)
    (tmp_path / "llama-server").write_text(WINDOWS_SPY)
    shutil.copy(ROOT / "scripts/start-llm.ps1", tmp_path / "scripts")
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(_launcher_env(tmp_path / "llama-server", tmp_path / "main.gguf", tmp_path / "mmproj.gguf"),
               **extra)
    result = subprocess.run(["pwsh", "-NoProfile", "-File", str(tmp_path / "scripts" / "start-llm.ps1")],
                            env=env, cwd=tmp_path, capture_output=True, text=True, check=True)
    windows = json.loads([line for line in result.stdout.splitlines() if line.startswith("[")][-1])
    assert windows == linux


@pytest.mark.skipif(shutil.which("pwsh") is None, reason="sin PowerShell")
@pytest.mark.parametrize("modo", ["agent", "AGENTE", "si"])
def test_the_windows_launcher_also_stops_on_an_unknown_thinking_mode(tmp_path, modo):
    # Los dos lanzadores rechazan lo mismo: «AGENTE» no es «agente» en ninguno.
    linux = tmp_path / "scripts"
    linux.mkdir()
    shutil.copy(ROOT / "scripts/start-llm.sh", linux)
    shutil.copy(ROOT / "scripts/start-llm.ps1", linux)
    (tmp_path / "main.gguf").touch()
    (tmp_path / "mmproj.gguf").touch()
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(
        _launcher_env(
            tmp_path / "llama-server", tmp_path / "main.gguf", tmp_path / "mmproj.gguf"
        ),
        DAIMON_LLM_THINKING=modo,
    )
    for orden in (
        ["bash", str(linux / "start-llm.sh")],
        ["pwsh", "-NoProfile", "-File", str(linux / "start-llm.ps1")],
    ):
        result = subprocess.run(
            orden, env=env, cwd=tmp_path, capture_output=True, text=True, check=False
        )
        assert result.returncode == 1, orden
        assert "DAIMON_LLM_THINKING tiene que ser 0, 1 o agente" in result.stdout, orden
