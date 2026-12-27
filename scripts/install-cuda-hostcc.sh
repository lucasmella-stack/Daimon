#!/usr/bin/env bash
# Instala, bajo $DAIMON_CUDA_HOME/hostcc, un host compiler (gcc-12/g++-12)
# compatible con nvcc de CUDA 12.9, y parchea el header de CUDA que choca con
# el glibc de esta maquina. Sin sudo: los paquetes .deb se bajan con
# `apt-get download` (no requiere root, solo lee el indice de apt que ya
# tiene el sistema) y se extraen con `dpkg -x` a un prefijo propio, sin
# instalar nada a nivel sistema.
#
# Por que hace falta (visto corriendo esto de verdad en esta maquina):
# - El gcc de sistema es 15.2.0 y nvcc de CUDA 12.9 no soporta host compilers
#   mas nuevos que gcc 14 (aborta con "unsupported GNU version!"). Este
#   script trae gcc-12/g++-12 aparte, sin tocar el gcc de sistema.
# - Incluso con gcc-12, el glibc de esta maquina (2.43) declara las
#   extensiones GNU rsqrt/rsqrtf/sinpi/sinpif/cospi/cospif como `noexcept`
#   en bits/mathcalls.h, mientras que crt/math_functions.h de CUDA 12.9 las
#   declara sin exception-spec -> "exception specification is incompatible".
#   Esto rompe la compilacion de *cualquier* .cu, con cualquier host
#   compiler, mientras no se agregue `noexcept` a esas 6 firmas. Este script
#   lo hace de forma idempotente (detecta si ya esta parcheado, y si el
#   header no coincide ni con la forma original ni con la parcheada, aborta
#   en vez de tocarlo a ciegas — puede ser una version de CUDA distinta).
#
# Requiere que scripts/install-cuda-toolkit.sh ya haya corrido (necesita el
# header real bajo $DAIMON_CUDA_HOME).
#
# Variables:
#   DAIMON_CUDA_HOME - toolkit ya instalado (default: ~/.local/cuda)
#
# Para compilar/linkear un .cu con este host compiler:
#   nvcc -ccbin "$DAIMON_CUDA_HOME/hostcc/bindir" ...
# Para CMake (Task 2, build de llama.cpp con soporte CUDA):
#   -DCMAKE_CUDA_HOST_COMPILER="$DAIMON_CUDA_HOME/hostcc/bindir/g++"
#
# Uso:
#   bash scripts/install-cuda-hostcc.sh

set -euo pipefail

DAIMON_CUDA_HOME="${DAIMON_CUDA_HOME:-$HOME/.local/cuda}"
HOSTCC_DIR="$DAIMON_CUDA_HOME/hostcc"
HOSTCC_BINDIR="$HOSTCC_DIR/bindir"
HOSTCC_PKGS=(gcc-12 cpp-12 libgcc-12-dev g++-12 libstdc++-12-dev libc6-dev binutils)
MATH_HEADER="$DAIMON_CUDA_HOME/targets/x86_64-linux/include/crt/math_functions.h"

hostcc_ready() {
    [[ -x "$HOSTCC_BINDIR/gcc" ]] || return 1
    "$HOSTCC_BINDIR/gcc" --version 2>/dev/null | head -1 | grep -q ' 12\.'
}

install_hostcc() {
    if hostcc_ready; then
        echo "==> Host compiler (gcc-12) ya presente en $HOSTCC_BINDIR"
        return 0
    fi

    command -v apt-get >/dev/null 2>&1 || {
        echo "ERROR: apt-get no esta disponible; no puedo bajar gcc-12 sin root." >&2
        exit 1
    }
    command -v dpkg >/dev/null 2>&1 || {
        echo "ERROR: dpkg no esta disponible; no puedo extraer los .deb de gcc-12." >&2
        exit 1
    }

    local dl_dir="$HOSTCC_DIR/.debs"
    mkdir -p "$dl_dir" "$HOSTCC_DIR"
    echo "==> Descargando host compiler (${HOSTCC_PKGS[*]}) via 'apt-get download' (sin instalar, sin root)…"
    ( cd "$dl_dir" && apt-get download "${HOSTCC_PKGS[@]}" )

    shopt -s nullglob
    local debs=("$dl_dir"/*.deb)
    shopt -u nullglob
    [[ ${#debs[@]} -gt 0 ]] || { echo "ERROR: 'apt-get download' no bajó ningún .deb" >&2; exit 1; }

    echo "==> Versiones .deb resueltas por 'apt-get download' (auditable: qué gcc-12 exacto quedó instalado):"
    local deb version
    for deb in "${debs[@]}"; do
        # dpkg-deb puede fallar si el .deb no es un archivo Debian real (p.ej. en
        # los tests, que espían apt-get con archivos vacíos): no abortar la
        # instalación por esto, sólo dejar constancia de que no se pudo leer.
        version="$(dpkg-deb -f "$deb" Version 2>/dev/null || echo "desconocida")"
        echo "    $(basename "$deb"): $version"
    done

    echo "==> Extrayendo ${#debs[@]} paquetes a $HOSTCC_DIR ('dpkg -x', sin instalar en el sistema)…"
    for deb in "${debs[@]}"; do
        dpkg -x "$deb" "$HOSTCC_DIR"
    done

    mkdir -p "$HOSTCC_BINDIR"
    ln -sf "$HOSTCC_DIR/usr/bin/gcc-12" "$HOSTCC_BINDIR/gcc"
    ln -sf "$HOSTCC_DIR/usr/bin/g++-12" "$HOSTCC_BINDIR/g++"

    hostcc_ready || { echo "ERROR: gcc-12 no quedó operativo en $HOSTCC_BINDIR tras la extracción" >&2; exit 1; }
}

# Seis firmas de CUDA que necesitan `noexcept` para no chocar con las
# declaraciones de glibc >= 2.39 en bits/mathcalls.h. Formato "nombre:tipo".
MATH_FUNCS=(rsqrt:double rsqrtf:float sinpi:double sinpif:float cospi:double cospif:float)

patch_math_header() {
    local header="$MATH_HEADER"
    [[ -f "$header" ]] || {
        echo "ERROR: no existe $header — ¿corriste scripts/install-cuda-toolkit.sh primero?" >&2
        exit 1
    }

    local already=0 unexpected=0
    local entry name type orig_re patched_re

    for entry in "${MATH_FUNCS[@]}"; do
        name="${entry%%:*}"; type="${entry##*:}"
        patched_re="^extern __DEVICE_FUNCTIONS_DECL__ __device_builtin__ ${type}[[:space:]]+${name}\(${type} x\) noexcept;\$"
        orig_re="^extern __DEVICE_FUNCTIONS_DECL__ __device_builtin__ ${type}[[:space:]]+${name}\(${type} x\);\$"
        if grep -Eq "$patched_re" "$header"; then
            already=$((already + 1))
        elif ! grep -Eq "$orig_re" "$header"; then
            unexpected=$((unexpected + 1))
            echo "ERROR: no encontré la declaración esperada (original ni parcheada) de ${name}(${type}) en $header" >&2
        fi
    done

    if [[ "$unexpected" -gt 0 ]]; then
        echo "ERROR: $header no coincide con el patrón esperado (¿cambió la versión de CUDA?); me niego a parchear a ciegas." >&2
        exit 1
    fi

    if [[ "$already" -eq "${#MATH_FUNCS[@]}" ]]; then
        echo "==> $header ya parcheado (noexcept en rsqrt/rsqrtf/sinpi/sinpif/cospi/cospif)."
        return 0
    fi

    echo "==> Parcheando $header: glibc declara rsqrt/rsqrtf/sinpi/sinpif/cospi/cospif con noexcept, CUDA 12.9 no — agregando noexcept a las firmas que falten…"
    local line_no
    for entry in "${MATH_FUNCS[@]}"; do
        name="${entry%%:*}"; type="${entry##*:}"
        orig_re="^extern __DEVICE_FUNCTIONS_DECL__ __device_builtin__ ${type}[[:space:]]+${name}\(${type} x\);\$"
        line_no="$(grep -nE "$orig_re" "$header" | head -1 | cut -d: -f1)"
        [[ -n "$line_no" ]] || continue  # ya estaba parcheada
        sed -i "${line_no}s/;\$/ noexcept;/" "$header"
    done

    already=0
    for entry in "${MATH_FUNCS[@]}"; do
        name="${entry%%:*}"; type="${entry##*:}"
        patched_re="^extern __DEVICE_FUNCTIONS_DECL__ __device_builtin__ ${type}[[:space:]]+${name}\(${type} x\) noexcept;\$"
        grep -Eq "$patched_re" "$header" && already=$((already + 1))
    done
    [[ "$already" -eq "${#MATH_FUNCS[@]}" ]] || { echo "ERROR: el parche no quedó aplicado en las ${#MATH_FUNCS[@]} firmas de $header" >&2; exit 1; }
    echo "    OK: ${already} firmas parcheadas (rsqrt, rsqrtf, sinpi, sinpif, cospi, cospif)"
}

install_hostcc
patch_math_header

echo ""
echo "==> Host compiler listo:"
"$HOSTCC_BINDIR/gcc" --version | head -1
echo ""
echo "    Para nvcc:  -ccbin $HOSTCC_BINDIR"
echo "    Para CMake: -DCMAKE_CUDA_HOST_COMPILER=$HOSTCC_BINDIR/g++"
