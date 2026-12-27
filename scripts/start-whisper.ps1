#!/usr/bin/env pwsh
# Start whisper-server for Daimon local speech-to-text
# Usage: .\start-whisper.ps1 [-Port 8001] [-Model ggml-base.bin] [-BindHost 0.0.0.0]
#
# BindHost 0.0.0.0 para que el TELEFONO llegue al STT por Tailscale. whisper-server
# bindea 127.0.0.1 por defecto, y este script (y el `whisper:serve` del package.json
# raiz) se habian quedado SIN el --host que start-daimon-stack.ps1 si pasa. Resultado:
# arrancar el STT por aca dejaba el dictado del movil muerto en silencio, mientras que
# arrancarlo por el stack funcionaba -- misma copia, distinta correccion.
# En una LAN/tailnet de casa es aceptable: el server crudo no tiene auth.

param(
    [int]$Port = 8001,
    [string]$Model = "ggml-base.bin",
    [string]$BindHost = "0.0.0.0"
)

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$whisperDir = Join-Path (Split-Path -Parent $scriptDir) "tools\whisper\Release"
$modelPath = Join-Path (Split-Path -Parent $scriptDir) "tools\whisper\$Model"

if (-not (Test-Path $modelPath)) {
    Write-Host "[whisper] Model not found: $modelPath" -ForegroundColor Red
    Write-Host "[whisper] Download with:" -ForegroundColor Yellow
    Write-Host "  Invoke-WebRequest -Uri 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$Model' -OutFile '$modelPath'"
    exit 1
}

$serverExe = Join-Path $whisperDir "whisper-server.exe"
if (-not (Test-Path $serverExe)) {
    Write-Host "[whisper] Server not found: $serverExe" -ForegroundColor Red
    exit 1
}

Write-Host "[whisper] Starting whisper-server on ${BindHost}:$Port with model $Model" -ForegroundColor Cyan
Write-Host "[whisper] Endpoint: http://127.0.0.1:$Port/inference" -ForegroundColor Cyan
if ($BindHost -eq "0.0.0.0") {
    Write-Host "[whisper] Reachable from the phone over Tailscale." -ForegroundColor DarkGray
}

& $serverExe --model $modelPath --host $BindHost --port $Port --language es --no-timestamps
