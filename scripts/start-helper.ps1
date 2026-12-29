#!/usr/bin/env pwsh
# Auxiliar Qwen opcional: tiene su propia caché KV y no reutiliza ningún slot
# del modelo principal. Es el par de scripts/start-helper.sh y sólo se arranca
# con DAIMON_LOCAL_TEAM=1.

$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot

# Igual que el bash: el perfil runtime local-model.env se aplica antes de
# resolver DAIMON_HELPER_BIN (que puede venir de DAIMON_LLAMA_BIN).
$modelConfig = $env:DAIMON_LOCAL_MODEL_CONFIG
if (-not $modelConfig) { $modelConfig = Join-Path $repo ".daimon-runtime/local-model.env" }
if (Test-Path $modelConfig) {
    foreach ($linea in @(Get-Content -Path $modelConfig -Encoding UTF8 -ErrorAction SilentlyContinue)) {
        if ($linea -match '^[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(.*?)[ \t]*$') {
            $clave = $matches[1]
            $valor = $matches[2]
            if ($valor.Length -ge 2) {
                $primero = $valor.Substring(0, 1)
                $ultimo = $valor.Substring($valor.Length - 1, 1)
                if (($primero -eq '"' -and $ultimo -eq '"') -or ($primero -eq "'" -and $ultimo -eq "'")) {
                    $valor = $valor.Substring(1, $valor.Length - 2)
                }
            }
            # Mismo motivo que en start-llm.ps1: el bash lo sourcea, así que
            # "$HOME/..." se expande.
            $valor = $valor.Replace('${HOME}', $HOME)
            $valor = $valor.Replace('$HOME', $HOME)
            Set-Item -Path ("Env:" + $clave) -Value $valor
        }
    }
}

function Get-Valor {
    param([string]$Nombre, [string]$Defecto)
    $valor = [Environment]::GetEnvironmentVariable($Nombre)
    if ($valor) { return $valor }
    return $Defecto
}

$helperBin = $env:DAIMON_HELPER_BIN
if (-not $helperBin) { $helperBin = $env:DAIMON_LLAMA_BIN }
if (-not $helperBin) {
    $cmd = Get-Command llama-server -ErrorAction SilentlyContinue
    if ($cmd) { $helperBin = $cmd.Source }
}
if (-not $helperBin) {
    foreach ($candidato in @(
        (Join-Path $HOME ".local/src/llama.cpp/build/bin/llama-server.exe"),
        (Join-Path $HOME ".local/src/llama.cpp/build/bin/llama-server"),
        (Join-Path $HOME "llama.cpp/build/bin/llama-server.exe"),
        (Join-Path $HOME "llama.cpp/build/bin/llama-server")
    )) {
        if (Test-Path $candidato) { $helperBin = $candidato; break }
    }
}

$helperGguf = Get-Valor "DAIMON_HELPER_GGUF" (Join-Path $HOME "models/daimon/assistants/qwen3-0.6b-q8.gguf")
if (-not (Test-Path $helperBin) -or -not (Test-Path $helperGguf)) {
    [Console]::Error.WriteLine("Auxiliar no instalado: revisá DAIMON_HELPER_BIN y DAIMON_HELPER_GGUF")
    exit 1
}

$port = Get-Valor "DAIMON_HELPER_PORT" "8002"
$hilos = Get-Valor "DAIMON_HELPER_THREADS" "2"
$capasGpu = Get-Valor "DAIMON_HELPER_GPU_LAYERS" "0"

# No comparte slots con el modelo principal: --parallel 1 y su propio KV.
# La plantilla, por el entorno como en start-llm.ps1, apaga el rumiado del Qwen auxiliar.
$env:LLAMA_ARG_CHAT_TEMPLATE_KWARGS = '{"enable_thinking":false}'
& $helperBin `
    --model $helperGguf `
    --alias daimon-helper `
    --host 127.0.0.1 `
    --port $port `
    --ctx-size 8192 `
    --threads $hilos `
    --parallel 1 `
    --n-gpu-layers $capasGpu `
    --jinja
if ($null -eq $LASTEXITCODE) { exit 1 }
exit $LASTEXITCODE
