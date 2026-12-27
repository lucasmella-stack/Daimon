#!/usr/bin/env pwsh
# Embedder del RAG ligero (issue #170): embeddinggemma-2 servido por llama.cpp
# en CPU (0 VRAM). El headless de MonkeyGrab lo consume como API de embeddings
# externa vía MONKEYGRAB_EMBEDDER_URL. Es el par de scripts/start-embed.sh.
#
# Por qué CPU: en una GPU de 4-6 GB no hay lugar para el generador Y el embedder
# a la vez. Con -ngl 0 el embedder no toca VRAM y responde en ~17 ms por consulta.
#
# Prerequisitos (los instala scripts/setup-rag-lite.sh):
#   llama.cpp >= b11669 — builds viejos fallan con
#     "unknown model architecture: 'gemma-embedding2'"
#   embeddinggemma-2-Q8_0.gguf + mmproj-embeddinggemma-2-Q8_0.gguf
#
# Variables de entorno:
#   DAIMON_EMBED_PORT          Puerto (default: 8091)
#   DAIMON_EMBED_LLAMA_SERVER  Binario (default: ~/.local/lib/daimon-embed-llama/llama-b11669/llama-server.exe)
#   DAIMON_EMBED_MODEL_DIR     Directorio de los GGUFs (default: ~/models/daimon/embeddinggemma-2)

$ErrorActionPreference = "Stop"

function Get-Valor {
    param([string]$Nombre, [string]$Defecto)
    $valor = [Environment]::GetEnvironmentVariable($Nombre)
    if ($valor) { return $valor }
    return $Defecto
}

$port = Get-Valor "DAIMON_EMBED_PORT" "8091"
$llamaBin = Get-Valor "DAIMON_EMBED_LLAMA_SERVER" (Join-Path $HOME ".local/lib/daimon-embed-llama/llama-b11669/llama-server.exe")
$modelDir = Get-Valor "DAIMON_EMBED_MODEL_DIR" (Join-Path $HOME "models/daimon/embeddinggemma-2")
$gguf = Join-Path $modelDir "embeddinggemma-2-Q8_0.gguf"
$mmproj = Join-Path $modelDir "mmproj-embeddinggemma-2-Q8_0.gguf"

# En Linux el default del bash no lleva extensión; en Windows tiene que ser
# .exe. Se acepta el nombre sin extensión si es el que existe en disco.
if (-not (Test-Path $llamaBin) -and $llamaBin.ToLowerInvariant().EndsWith(".exe")) {
    $sinExe = $llamaBin.Substring(0, $llamaBin.Length - 4)
    if (Test-Path $sinExe) { $llamaBin = $sinExe }
}

# Falla fuerte y en castellano: si esto no está, el RAG arranca y las consultas
# mueren una por una con un error de conexión poco claro. Mejor no arrancar.
if (-not (Test-Path $llamaBin)) {
    Write-Host "ERROR: no encontré el binario de llama.cpp: $llamaBin"
    Write-Host "  Instalá el RAG ligero con: scripts/setup-rag-lite.sh"
    exit 1
}
if (-not (Test-Path $gguf) -or -not (Test-Path $mmproj)) {
    Write-Host "ERROR: faltan los GGUFs de embeddinggemma-2 en $modelDir"
    Write-Host "  Esperados: $(Split-Path -Leaf $mmproj) y $(Split-Path -Leaf $gguf)"
    Write-Host "  Instalá el RAG ligero con: scripts/setup-rag-lite.sh"
    exit 1
}

# Las DLL del build (llama.dll, ggml*.dll) viven junto al binario. En Linux el
# .sh exporta LD_LIBRARY_PATH; el equivalente en Windows es anteponer esa
# carpeta al PATH de ESTE proceso (el lanzador arranca con un entorno limpio,
# así que no se filtra al resto del stack).
$carpetaBin = Split-Path -Parent $llamaBin
$env:PATH = $carpetaBin + [IO.Path]::PathSeparator + $env:PATH

Write-Host "==> embeddings (embeddinggemma-2) en 127.0.0.1:${port} (CPU, 0 VRAM)"
Write-Host "    binario: $llamaBin"
Write-Host "    modelo:  $gguf"
Write-Host ""

& $llamaBin `
    -m $gguf `
    --mmproj $mmproj `
    --embedding `
    -ngl 0 `
    --no-mmproj-offload `
    --host 127.0.0.1 `
    --port $port `
    -c 8192 -ub 8192 -b 8192 `
    --alias daimon-embed
if ($null -eq $LASTEXITCODE) { exit 1 }
exit $LASTEXITCODE
