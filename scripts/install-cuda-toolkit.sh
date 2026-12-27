#!/usr/bin/env bash
# Instala el CUDA Toolkit (solo toolkit: sin driver, sin samples) bajo $HOME,
# sin sudo. No toca el driver del sistema (ya instalado, 595.84) ni compila
# nada en ~/.local/src/llama.cpp.
#
# Descarga el runfile oficial de NVIDIA a ~/.cache/daimon/, verifica su
# integridad (MD5 + SHA-256) y lo instala con:
#   bash <runfile> --silent --toolkit --toolkitpath="$DAIMON_CUDA_HOME" \
#        --no-man-page --tmpdir="$HOME/.cache/daimon/tmp" --nox11
#
# El interprete es "bash", no "sh": el runfile es un script Makeself y en
# esta maquina /bin/sh -> dash no lo soporta (con dash intenta abrir una GUI
# via xterm y falla con "exec: -title: not found"). --nox11 es obligatorio
# por el mismo motivo con bash: sin tty y con $DISPLAY seteado (sesion de
# escritorio), el wrapper intenta relanzarse en un xterm; como no hay ningun
# xterm/rxvt/etc instalado, $XTERM queda vacio y el "exec $XTERM -title ..."
# termina siendo "exec -title ...", que bash interpreta como flags de exec y
# aborta ("exec: -t: opcion no valida"). --nox11 salta esa rama entera.
# --tmpdir en disco es obligatorio: /tmp aca es tmpfs (RAM) y el runfile se
# autoextrae a ~9.8 GB; sin esto la extraccion se llevo puesta la sesion
# entera por OOM la primera vez que se corrio.
#
# NVIDIA publica el MD5 de este runfile (no publica SHA-256) en:
#   https://developer.download.nvidia.com/compute/cuda/12.9.2/docs/sidebar/md5sum.txt
# El script verifica ESE MD5 publicado. Ademas fija un SHA-256, calculado por
# nosotros sobre el archivo ya verificado contra ese MD5 (no inventado), como
# segunda verificacion de integridad. Las dos deben coincidir; si cualquiera
# de las dos falla, aborta con mensaje claro y borra el archivo corrupto. No
# hay ninguna variable de entorno para saltear o debilitar esta verificacion.
#
# Idempotente: si "$DAIMON_CUDA_HOME/bin/nvcc" ya existe y reporta la version
# esperada, no descarga nada.
#
# Para poder compilar/linkear .cu con este toolkit en una maquina con un gcc
# de sistema demasiado nuevo (nvcc de CUDA 12.9 no soporta gcc > 14) o un
# glibc que choca con crt/math_functions.h, corre tambien
# scripts/install-cuda-hostcc.sh (host compiler + parche de headers).
#
# Variables:
#   DAIMON_CUDA_HOME    - destino del toolkit (default: ~/.local/cuda)
#   DAIMON_CUDA_RUNFILE - ruta a un runfile local; si se setea, salta la
#                         descarga (util para tests, o para reusar un archivo
#                         ya bajado)
#
# Uso:
#   bash scripts/install-cuda-toolkit.sh

set -euo pipefail

CUDA_VERSION="12.9.2"
CUDA_EXPECTED_MAJOR_MINOR="12.9"
RUNFILE_NAME="cuda_${CUDA_VERSION}_575.57.08_linux.run"
RUNFILE_URL="https://developer.download.nvidia.com/compute/cuda/${CUDA_VERSION}/local_installers/${RUNFILE_NAME}"
# MD5 publicado por NVIDIA (ver URL en el comentario de arriba).
RUNFILE_MD5="9b91ed7b1fb15f2ba42b94135dbc95b8"
# SHA-256 calculado por nosotros sobre el archivo ya verificado por el MD5 de
# arriba (NVIDIA no publica SHA-256 para este runfile).
RUNFILE_SHA256="8639beb33a5ef63d8747e33ba1537aee934c947e9cd33bb7466ad466b127e9f4"

DAIMON_CUDA_HOME="${DAIMON_CUDA_HOME:-$HOME/.local/cuda}"
CACHE_DIR="$HOME/.cache/daimon"
DAIMON_CUDA_TMPDIR="$CACHE_DIR/tmp"

nvcc_reports_expected_version() {
    local nvcc_bin="$1"
    [[ -x "$nvcc_bin" ]] || return 1
    "$nvcc_bin" --version 2>/dev/null | grep -q "release ${CUDA_EXPECTED_MAJOR_MINOR}"
}

if nvcc_reports_expected_version "${DAIMON_CUDA_HOME}/bin/nvcc"; then
    echo "==> CUDA Toolkit ${CUDA_EXPECTED_MAJOR_MINOR} ya presente en ${DAIMON_CUDA_HOME} (nvcc OK). Nada que hacer."
    exit 0
fi

command -v curl >/dev/null 2>&1 || {
    echo "ERROR: curl no esta instalado; hace falta para descargar el runfile de CUDA." >&2
    exit 1
}

mkdir -p "$CACHE_DIR"

if [[ -n "${DAIMON_CUDA_RUNFILE:-}" ]]; then
    RUNFILE_PATH="$DAIMON_CUDA_RUNFILE"
    echo "==> Usando runfile local: $RUNFILE_PATH"
else
    RUNFILE_PATH="${CACHE_DIR}/${RUNFILE_NAME}"
    if [[ -f "$RUNFILE_PATH" ]]; then
        echo "==> Runfile ya en cache: $RUNFILE_PATH"
    else
        echo "==> Descargando CUDA Toolkit ${CUDA_VERSION} (~5.5 GB) a ${RUNFILE_PATH}"
        curl -sSfL -o "${RUNFILE_PATH}.part" "$RUNFILE_URL"
        mv "${RUNFILE_PATH}.part" "$RUNFILE_PATH"
    fi
fi

[[ -f "$RUNFILE_PATH" ]] || { echo "ERROR: runfile no encontrado: $RUNFILE_PATH" >&2; exit 1; }

echo "==> Verificando integridad (MD5 + SHA-256)…"
ACTUAL_MD5="$(md5sum "$RUNFILE_PATH" | awk '{print $1}')"
if [[ "$ACTUAL_MD5" != "$RUNFILE_MD5" ]]; then
    echo "ERROR: MD5 no coincide para $RUNFILE_PATH" >&2
    echo "       esperado (publicado por NVIDIA): $RUNFILE_MD5" >&2
    echo "       obtenido:                        $ACTUAL_MD5" >&2
    rm -f "$RUNFILE_PATH"
    exit 1
fi
echo "    MD5 OK (coincide con el publicado por NVIDIA)"

ACTUAL_SHA256="$(sha256sum "$RUNFILE_PATH" | awk '{print $1}')"
if [[ "$ACTUAL_SHA256" != "$RUNFILE_SHA256" ]]; then
    echo "ERROR: SHA-256 no coincide para $RUNFILE_PATH" >&2
    echo "       esperado: $RUNFILE_SHA256" >&2
    echo "       obtenido: $ACTUAL_SHA256" >&2
    rm -f "$RUNFILE_PATH"
    exit 1
fi
echo "    SHA-256 OK"

mkdir -p "$DAIMON_CUDA_HOME" "$DAIMON_CUDA_TMPDIR"
echo "==> Instalando toolkit en ${DAIMON_CUDA_HOME} (sin driver, sin samples)…"
echo "    tmpdir de extraccion: ${DAIMON_CUDA_TMPDIR} (en disco, no /tmp)"
bash "$RUNFILE_PATH" --silent --toolkit --toolkitpath="$DAIMON_CUDA_HOME" \
    --no-man-page --tmpdir="$DAIMON_CUDA_TMPDIR" --nox11

if ! nvcc_reports_expected_version "${DAIMON_CUDA_HOME}/bin/nvcc"; then
    echo "ERROR: instalacion terminada pero nvcc no reporta la version esperada (${CUDA_EXPECTED_MAJOR_MINOR})" >&2
    exit 1
fi

echo ""
echo "==> Instalado:"
"${DAIMON_CUDA_HOME}/bin/nvcc" --version
echo ""
echo "    CUDAToolkit_ROOT=${DAIMON_CUDA_HOME}"
