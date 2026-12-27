#!/usr/bin/env bash
# Compila llama.cpp con soporte CUDA en un build AISLADO (build-cuda/) dentro
# del checkout existente, sin tocar el build CPU en build/ y sin `git pull`
# (queda fijo en el commit que ya está clonado). El binario resultante sirve
# para probar el acelerador CUDA en la GTX 1650 (SM75) sin arriesgar el
# build CPU que sirve producción en :8000/:8002.
#
# Requiere que hayan corrido, en este orden:
#   scripts/install-cuda-toolkit.sh   (nvcc en $DAIMON_CUDA_HOME/bin/nvcc)
#   scripts/install-cuda-hostcc.sh    (host compiler + parche de headers)
# install-cuda-hostcc.sh NO se invoca solo: si falta cualquiera de los dos,
# este script aborta y dice cuál correr. Nunca cae en silencio al gcc de
# sistema (15.2, no soportado por nvcc 12.9 — ver install-cuda-hostcc.sh).
#
# CMAKE_BUILD_RPATH / CMAKE_INSTALL_RPATH apuntan a
# $DAIMON_CUDA_HOME/lib64: las libs de CUDA (libcudart, libcublas) no están
# en el loader path del sistema, y así el binario las resuelve solo, sin
# necesitar LD_LIBRARY_PATH en tiempo de ejecución.
#
# TMPDIR se fuerza a un directorio en disco antes de invocar cmake: /tmp acá
# es tmpfs (RAM) y los intermedios de nvcc/gcc para un build de este tamaño
# pueden llenarla (ya se llevó puesta una sesión entera por OOM con la
# extracción del runfile de CUDA — ver install-cuda-toolkit.sh).
#
# Idempotente: cmake -B reconfigura sin recrear el directorio si ya existe;
# el build incremental sólo recompila lo que cambió.
#
# Variables:
#   DAIMON_CUDA_HOME  - toolkit CUDA instalado (default: ~/.local/cuda)
#   DAIMON_LLAMA_SRC  - checkout de llama.cpp (default: ~/.local/src/llama.cpp)
#   DAIMON_CMAKE      - binario de cmake (default: cmake; usado por los tests
#                       para inyectar un spy)
#   CARGO_BUILD_JOBS  - jobs de compilación en paralelo (default: 4)
#
# Uso:
#   bash scripts/build-llama-cuda.sh

set -euo pipefail

DAIMON_CUDA_HOME="${DAIMON_CUDA_HOME:-$HOME/.local/cuda}"
LLAMA_SRC="${DAIMON_LLAMA_SRC:-$HOME/.local/src/llama.cpp}"
CMAKE_BIN="${DAIMON_CMAKE:-cmake}"
BUILD_DIR="build-cuda"

NVCC="$DAIMON_CUDA_HOME/bin/nvcc"
HOST_CXX="$DAIMON_CUDA_HOME/hostcc/bindir/g++"

[[ -x "$NVCC" ]] || {
    echo "ERROR: nvcc no encontrado en $NVCC" >&2
    echo "  Corré: bash scripts/install-cuda-toolkit.sh" >&2
    exit 1
}
[[ -x "$HOST_CXX" ]] || {
    echo "ERROR: host compiler no encontrado en $HOST_CXX" >&2
    echo "  Corré: bash scripts/install-cuda-hostcc.sh" >&2
    exit 1
}
[[ -d "$LLAMA_SRC" ]] || {
    echo "ERROR: no existe el checkout de llama.cpp en $LLAMA_SRC" >&2
    exit 1
}

# /tmp acá es tmpfs (RAM); los intermedios de nvcc/gcc no van ahí.
export TMPDIR="$HOME/.cache/daimon/tmp"
mkdir -p "$TMPDIR"

cd "$LLAMA_SRC"

echo "==> Configurando build CUDA en $LLAMA_SRC/$BUILD_DIR (arch SM75, GTX 1650)"
"$CMAKE_BIN" -B "$BUILD_DIR" \
    -DGGML_CUDA=ON \
    -DCMAKE_CUDA_ARCHITECTURES=75 \
    -DGGML_NATIVE=ON \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_CUDA_COMPILER="$NVCC" \
    -DCMAKE_CUDA_HOST_COMPILER="$HOST_CXX" \
    -DCMAKE_BUILD_RPATH="$DAIMON_CUDA_HOME/lib64" \
    -DCMAKE_INSTALL_RPATH="$DAIMON_CUDA_HOME/lib64" \
    -DLLAMA_CURL=OFF

echo "==> Compilando llama-server y llama-cli (-j ${CARGO_BUILD_JOBS:-4})"
"$CMAKE_BIN" --build "$BUILD_DIR" --config Release \
    -j "${CARGO_BUILD_JOBS:-4}" \
    --target llama-server llama-cli

echo ""
echo "==> Listo: $LLAMA_SRC/$BUILD_DIR/bin/llama-server"
