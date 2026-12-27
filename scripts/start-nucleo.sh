#!/usr/bin/env bash
# El núcleo local de Daimon: los modelos chicos en el PROCESADOR, detrás de un solo llama-server en
# modo enrutador (12/11/2026, docs/guides/vision-chica.md). La placa es de Mellum, que programa.
#
#   daimon-charla Gemma 4 E2B: charla, voz y bots en rioplatense (14,5 tok/s en la i7-10750H;
#                 12 de voseo y 0 de tuteo en 12 preguntas, contra Llama 3.2 3B y SmolLM3).
#   daimon-ocr    GLM-OCR 0,9B: copia el texto de una captura tal cual (errores, código, pantallas).
#   daimon-vista  Qwen3-VL 2B: describe en castellano lo que se ve (fotos sin texto).
#
# Medido en la GTX 1650 + i7-10750H con la máquina tranquila: el texto de una captura en 16–20 s
# (imagen ≤512 tokens) y una descripción en 12–13 s (≤256). La visión va con prioridad baja: sin eso,
# Mellum caía de 26 a 5 tok/s mientras ella leía; la charla va con prioridad normal (la voz no espera).
#
# Variables (o en .daimon-runtime/nucleo.env, o el que diga DAIMON_NUCLEO_CONFIG):
#   DAIMON_NUCLEO_CONFIG    Este archivo de variables (default: .daimon-runtime/nucleo.env)
#   DAIMON_MODEL_DIR        Dónde buscar los pesos: <dir>/nucleo (default: ~/models/daimon)
#   DAIMON_NUCLEO_PORT      Puerto del enrutador (default: 8005)
#   DAIMON_NUCLEO_BIN       llama-server con modo enrutador (--models-preset)
#   DAIMON_NUCLEO_PRESET    Dónde se escribe el archivo de modelos (default: .daimon-runtime/nucleo-models.ini)
#   DAIMON_CHARLA_GGUF                       Gemma 4 E2B
#   DAIMON_OCR_GGUF, DAIMON_OCR_MMPROJ       GLM-OCR y su proyector
#   DAIMON_VISTA_GGUF, DAIMON_VISTA_MMPROJ   Qwen3-VL y su proyector
#   DAIMON_CHARLA_THREADS   hilos de la charla (default: 6)
#   DAIMON_NUCLEO_THREADS   hilos de CADA modelo de visión (default: 3)
#   DAIMON_CHARLA_CTX       ventana de la charla (default: 8192)
#   DAIMON_CHARLA_GPU_LAYERS capas de la charla en la placa (default: 0 = procesador). Con 99 lee ~3× (21/11);
#                            entra al lado de Mellum si él deja 28 capas de expertos en RAM (DAIMON_N_CPU_MOE=28).
#   DAIMON_CHARLA_DEVICE    la placa para la charla (default: CUDA0)
#   DAIMON_OCR_IMAGE_TOKENS   techo de tokens por imagen para leer texto (default: 512)
#   DAIMON_VISTA_IMAGE_TOKENS techo para describir (default: 256)
# Se sirve lo que esté instalado; sin ninguno, no arranca.

set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="${DAIMON_NUCLEO_CONFIG:-$REPO/.daimon-runtime/nucleo.env}"
if [[ -f "$CONFIG" ]]; then
    # El entorno manda sobre el archivo, igual que en `scripts/daimon` (resolve_charla_ctx): si no,
    # el lanzador miraba un puerto y una ventana y el núcleo arrancaba con otros (/optimus, 12/11).
    nombres="$(compgen -e | grep '^DAIMON_' || true)"
    del_entorno=""
    if [[ -n "$nombres" ]]; then
        # shellcheck disable=SC2086 # un nombre por palabra, a propósito
        del_entorno="$(declare -px $nombres)"
    fi
    set -a
    source "$CONFIG"
    set +a
    eval "$del_entorno"
fi

MODEL_DIR="${DAIMON_MODEL_DIR:-$HOME/models/daimon}/nucleo"
PORT="${DAIMON_NUCLEO_PORT:-8005}"
THREADS="${DAIMON_NUCLEO_THREADS:-3}"
CHARLA_THREADS="${DAIMON_CHARLA_THREADS:-6}"
CHARLA_CTX="${DAIMON_CHARLA_CTX:-8192}"
OCR_TOKENS="${DAIMON_OCR_IMAGE_TOKENS:-512}"
VISTA_TOKENS="${DAIMON_VISTA_IMAGE_TOKENS:-256}"
CHARLA_GPU_LAYERS="${DAIMON_CHARLA_GPU_LAYERS:-0}"
CHARLA_DEVICE="${DAIMON_CHARLA_DEVICE:-CUDA0}"
if [[ ! "$CHARLA_GPU_LAYERS" =~ ^[0-9]+$ ]]; then
    echo "ERROR: CHARLA_GPU_LAYERS tiene que ser un entero (0 = procesador), no «${CHARLA_GPU_LAYERS}»."
    exit 1
fi
for name in PORT THREADS CHARLA_THREADS CHARLA_CTX OCR_TOKENS VISTA_TOKENS; do
    value="${!name}"
    if [[ ! "$value" =~ ^[1-9][0-9]*$ ]]; then
        echo "ERROR: ${name} tiene que ser un entero positivo, no «${value}»."
        exit 1
    fi
done

BIN="${DAIMON_NUCLEO_BIN:-}"
if [[ -z "$BIN" ]]; then
    for candidate in \
        "$HOME/.local/src/llama.cpp-mellum/build-cuda/bin/llama-server" \
        "$(command -v llama-server 2>/dev/null || true)" \
        "$HOME/.local/src/llama.cpp/build-cuda/bin/llama-server" \
        "$HOME/.local/src/llama.cpp/build/bin/llama-server"; do
        if [[ -n "$candidate" && -x "$candidate" ]]; then BIN="$candidate"; break; fi
    done
fi
[[ -n "$BIN" && -x "$BIN" ]] || { echo "ERROR: no encontré llama-server (seteá DAIMON_NUCLEO_BIN)."; exit 1; }

# Quien levanta OTRO núcleo al lado (scripts/daimon-o con su carpeta) apunta el suyo a otro lado: con
# uno solo, el segundo pisaba el archivo del primero. El nombre no cambia: por él lo reconoce
# `scripts/daimon` (pattern_of nucleo).
PRESET="${DAIMON_NUCLEO_PRESET:-$REPO/.daimon-runtime/nucleo-models.ini}"
[[ "$(basename "$PRESET")" == "nucleo-models.ini" ]] \
    || { echo "ERROR: DAIMON_NUCLEO_PRESET tiene que llamarse nucleo-models.ini, no «$(basename "$PRESET")»."; exit 1; }
mkdir -p "$(dirname "$PRESET")"
{
    echo "; Escrito por scripts/start-nucleo.sh: no editar a mano (se pisa en cada arranque)."
    echo "version = 1"
    echo
    echo "[*]"
    echo "jinja = true"
    echo "parallel = 1"
    # Todo en el procesador: la placa es de Mellum.
    echo "device = none"
    echo "load-on-startup = true"
    # Hilos que duermen en vez de girar: con Mellum escribiendo al lado, girar es robarle el procesador.
    echo "poll = 0"
} > "$PRESET"

served=()
add_model() {  # alias gguf mmproj(o "") líneas-extra...
    local alias="$1" gguf="$2" mmproj="$3"
    shift 3
    if [[ ! -f "$gguf" || ( -n "$mmproj" && ! -f "$mmproj" ) ]]; then
        echo "AVISO: $alias no está instalado ($gguf${mmproj:+ / $mmproj}): se sirve sin él."
        return
    fi
    {
        echo
        echo "[$alias]"
        echo "model = $gguf"
        [[ -n "$mmproj" ]] && echo "mmproj = $mmproj"
        printf '%s\n' "$@"
    } >> "$PRESET"
    served+=("$alias")
}
# Un papel apagado a mano en el traje (`DAIMON_*_APAGADO=1`): no se sirve, ni siquiera el GGUF por
# defecto, que puede estar en disco.
apagado() { [[ "${!1:-0}" == "1" ]]; }
# La charla: prioridad normal, sin pensamiento en voz alta (Gemma lo escribe en la respuesta). Con
# DAIMON_CHARLA_GPU_LAYERS va a la placa: lee ~3× (21/11: 3 turnos en frío 70–91 s → 11 s).
charla=("c = $CHARLA_CTX" "threads = $CHARLA_THREADS" "reasoning-budget = 0" 'chat-template-kwargs = {"enable_thinking":false}')
if (( CHARLA_GPU_LAYERS > 0 )); then
    charla+=("device = $CHARLA_DEVICE" "n-gpu-layers = $CHARLA_GPU_LAYERS" "flash-attn = on")
fi
if apagado DAIMON_CHARLA_APAGADO; then
    echo "AVISO: la charla está apagada por el traje (DAIMON_CHARLA_APAGADO=1): no se sirve."
else
    add_model daimon-charla "${DAIMON_CHARLA_GGUF:-$MODEL_DIR/gemma-4-E2B_q4_0-it.gguf}" "" "${charla[@]}"
fi
# La visión: prioridad baja. Medido el 12/11: sin esto Mellum cae de 26 a 5 tok/s mientras la visión
# lee una captura; con prio -1 sigue en ~20 y la visión tarda 51 s (OCR) y 37 s (vista) a la vez que él.
# Repartir núcleos fijos (--cpu-mask) rindió igual para Mellum y peor para la visión.
if apagado DAIMON_OCR_APAGADO; then
    echo "AVISO: la lectura de capturas está apagada por el traje (DAIMON_OCR_APAGADO=1): no se sirve."
else
    add_model daimon-ocr "${DAIMON_OCR_GGUF:-$MODEL_DIR/GLM-OCR-Q8_0.gguf}" \
        "${DAIMON_OCR_MMPROJ:-$MODEL_DIR/mmproj-GLM-OCR-Q8_0.gguf}" \
        "c = 4096" "threads = $THREADS" "prio = -1" "no-mmproj-offload = true" \
        "image-min-tokens = 64" "image-max-tokens = $OCR_TOKENS"
fi
if apagado DAIMON_VISTA_APAGADO; then
    echo "AVISO: la descripción de imágenes está apagada por el traje (DAIMON_VISTA_APAGADO=1): no se sirve."
else
    add_model daimon-vista "${DAIMON_VISTA_GGUF:-$MODEL_DIR/Qwen3VL-2B-Instruct-Q4_K_M.gguf}" \
        "${DAIMON_VISTA_MMPROJ:-$MODEL_DIR/mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf}" \
        "c = 4096" "threads = $THREADS" "prio = -1" "no-mmproj-offload = true" \
        "image-min-tokens = 64" "image-max-tokens = $VISTA_TOKENS"
fi

if (( ${#served[@]} == 0 )); then
    echo "ERROR: el núcleo local no está instalado (faltan Gemma E2B, GLM-OCR y Qwen3-VL en $MODEL_DIR)."
    exit 1
fi

echo "==> núcleo local en 127.0.0.1:${PORT} ($( (( CHARLA_GPU_LAYERS > 0 )) && echo "charla en $CHARLA_DEVICE, visión en el procesador" || echo procesador))"
echo "    modelos: ${served[*]}"
echo "    presets: $PRESET"
# `--host` primero A PROPÓSITO: el patrón del servicio `llm` es «llama-server --model», y un
# `llama-server --models-preset` lo cumpliría: `daimon down llm` mataría también el núcleo.
exec "$BIN" --host 127.0.0.1 --port "$PORT" --models-preset "$PRESET" --models-max 3
