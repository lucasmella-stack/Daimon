#!/usr/bin/env pwsh
# Start the Daimon local voice server on its isolated venv. One server, two engines
# (chosen per voice pack via its manifest "engine"): Piper for real-time live chat
# (CPU, RTF ~0.3) and XTTS-v2 for zero-shot cloned voices.
# The pins (CPU torch 2.6 + transformers 4.57 + piper-tts) live in scripts/.venv-voice,
# kept apart from the host SFT venv so they never fight over the GPU torch.
#
# Usage: .\start-voice.ps1 [-Port 7869] [-Device auto|cpu|cuda] [-SkipWarmup]
# Setup (one time):
#   uv venv scripts/.venv-voice --python 3.11
#   uv pip install --python scripts/.venv-voice/Scripts/python.exe -r scripts/voice-requirements.txt

param(
    [int]$Port = 7869,
    [ValidateSet("auto", "cpu", "cuda")]
    [string]$Device = "auto",
    [switch]$SkipWarmup
)

$ErrorActionPreference = "Stop"
$scriptDir = $PSScriptRoot
$voicePython = Join-Path $scriptDir ".venv-voice\Scripts\python.exe"
$voiceServer = Join-Path $scriptDir "local_voice_server.py"

if (-not (Test-Path $voicePython)) {
    $uv = Get-Command uv -ErrorAction SilentlyContinue
    if (-not $uv) {
        Write-Host "[voice] venv not found: $voicePython" -ForegroundColor Red
        Write-Host "[voice] Install uv (https://docs.astral.sh/uv/) or create the venv with:" -ForegroundColor Yellow
        Write-Host "  uv venv scripts/.venv-voice --python 3.11"
        Write-Host "  uv pip install --python scripts/.venv-voice/Scripts/python.exe -r scripts/voice-requirements.txt"
        exit 1
    }
    Write-Host "[voice] venv not found; creating it with uv (one time, this downloads torch)" -ForegroundColor Yellow
    & $uv.Source venv (Join-Path $scriptDir ".venv-voice") --python 3.11
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & $uv.Source pip install --python $voicePython -r (Join-Path $scriptDir "voice-requirements.txt")
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$env:DAIMON_VOICE_PORT = "$Port"
$env:DAIMON_TTS_DEVICE = $Device
if ($SkipWarmup) { $env:DAIMON_TTS_SKIP_WARMUP = "1" }

Write-Host "[voice] Starting XTTS-v2 voice server on port $Port (device: $Device)" -ForegroundColor Cyan
Write-Host "[voice] Health:  http://127.0.0.1:$Port/v1/health" -ForegroundColor Cyan
Write-Host "[voice] Synth:   POST http://127.0.0.1:$Port/v1/tts" -ForegroundColor Cyan
if (-not $SkipWarmup) {
    Write-Host "[voice] Warming up model + speaker latents (first run loads XTTS-v2)..." -ForegroundColor DarkGray
}

& $voicePython $voiceServer
