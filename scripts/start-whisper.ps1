#!/usr/bin/env pwsh
# Start whisper-server for Daimon local speech-to-text
# Usage: .\start-whisper.ps1 [-Port 8001] [-Model ggml-base.bin] [-BindHost 127.0.0.1]
#
# Escucha solo en esta maquina: whisper-server no pide ninguna clave. El telefono no lo
# necesita abierto, le dicta al host. Con -BindHost se elige otra direccion.

param(
    [int]$Port = 8001,
    [string]$Model = "ggml-base.bin",
    [string]$BindHost = "127.0.0.1"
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
if ($BindHost -ne "127.0.0.1") {
    Write-Host "[whisper] Abierto en ${BindHost}, sin clave: cualquiera que llegue ahi lo puede usar." -ForegroundColor Yellow
}

& $serverExe --model $modelPath --host $BindHost --port $Port --language es --no-timestamps
