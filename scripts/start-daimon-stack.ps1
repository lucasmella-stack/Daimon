#!/usr/bin/env pwsh
# start-daimon-stack.ps1 -- bring up the full local Daimon stack:
#   host-rs (:8180 decision) + host-Python (:8082 serving) + whisper STT (:8001)
#   + voice server (:7869 XTTS/Piper) + vite frontend (:5173).
# El LLM (llama-server :8000) se levanta aparte (scripts/start-llm.sh).
# Corré esto en TU terminal: los procesos quedan en tu sesion y persisten
# (a diferencia de lanzarlos desde un agente, que el sandbox recicla).
# host-Python loads its own services/host/.env (via load_dotenv). Run
# `daimon-doctor.ps1` first.

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot

# host-rs reads process env; default the manifest path if the shell hasn't set it.
if (-not $env:DAIMON_SPORES_MANIFEST) {
    $env:DAIMON_SPORES_MANIFEST = Join-Path $repo "services/host-rs/spores_manifest.json"
}

$hostRs = Join-Path $repo "services/host-rs"
$hostRsBin = Join-Path $hostRs "target/release/host-rs.exe"
$hostPy = Join-Path $repo "services/host"
$hostRsPort = if ($env:DAIMON_HOST_PORT) { $env:DAIMON_HOST_PORT } else { "8180" }
$env:DAIMON_HOST_PORT = $hostRsPort
if (-not $env:VITE_DAIMON_HOST_PROXY) {
    $env:VITE_DAIMON_HOST_PROXY = "http://127.0.0.1:$hostRsPort"
}

Write-Host "Starting host-rs (cre-allucination decision) on :$hostRsPort ..."
if (Test-Path $hostRsBin) {
    Start-Process -FilePath $hostRsBin -WorkingDirectory $hostRs
} else {
    Write-Host "  (release binary not built; falling back to 'cargo run --release')"
    Start-Process -FilePath "cargo" -ArgumentList "run", "--release" -WorkingDirectory $hostRs
}

# Prefer the host's dedicated venv (transformers 5.8.0 + bitsandbytes over the
# system CUDA torch); fall back to the active Python.
$hostPython = Join-Path $hostPy ".venv/Scripts/python.exe"
if (-not (Test-Path $hostPython)) { $hostPython = "python" }
$pyPort = if ($env:DAIMON_HOST_PYTHON_PORT) { $env:DAIMON_HOST_PYTHON_PORT } else { "8082" }

# Without DAIMON_LLM_BASE_URL the host degrades to a stub that echoes the prompt;
# point it at the local llama-server so the chat actually generates.
if (-not $env:DAIMON_LLM_BASE_URL) {
    $env:DAIMON_LLM_BASE_URL = "http://localhost:8000/v1"
}

Write-Host "Starting host-Python (model + injection + cable) on :$pyPort ..."
Write-Host "  (python: $hostPython)"
Start-Process -FilePath $hostPython -ArgumentList "-m", "daimon_host.server" -WorkingDirectory $hostPy

# --- Speech-to-text (whisper) on :8001 ---
$whisperExe = Join-Path $repo "tools/whisper/Release/whisper-server.exe"
$whisperModel = Join-Path $repo "tools/whisper/ggml-base.bin"
if ((Test-Path $whisperExe) -and (Test-Path $whisperModel)) {
    Write-Host "Starting whisper STT on :8001 ..."
    # --host 0.0.0.0 so the phone reaches STT over Tailscale (matches the voice
    # server); on a home LAN/tailnet this is fine — the raw servers are unauthenticated.
    Start-Process -FilePath $whisperExe -ArgumentList "--model", $whisperModel, "--host", "0.0.0.0", "--port", "8001", "--language", "es", "--no-timestamps" -WorkingDirectory (Split-Path -Parent $whisperExe) -WindowStyle Hidden
} else {
    Write-Host "  (whisper-server.exe / ggml-base.bin no encontrados; STT omitido)" -ForegroundColor DarkYellow
}

# --- Local voice server (XTTS marvin + Piper) on :7869 ---
$voicePython = Join-Path $repo "scripts/.venv-voice/Scripts/python.exe"
if (Test-Path $voicePython) {
    Write-Host "Starting voice server on :7869 (warmup de marvin ~50s la primera vez) ..."
    Start-Process -FilePath $voicePython -ArgumentList (Join-Path $repo "scripts/local_voice_server.py") -WorkingDirectory (Join-Path $repo "scripts") -WindowStyle Hidden
} else {
    Write-Host "  (scripts/.venv-voice no existe; voz omitida -- ver scripts/start-voice.ps1)" -ForegroundColor DarkYellow
}

# --- Frontend (vite) on :5173 ---
$shellDir = Join-Path $repo "apps/shell"
$viteBin = Join-Path $shellDir "node_modules/vite/bin/vite.js"
if (Test-Path $viteBin) {
    Write-Host "Starting vite (frontend) on :5173 ..."
    Start-Process -FilePath "node" -ArgumentList $viteBin -WorkingDirectory $shellDir -WindowStyle Hidden
} else {
    Write-Host "  (apps/shell sin node_modules; corre 'pnpm install')" -ForegroundColor DarkYellow
}

Write-Host ""
Write-Host "Stack starting. Endpoints:" -ForegroundColor Green
Write-Host "  app       -> http://daimon.localhost/  (o http://localhost:5173/)"
Write-Host "  decision  -> http://127.0.0.1:${hostRsPort}/v1/spore/select"
Write-Host "  serving   -> http://127.0.0.1:${pyPort}/v1/chat/completions (proxied at :$hostRsPort)"
Write-Host "  STT       -> http://127.0.0.1:8001/inference"
Write-Host "  voz       -> http://127.0.0.1:7869/v1/health"
Write-Host ""
Write-Host "Recorda tener el LLM arriba (llama-server :8000). El warmup de la voz tarda ~50s."
