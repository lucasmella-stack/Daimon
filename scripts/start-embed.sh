#!/usr/bin/env bash
# Embedder del RAG ligero (issue #170): embeddinggemma-2 servido por llama.cpp
# en CPU (0 VRAM). El headless de MonkeyGrab lo consume como API de embeddings
# externa vía MONKEYGRAB_EMBEDDER_URL.
#
# Por qué CPU: en una GPU de 4-6 GB no hay lugar para el generador Y el embedder
# a la vez. Medido en una RTX 4060: con -ngl 0 el embedder no toca VRAM y
# responde en ~17 ms por consulta de texto; pasarlo a GPU no compensa y le roba
# memoria al modelo que sí importa (el de chat).
#
# Prerequisitos (los instala scripts/setup-rag-lite.sh):
#   llama.cpp >= b11669 — builds viejos fallan con
#     "unknown model architecture: 'gemma-embedding2'"
#   embeddinggemma-2-Q8_0.gguf + mmproj-embeddinggemma-2-Q8_0.gguf
#
# Variables de entorno:
#   DAIMON_EMBED_PORT          Puerto (default: 8091)
#   DAIMON_EMBED_LLAMA_SERVER  Binario (default: ~/.local/lib/daimon-embed-llama/llama-b11669/llama-server)
#   DAIMON_EMBED_MODEL_DIR     Directorio de los GGUFs (default: ~/models/daimon/embeddinggemma-2)

set -euo pipefail

PORT="${DAIMON_EMBED_PORT:-8091}"
LLAMA_BIN="${DAIMON_EMBED_LLAMA_SERVER:-$HOME/.local/lib/daimon-embed-llama/llama-b11669/llama-server}"
MODEL_DIR="${DAIMON_EMBED_MODEL_DIR:-$HOME/models/daimon/embeddinggemma-2}"
GGUF="$MODEL_DIR/embeddinggemma-2-Q8_0.gguf"
MMPROJ="$MODEL_DIR/mmproj-embeddinggemma-2-Q8_0.gguf"

# Falla fuerte y en castellano: si esto no está, el RAG arranca y las consultas
# mueren una por una con un error de conexión poco claro. Mejor no arrancar.
if [[ ! -x "$LLAMA_BIN" ]]; then
    echo "ERROR: no encontré el binario de llama.cpp: $LLAMA_BIN"
    echo "  Instalá el RAG ligero con: bash scripts/setup-rag-lite.sh"
    exit 1
fi
if [[ ! -f "$GGUF" || ! -f "$MMPROJ" ]]; then
    echo "ERROR: faltan los GGUFs de embeddinggemma-2 en $MODEL_DIR"
    echo "  Esperados: $(basename "$MMPROJ") y $(basename "$GGUF")"
    echo "  Instalá el RAG ligero con: bash scripts/setup-rag-lite.sh"
    exit 1
fi

# Las libs del build (libllama.so, libggml*.so) viven junto al binario, no en el
# linker del sistema. LD_LIBRARY_PATH sólo para ESTE proceso (el lanzador corre
# con un entorno limpio, así que no se filtra al resto del stack).
export LD_LIBRARY_PATH="$(dirname "$LLAMA_BIN")${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"

echo "==> embeddings (embeddinggemma-2) en 127.0.0.1:${PORT} (CPU, 0 VRAM)"
echo "    binario: $LLAMA_BIN"
echo "    modelo:  $GGUF"
echo ""

exec "$LLAMA_BIN" \
    -m "$GGUF" \
    --mmproj "$MMPROJ" \
    --embedding \
    -ngl 0 \
    --no-mmproj-offload \
    --host 127.0.0.1 \
    --port "$PORT" \
    -c 8192 -ub 8192 -b 8192 \
    --alias daimon-embed
