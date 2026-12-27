#!/usr/bin/env bash
# Instala el RAG ligero de Daimon (issue #170) en un solo paso.
#
# Baja el build CPU de llama.cpp b11669 (los builds viejos fallan con "unknown
# model architecture: 'gemma-embedding2'") y los dos GGUFs de embeddinggemma-2.
# Es idempotente: lo que ya está no se vuelve a bajar; un binario que no llega a
# b11669 NO cuenta como instalado y se reinstala.
#
# Uso:
#   bash scripts/setup-rag-lite.sh
#
# Variables de entorno (todas con default):
#   DAIMON_EMBED_LLAMA_DIR    Dónde vive el binario (default: ~/.local/lib/daimon-embed-llama)
#   DAIMON_EMBED_LLAMA_SERVER Binario exacto (default: <LLAMA_DIR>/llama-b11669/llama-server)
#   DAIMON_EMBED_MODEL_DIR    Dónde viven los GGUFs (default: ~/models/daimon/embeddinggemma-2)
#   DAIMON_EMBED_MIN_BUILD    Build mínimo de llama.cpp (default: 11669)

set -euo pipefail

LLAMA_DIR="${DAIMON_EMBED_LLAMA_DIR:-$HOME/.local/lib/daimon-embed-llama}"
LLAMA_BIN="${DAIMON_EMBED_LLAMA_SERVER:-$LLAMA_DIR/llama-b11669/llama-server}"
MODEL_DIR="${DAIMON_EMBED_MODEL_DIR:-$HOME/models/daimon/embeddinggemma-2}"
BUILD_MIN="${DAIMON_EMBED_MIN_BUILD:-11669}"
RELEASE="b${BUILD_MIN}"
TARBALL="llama-b${BUILD_MIN}-bin-ubuntu-x64.tar.gz"
HF_BASE="https://huggingface.co/ggml-org/embeddinggemma-2-GGUF/resolve/main"
GGUFS=(embeddinggemma-2-Q8_0.gguf mmproj-embeddinggemma-2-Q8_0.gguf)

# `llama-server --version` imprime "version: 0.7.0-dev (build 11669, commit ...)"
# en los builds actuales y "version: 11669 (hash)" en los viejos. El número de
# build tiene que ser >= BUILD_MIN: por debajo, llama.cpp no conoce la arquitectura.
build_num() {
    local salida
    salida="$("$1" --version 2>&1 || true)"
    printf '%s\n' "$salida" | sed -nE 's/.*\(build ([0-9]+).*/\1/p; t; s/.*version: *([0-9]+) .*/\1/p' | head -n1
}

bin_ok() {
    local instalado
    instalado="$(build_num "$LLAMA_BIN" || true)"
    [[ -n "$instalado" && "$instalado" -ge "$BUILD_MIN" ]]
}

if bin_ok; then
    echo "[OK]   llama.cpp $(build_num "$LLAMA_BIN") ya está en $LLAMA_BIN"
else
    command -v gh >/dev/null 2>&1 || {
        echo "ERROR: falta 'gh' (GitHub CLI) para bajar llama.cpp $RELEASE."
        echo "  Instalá gh o bajá el tarball a mano desde"
        echo "  https://github.com/ggml-org/llama.cpp/releases/tag/$RELEASE"
        exit 1
    }
    mkdir -p "$LLAMA_DIR"
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    echo "[..]   bajando llama.cpp $RELEASE (build CPU)..."
    gh release download "$RELEASE" -R ggml-org/llama.cpp -p "$TARBALL" -D "$tmp"
    tar -xzf "$tmp/$TARBALL" -C "$LLAMA_DIR"
    if ! bin_ok; then
        echo "ERROR: el binario bajado no corre como llama-server >= $BUILD_MIN."
        echo "  Probá a mano: $LLAMA_BIN --version"
        exit 1
    fi
    echo "[OK]   llama.cpp $(build_num "$LLAMA_BIN") en $LLAMA_BIN"
fi

mkdir -p "$MODEL_DIR"
command -v curl >/dev/null 2>&1 || {
    echo "ERROR: falta 'curl' para bajar los GGUFs de embeddinggemma-2."
    exit 1
}
for gguf in "${GGUFS[@]}"; do
    destino="$MODEL_DIR/$gguf"
    if [[ -s "$destino" ]]; then
        echo "[OK]   $gguf ya está en $MODEL_DIR"
        continue
    fi
    echo "[..]   bajando $gguf..."
    curl -fL --retry 3 -o "$destino" "$HF_BASE/$gguf"
    echo "[OK]   $gguf en $MODEL_DIR"
done

for gguf in "${GGUFS[@]}"; do
    [[ -s "$MODEL_DIR/$gguf" ]] || {
        echo "ERROR: falta $MODEL_DIR/$gguf"
        exit 1
    }
done

cat <<EOF

Listo. Agregá esto a services/host/.env (o exportalo antes de 'daimon up'):

  DAIMON_RAG_PROFILE=lite
  DAIMON_EMBED_PORT=8091
  DAIMON_EMBED_LLAMA_SERVER=$LLAMA_BIN
  DAIMON_EMBED_MODEL_DIR=$MODEL_DIR

Después levantá el stack con 'scripts/daimon up': el servicio 'embed' arranca
antes que 'rag'. Para volver al RAG completo, poné DAIMON_RAG_PROFILE=standard.
EOF
