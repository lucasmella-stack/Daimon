#!/usr/bin/env bash
# Descarga e instala llama-server desde los releases oficiales de llama.cpp.
#
# Soporta los assets actuales (.tar.gz) y elige variante segun entorno:
#   DAIMON_LLAMA_VARIANT = cpu | vulkan | rocm | sycl | openvino | cuda
# Si no se setea, autodetecta (vulkan > cpu); el de CUDA se pide a mano.
# CUDA para Linux sólo existe en algunos tags; si no está, se cae a CPU (y se avisa).
#
# Target por defecto: ~/.local/lib/llama (binario + libs) + wrapper en ~/.local/bin/llama-server.
# Override:
#   INSTALL_BIN_DIR (default ~/.local/bin)
#   INSTALL_LIB_DIR (default ~/.local/lib/llama)
#
# Huellas (opcionales): con DAIMON_LLAMA_SHA256 y DAIMON_CUDART_SHA256 el paquete bajado se compara
# con su sha256 y, si no coincide, no se instala nada. Sin ellas se confía en https de GitHub.
#
# Uso:
#   bash scripts/install-llama.sh                  # latest, autodetect
#   bash scripts/install-llama.sh b9245            # tag especifico
#   DAIMON_LLAMA_VARIANT=vulkan bash scripts/install-llama.sh

set -euo pipefail

BUILD="${1:-latest}"
INSTALL_BIN_DIR="${INSTALL_BIN_DIR:-$HOME/.local/bin}"
INSTALL_LIB_DIR="${INSTALL_LIB_DIR:-$HOME/.local/lib/llama}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

REPO="ggml-org/llama.cpp"
BASE_API="https://api.github.com/repos/${REPO}"

resolve_tag() {
    if [[ "$BUILD" == "latest" ]]; then
        # /latest can name a source-only release (v0.4.0 has no Linux assets).
        curl -sSfL "${BASE_API}/releases?per_page=20" \
            | python3 -c 'import sys,json
releases=json.load(sys.stdin)
for release in releases:
    if not release.get("draft") and any("bin-ubuntu-x64" in a["name"] for a in release.get("assets", [])):
        print(release["tag_name"])
        break
else:
    sys.exit("No release with Linux x64 binaries found; pass an explicit tag")'
    else
        echo "$BUILD"
    fi
}

autodetect_variant() {
    # Vulkan funciona en cualquier GPU (NVIDIA/AMD/Intel) sin depender del controlador de CUDA.
    # El motor de CUDA para Ubuntu existe en los releases de 2026 pero se pide a mano
    # (DAIMON_LLAMA_VARIANT=cuda): exige un controlador de NVIDIA reciente.
    if command -v vulkaninfo >/dev/null 2>&1 && vulkaninfo --summary 2>/dev/null | grep -qi 'physical device'; then
        echo "vulkan"
        return
    fi
    if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L 2>/dev/null | grep -qi gpu; then
        echo "vulkan"
        return
    fi
    echo "cpu"
}

variant_assets() {
    local v="$1" tag="$2"
    case "$v" in
        cpu)
            printf '%s\n' \
                "llama-${tag}-bin-ubuntu-x64.tar.gz" \
                "llama-${tag}-bin-ubuntu-x64.zip"
            ;;
        vulkan)
            printf '%s\n' \
                "llama-${tag}-bin-ubuntu-vulkan-x64.tar.gz" \
                "llama-${tag}-bin-ubuntu-vulkan-x64.zip"
            ;;
        rocm)    printf '%s\n' "llama-${tag}-bin-ubuntu-rocm-x64.tar.gz" ;;
        sycl)    printf '%s\n' "llama-${tag}-bin-ubuntu-sycl-x64.tar.gz" ;;
        openvino) printf '%s\n' "llama-${tag}-bin-ubuntu-openvino-x64.tar.gz" ;;
        cuda)
            # Desde 2026 los releases traen CUDA para Ubuntu otra vez, con las bibliotecas de
            # CUDA en un paquete aparte (`cudart-…`, ver install_cuda_runtime).
            printf '%s\n' \
                "llama-${tag}-bin-ubuntu-cuda-12.8-x64.tar.gz" \
                "llama-${tag}-bin-ubuntu-x64-cuda.zip" \
                "llama-${tag}-bin-linux-x64-cuda-cu12.6.3.zip" \
                "llama-${tag}-bin-linux-x64-cuda-cu12.2.0.zip"
            ;;
        *) echo "ERROR: variante desconocida '$v'" >&2; return 1 ;;
    esac
}

extract_asset() {
    local file="$1" dest="$2"
    mkdir -p "$dest"
    case "$file" in
        *.tar.gz|*.tgz) tar -xzf "$file" -C "$dest" ;;
        *.zip)          unzip -q "$file" -d "$dest" ;;
        *) echo "ERROR: formato desconocido $file" >&2; return 1 ;;
    esac
}

download_variant() {
    local variant="$1" tag="$2"
    local base="https://github.com/${REPO}/releases/download/${tag}"
    local ok=""
    while IFS= read -r asset; do
        local url="${base}/${asset}"
        echo "==> probando ${asset}" >&2
        if curl -sSfL -o "${TMP_DIR}/llama-bin" "$url" 2>/dev/null; then
            local target="${TMP_DIR}/${asset}"
            mv "${TMP_DIR}/llama-bin" "$target"
            # Una huella que no coincide corta acá: probar el asset siguiente la saltearía.
            verify_sha256 "$target" "${DAIMON_LLAMA_SHA256:-}" || { touch "${TMP_DIR}/huella-mala"; return 1; }
            extract_asset "$target" "${TMP_DIR}/extracted"
            ok="$asset"
            break
        fi
        echo "    no disponible" >&2
    done < <(variant_assets "$variant" "$tag")
    [[ -n "$ok" ]] || return 1
    echo "$ok"
}

# Compara un paquete bajado con la huella que se esperaba; sin huella, no hace nada.
verify_sha256() {
    local file="$1" expected="$2" got
    [[ -n "$expected" ]] || return 0
    got="$(sha256sum "$file" | cut -d' ' -f1)"
    if [[ "$got" != "$expected" ]]; then
        echo "ERROR: $(basename "$file") no coincide con su huella (esperada ${expected:0:12}…, bajada ${got:0:12}…): no se instala." >&2
        return 1
    fi
}

# Las bibliotecas de CUDA que el binario necesita (libcudart, libcublas) vienen en un paquete aparte
# del mismo release. Se bajan siempre: las del sistema pueden ser de otra versión menor de CUDA 12
# y el binario, compilado contra la 12.8, no cargaría. Van a TMP_DIR y se instalan con el resto, así
# una descarga cortada no deja un motor a medias.
fetch_cuda_runtime() {
    local tag="$1"
    local asset="cudart-llama-${tag}-bin-ubuntu-cuda-12.8-x64.tar.gz"
    echo "==> Bajando las bibliotecas de CUDA (${asset}, ~600 MB)…"
    curl -sSfL -o "${TMP_DIR}/${asset}" "https://github.com/${REPO}/releases/download/${tag}/${asset}" \
        || { echo "ERROR: no se pudo bajar ${asset}"; return 1; }
    verify_sha256 "${TMP_DIR}/${asset}" "${DAIMON_CUDART_SHA256:-}"
    mkdir -p "${TMP_DIR}/cudart"
    tar -xzf "${TMP_DIR}/${asset}" -C "${TMP_DIR}/cudart"
}

echo "==> Resolviendo tag…"
TAG="$(resolve_tag)"
echo "    tag: $TAG"

VARIANT="${DAIMON_LLAMA_VARIANT:-$(autodetect_variant)}"
echo "==> Variante seleccionada: $VARIANT"

if ! ASSET="$(download_variant "$VARIANT" "$TAG")"; then
    # Una huella que no coincide no es «no hay paquete»: caer al de procesador la escondería.
    [[ ! -e "${TMP_DIR}/huella-mala" ]] || exit 1
    echo "    fallo $VARIANT — fallback a cpu"
    VARIANT="cpu"
    ASSET="$(download_variant "$VARIANT" "$TAG")" \
        || { echo "ERROR: no se encontro asset para $TAG"; exit 1; }
fi
# Sólo el paquete de CUDA 12.8 tiene su `cudart` hermano: los viejos traían otra versión.
if [[ "$ASSET" == *-ubuntu-cuda-12.8-x64.tar.gz ]]; then
    fetch_cuda_runtime "$TAG"
fi

SERVER_BIN="$(find "${TMP_DIR}/extracted" -name 'llama-server' -type f | head -1)"
[[ -n "$SERVER_BIN" ]] || { echo "ERROR: llama-server no encontrado"; ls -R "${TMP_DIR}/extracted"; exit 1; }
SRC_LIB_DIR="$(dirname "$SERVER_BIN")"

echo "==> Instalando binario + libs en ${INSTALL_LIB_DIR}"
mkdir -p "$INSTALL_LIB_DIR" "$INSTALL_BIN_DIR"
install -m 755 "$SERVER_BIN" "${INSTALL_LIB_DIR}/llama-server"
find "$SRC_LIB_DIR" -maxdepth 1 -name '*.so*' -exec install -m 755 {} "$INSTALL_LIB_DIR/" \;
if [[ -d "${TMP_DIR}/cudart" ]]; then
    # Archivos y enlaces: las bibliotecas versionadas suelen ser enlaces (`.so.12 -> .so.12.8.x`).
    find "${TMP_DIR}/cudart" -name '*.so*' \( -type f -o -type l \) -exec install -m 755 {} "$INSTALL_LIB_DIR/" \;
fi

cat > "${INSTALL_BIN_DIR}/llama-server" <<EOF
#!/usr/bin/env bash
# Wrapper generado por install-llama.sh. Coloca binario y libs en el mismo dir
# porque llama.cpp moderno carga backends ggml por dlopen relativo al binario.
export LD_LIBRARY_PATH="${INSTALL_LIB_DIR}:\${LD_LIBRARY_PATH:-}"
exec "${INSTALL_LIB_DIR}/llama-server" "\$@"
EOF
chmod +x "${INSTALL_BIN_DIR}/llama-server"

echo ""
echo "==> Instalado:"
"${INSTALL_BIN_DIR}/llama-server" --version 2>&1 | head -2 || true
echo ""
echo "    Variante: $VARIANT"
echo "    Binario: ${INSTALL_LIB_DIR}/llama-server"
echo "    Wrapper: ${INSTALL_BIN_DIR}/llama-server"
echo ""
echo "    Para iniciar el LLM:"
echo "    bash scripts/start-llm.sh"
