#!/usr/bin/env bash
# Levanta llama-server con el modelo de producción de Daimon en :8000.
# API OpenAI-compatible — el host lo consume directo, sin intermediarios.
#
# Receta validada (medida con gpt-oss, portada a Qwen3-VL y desde el 16/10 con Gemma 4 E4B):
#   --parallel 2      dos charlas a la vez (el chat y el Observador o un bot)
#   --kv-unified      un solo KV para los dos slots: lo medido el 4→5/11 corre así
#   --slot-save-path  donde llama-server guarda slots si se le pide (NUNCA /tmp: es RAM)
#   -ctk/-ctv q8_0    cache cuantizado; ocupa ~4x menos
#
# Prerequisitos:
#   llama-server instalado  → scripts/install-llama.sh
#   el GGUF del modelo      → ver DAIMON_LLM_GGUF abajo
#
# Variables de entorno:
#   DAIMON_LLM_PORT     Puerto (default: 8000)
#   DAIMON_MODEL_DIR    Directorio de los GGUF (default: ~/models/daimon)
#   DAIMON_LLM_GGUF     GGUF a servir (default: gemma-4-E4B-it-Q4_0.gguf)
#   DAIMON_LLM_MMPROJ   Proyector multimodal; si falta, se sirve sin visión.
#                       `none`: el modelo es sólo texto (Mellum, el de código) y no se avisa.
#   DAIMON_LLM_ALIAS    Alias OpenAI expuesto (default: gemma4-e4b). Tiene que
#                       coincidir con DEFAULT_LLAMA_MODEL en el host.
#   DAIMON_SLOT_PATH    Dir de --slot-save-path (default: <MODEL_DIR>/slots_gemma4-e4b)
#   DAIMON_CTX          Ventana de contexto (default: 16384)
#   DAIMON_THREADS      Hilos CPU (default: 10)
#   DAIMON_GPU_LAYERS   Capas en GPU; sin setear, llama-server decide
#   DAIMON_N_CPU_MOE    Nº de capas MoE que se fuerzan a CPU (--n-cpu-moe N);
#                       sin setear, no se pasa la flag
#   DAIMON_IMAGE_MIN_TOKENS  Piso de tokens visuales por imagen (default: 256)
#   DAIMON_IMAGE_MAX_TOKENS  Techo de tokens visuales por imagen (default: 256)
#   DAIMON_UBATCH       Tokens por tanda (--ubatch-size, default: 512).
#                       Con él seteado, el techo por imagen queda en la mitad (ver abajo).
#   DAIMON_DRAFT_GGUF   Borrador para decodificación especulativa (o la MTP del modelo);
#                       con DAIMON_DRAFT_TYPE, _TOKENS, _P_MIN y _THREADS (_THREADS sólo
#                       se pasa si está seteado: la MTP no lleva hilos propios).
#                       Sin archivo y con DAIMON_DRAFT_TYPE: la MTP viene dentro del modelo.
#   DAIMON_CHECKPOINT_MIN_STEP  Paso de los checkpoints de la ventana deslizante (Gemma).
#   DAIMON_LLM_POLL     Cuánto esperan girando los hilos entre tandas (--poll 0..100; llama.cpp: 50).
#   DAIMON_LLM_NICE     Prioridad baja para todo el proceso (nice 0..19, default 0).
#                       Con el núcleo local, el lanzador arranca a Mellum con nice 10 y poll 0
#                       para que la charla le gane el procesador (docs/guides/vision-chica.md).
#   DAIMON_LLM_THINKING  Razonamiento del modelo (default: apagado). `1` lo deja pensar siempre;
#                       `agente` lo deja callado para el chat y la voz y permite que el agente
#                       de código lo prenda en su pedido (el host lee el mismo valor).
#
# Los fine-tunes propios (daimon-x, daimon-r) NO se sirven acá: están archivados
# en Hugging Face y su LoRA no encaja en este backbone. Para volver a ellos hay
# que bajarlos a mano (ya no están en el catálogo de descarga) y apuntar DAIMON_LLM_GGUF.

set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODEL_CONFIG="${DAIMON_LOCAL_MODEL_CONFIG:-$REPO/.daimon-runtime/local-model.env}"
if [[ -f "$MODEL_CONFIG" ]]; then
    set -a
    source "$MODEL_CONFIG"
    set +a
fi

# Un código apagado a mano en el traje (`DAIMON_LLM_APAGADO=1`, lo escribe `daimon_o escribir-perfil`):
# no se levanta nada, ni siquiera con un GGUF que esté en disco.
if [[ "${DAIMON_LLM_APAGADO:-0}" == "1" ]]; then
    echo "código apagado por el traje (DAIMON_LLM_APAGADO=1): no levanta llama-server."
    exit 0
fi

PORT="${DAIMON_LLM_PORT:-8000}"
MODEL_DIR="${DAIMON_MODEL_DIR:-$HOME/models/daimon}"
GGUF_FILE="${DAIMON_LLM_GGUF:-${MODEL_DIR}/gemma-4-E4B-it-Q4_0.gguf}"
MMPROJ="${DAIMON_LLM_MMPROJ:-${MODEL_DIR}/mmproj-gemma-4-E4B-it-Q8_0.gguf}"
MODEL_ALIAS="${DAIMON_LLM_ALIAS:-gemma4-e4b}"
SLOT_PATH="${DAIMON_SLOT_PATH:-${MODEL_DIR}/slots_gemma4-e4b}"
N_CTX="${DAIMON_CTX:-16384}"
N_THREADS="${DAIMON_THREADS:-10}"

# Presupuesto visual: 256 tokens por imagen, la mitad de la tanda de 512 (ver abajo).
# Es lo medido con Gemma 4 E4B el 4/11. Con Qwen3-VL (parche 16, merge 2) se usaba
# 1024..2048: el propio llama.cpp avisa que Qwen-VL necesita 1024 de piso para el
# grounding (ggml-org/llama.cpp#16842), así que su perfil los fija a mano junto con una
# tanda que los contenga.
IMAGE_MIN_TOKENS="${DAIMON_IMAGE_MIN_TOKENS:-256}"
IMAGE_MAX_TOKENS="${DAIMON_IMAGE_MAX_TOKENS:-256}"

# Una imagen tiene que entrar ENTERA en una tanda en los modelos que la leen con
# atención no causal (Gemma 4): si no, llama-server se cae con GGML_ASSERT
# "non-causal attention requires n_ubatch >= n_tokens". El 29/10 Gemma corría con
# tandas de 256 (con 512 y --swa-full la GTX 1650 se quedaba sin memoria; sin --swa-full
# entra, medido el 4/11) y 1024..2048 por imagen: la primera foto en modo Local lo tiró.
#
# El techo de tokens por imagen NO es exacto: con una foto que no es cuadrada la grilla
# se redondea y se pasa. El 4/11, con techo 256 y tanda 256, un PNG de 640x360 (y uno de
# 360x640) tiró llama-server; los cuadrados no. Con techo 256 y tanda 512 entraron las 8
# proporciones probadas, hasta 1920x1080 y 1080x1920. Por eso el techo queda en la mitad
# de la tanda: lugar para el redondeo.
UBATCH="${DAIMON_UBATCH:-512}"
# Se validan antes de la aritmética: bash evalúa `$(( ))` y `(( ))` como expresión, y un
# valor como `a[$(cmd)]` corre cmd.
for name in UBATCH IMAGE_MIN_TOKENS IMAGE_MAX_TOKENS; do
    value="${!name}"
    # Sin ceros a la izquierda: bash lee 010 como octal (8).
    if [[ -n "$value" && ! "$value" =~ ^(0|[1-9][0-9]*)$ ]]; then
        echo "ERROR: DAIMON_${name} tiene que ser un número entero, no «${value}»."
        exit 1
    fi
done
# Un modo mal escrito caía en «apagado» sin avisar, y el host podía creer otra cosa.
THINKING="${DAIMON_LLM_THINKING:-0}"
if [[ ! "$THINKING" =~ ^(0|1|agente)$ ]]; then
    echo "ERROR: DAIMON_LLM_THINKING tiene que ser 0, 1 o agente, no «${THINKING}»."
    exit 1
fi
if [[ -n "$UBATCH" ]]; then
    IMAGE_CAP=$(( UBATCH / 2 ))
    if (( IMAGE_MAX_TOKENS > IMAGE_CAP )); then
        echo "AVISO: una imagen tiene que entrar en una tanda con margen: techo de imagen $IMAGE_MAX_TOKENS -> $IMAGE_CAP tokens (la mitad de DAIMON_UBATCH=$UBATCH)."
        IMAGE_MAX_TOKENS="$IMAGE_CAP"
    fi
    if (( IMAGE_MIN_TOKENS > IMAGE_MAX_TOKENS )); then IMAGE_MIN_TOKENS="$IMAGE_MAX_TOKENS"; fi
fi

# El binario puede no estar en el PATH: compilado a mano vive en el build de
# llama.cpp, y ahí es donde termina si seguiste el README en vez de instalarlo
# en /usr/local/bin. Se busca en los lugares conocidos antes de rendirse.
LLAMA_BIN="${DAIMON_LLAMA_BIN:-}"
if [[ -z "$LLAMA_BIN" ]]; then
    for candidate in \
        "$(command -v llama-server 2>/dev/null || true)" \
        "$HOME/.local/src/llama.cpp/build/bin/llama-server" \
        "$HOME/llama.cpp/build/bin/llama-server" \
        "/usr/local/bin/llama-server"; do
        if [[ -n "$candidate" && -x "$candidate" ]]; then LLAMA_BIN="$candidate"; break; fi
    done
fi
if [[ -z "$LLAMA_BIN" ]]; then
    echo "ERROR: llama-server no encontrado."
    echo "  Buscado en: PATH, ~/.local/src/llama.cpp/build/bin, ~/llama.cpp/build/bin, /usr/local/bin"
    echo "  Instalá con: bash scripts/install-llama.sh  (o seteá DAIMON_LLAMA_BIN)"
    exit 1
fi

# DAIMON_CPU_MOE (--cpu-moe: TODOS los expertos a CPU) y DAIMON_N_CPU_MOE
# (--n-cpu-moe N: sólo N capas) son flags de colocación mutuamente excluyentes
# en llama-server. Pasar ambas dejaba que el binario decidiera en silencio
# cuál gana — se aborta acá con un mensaje claro en vez de eso.
if [[ "${DAIMON_CPU_MOE:-0}" == "1" && -n "${DAIMON_N_CPU_MOE:-}" ]]; then
    echo "ERROR: DAIMON_CPU_MOE=1 y DAIMON_N_CPU_MOE están seteadas juntas (flags de colocación en conflicto)."
    echo "  Usá una sola: DAIMON_CPU_MOE=1 (--cpu-moe, todos los expertos a CPU) o DAIMON_N_CPU_MOE=N (--n-cpu-moe N)."
    exit 1
fi

if [[ ! -f "$GGUF_FILE" ]]; then
    echo "ERROR: no existe el GGUF: $GGUF_FILE"
    echo "  Seteá DAIMON_LLM_GGUF, o bajá el modelo a $MODEL_DIR"
    exit 1
fi

# El slot-save-path en tmpfs se pierde al reiniciar Y compite por RAM con el
# modelo. Los estados pesan cientos de MB cada uno: tiene que ser disco real.
case "$SLOT_PATH" in
    /tmp/*|/dev/shm/*)
        echo "ERROR: DAIMON_SLOT_PATH apunta a tmpfs (RAM): $SLOT_PATH"
        echo "  Los estados nativos necesitan disco real."
        exit 1
        ;;
esac
mkdir -p "$SLOT_PATH"

ARGS=(
    --model          "$GGUF_FILE"
    --host           "127.0.0.1"
    --port           "$PORT"
    --ctx-size       "$N_CTX"
    --threads        "$N_THREADS"
    --alias          "$MODEL_ALIAS"
    --parallel       2
    --slot-save-path "$SLOT_PATH"
    -ctk q8_0 -ctv q8_0 -fa on --kv-unified
)

# Visión: sin el proyector el modelo sirve igual, solo que ciego. Se avisa, salvo que el
# perfil diga que el modelo es sólo texto (`none`): ahí el proyector de Gemma, que es la
# ruta por defecto, lo tiraría al arrancar.
if [[ "$MMPROJ" == "none" ]]; then
    MMPROJ=""
    echo "    sin visión: el modelo es sólo texto (DAIMON_LLM_MMPROJ=none)."
elif [[ -f "$MMPROJ" ]]; then
    ARGS+=(--mmproj "$MMPROJ"
           --image-min-tokens "$IMAGE_MIN_TOKENS"
           --image-max-tokens "$IMAGE_MAX_TOKENS")
else
    echo "AVISO: sin mmproj en $MMPROJ — se sirve SIN visión."
fi

[[ -n "$UBATCH" ]] && ARGS+=(--ubatch-size "$UBATCH")
[[ -n "${DAIMON_GPU_LAYERS:-}" ]] && ARGS+=(--n-gpu-layers "$DAIMON_GPU_LAYERS")
[[ -n "${DAIMON_LLM_DEVICE:-}" ]] && ARGS+=(--device "$DAIMON_LLM_DEVICE")
[[ "${DAIMON_CPU_MOE:-0}" == "1" ]] && ARGS+=(--cpu-moe)
[[ -n "${DAIMON_N_CPU_MOE:-}" ]] && ARGS+=(--n-cpu-moe "$DAIMON_N_CPU_MOE")
[[ "${DAIMON_MMPROJ_OFFLOAD:-1}" == "0" ]] && ARGS+=(--no-mmproj-offload)
[[ "${DAIMON_LLM_FIT:-on}" == "off" ]] && ARGS+=(--fit off)

if [[ -n "${DAIMON_LORA_GGUF:-}" ]]; then
    [[ -f "$DAIMON_LORA_GGUF" ]] || { echo "ERROR: LoRA GGUF no encontrado"; exit 1; }
    ARGS+=(--lora "$DAIMON_LORA_GGUF")
fi

# Speculation is opt-in; the draft must match this exact target model.
# Gemma 4 E4B con su MTP (medido el 4→5/11 en GPU): DAIMON_DRAFT_TYPE=draft-mtp,
# DAIMON_DRAFT_TOKENS=5 y DAIMON_DRAFT_P_MIN=0.6 (corta los borradores poco seguros).
if [[ -n "${DAIMON_DRAFT_GGUF:-}" ]]; then
    [[ -f "$DAIMON_DRAFT_GGUF" ]] || { echo "ERROR: draft GGUF no encontrado"; exit 1; }
    ARGS+=(--model-draft "$DAIMON_DRAFT_GGUF"
           --spec-type "${DAIMON_DRAFT_TYPE:-draft-eagle3}"
           --spec-draft-n-max "${DAIMON_DRAFT_TOKENS:-2}")
    # La MTP corre dentro del mismo modelo: sólo un borrador aparte necesita sus hilos.
    [[ -n "${DAIMON_DRAFT_THREADS:-}" ]] && ARGS+=(--threads-draft "$DAIMON_DRAFT_THREADS")
    [[ -n "${DAIMON_DRAFT_P_MIN:-}" ]] && ARGS+=(--spec-draft-p-min "$DAIMON_DRAFT_P_MIN")
elif [[ -n "${DAIMON_DRAFT_TYPE:-}" ]]; then
    # La MTP dentro del mismo GGUF (Mellum 2.1, medido el 11/11: n-max 1, 80 % aceptada).
    ARGS+=(--spec-type "$DAIMON_DRAFT_TYPE" --spec-draft-n-max "${DAIMON_DRAFT_TOKENS:-2}")
    [[ -n "${DAIMON_DRAFT_P_MIN:-}" ]] && ARGS+=(--spec-draft-p-min "$DAIMON_DRAFT_P_MIN")
fi

# Cada cuántos tokens guarda llama.cpp un punto de la ventana deslizante de Gemma. Por
# defecto 8192: sin --swa-full el prefijo (el kernel) no se reusaba entre turnos. Con
# 256 se reusa (2874 tokens -> 9, medido el 3/11) y no hace falta --swa-full.
[[ -n "${DAIMON_CHECKPOINT_MIN_STEP:-}" ]] && ARGS+=(--checkpoint-min-step "$DAIMON_CHECKPOINT_MIN_STEP")

# Hilos que duermen en vez de girar y prioridad baja: medido el 12/11 con Mellum escribiendo y
# Gemma E2B charlando en el mismo procesador. Con poll 50 y la misma prioridad los dos caían a
# 2–4 tok/s; con Mellum en nice 10 y poll 0 la charla anda a 12 tok/s (como sola) y Mellum se
# pausa mientras ella habla y vuelve a 27.
POLL="${DAIMON_LLM_POLL:-}"
if [[ -n "$POLL" ]]; then
    if [[ ! "$POLL" =~ ^(0|[1-9][0-9]?|100)$ ]]; then
        echo "ERROR: DAIMON_LLM_POLL tiene que ser un entero de 0 a 100, no «${POLL}»."
        exit 1
    fi
    ARGS+=(--poll "$POLL")
fi
NICE="${DAIMON_LLM_NICE:-0}"
if [[ ! "$NICE" =~ ^(0|[1-9]|1[0-9])$ ]]; then
    echo "ERROR: DAIMON_LLM_NICE tiene que ser un entero de 0 a 19, no «${NICE}»."
    exit 1
fi

# Gemma escribe su razonamiento en la respuesta y la estira: va apagado salvo que se pida.
# En modo `agente` la plantilla sigue callada por defecto (chat y voz no cambian) pero el
# presupuesto queda abierto: con `--reasoning-budget 0` el servidor no deja pensar ni al pedido
# que lo pide, y el pensamiento sale mezclado en la respuesta (medido el 9/11).
if [[ "$THINKING" == "agente" ]]; then
    ARGS+=(--reasoning-budget -1 --chat-template-kwargs '{"enable_thinking":false}')
elif [[ "$THINKING" != "1" ]]; then
    ARGS+=(--reasoning-budget 0 --chat-template-kwargs '{"enable_thinking":false}')
fi

echo "==> llama-server en 127.0.0.1:${PORT}"
echo "    binario: $LLAMA_BIN"
echo "    modelo: $GGUF_FILE"
echo "    alias:  $MODEL_ALIAS   (el host debe pedir este mismo)"
echo "    ctx:    $N_CTX · threads: $N_THREADS · slots: 2"
# `[[ ... ]] && echo` acá NO: con set -e, el && devuelve 1 cuando no hay
# mmproj y el script se corta justo en el caso sin visión.
if [[ -f "$MMPROJ" ]]; then
    echo "    visión: $IMAGE_MIN_TOKENS..$IMAGE_MAX_TOKENS tokens por imagen"
fi
echo "    states: $SLOT_PATH"
if [[ "$NICE" != "0" ]]; then
    echo "    prioridad: nice $NICE"
fi
echo ""

if [[ "$NICE" != "0" ]]; then
    exec nice -n "$NICE" "$LLAMA_BIN" "${ARGS[@]}"
fi
exec "$LLAMA_BIN" "${ARGS[@]}"
