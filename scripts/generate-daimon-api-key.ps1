#!/usr/bin/env pwsh
# Generates the shared-secret DAIMON_API_KEY (see services/host-rs/src/auth.rs
# and services/host/daimon_host/auth_middleware.py) and prints setup steps.
# Run once; re-run only to rotate the key (both backends + the app must be
# updated together, or requests start failing with 401).

$ErrorActionPreference = "Stop"

$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
$key = [Convert]::ToBase64String($bytes) -replace '\+', '-' -replace '/', '_' -replace '=', ''

Write-Host ""
Write-Host "Daimon API key generated:" -ForegroundColor Green
Write-Host ""
Write-Host "  $key" -ForegroundColor Cyan
Write-Host ""
Write-Host "Set it before starting the stack (both backends need the SAME value):"
Write-Host '  $env:DAIMON_API_KEY = "' -NoNewline
Write-Host $key -NoNewline -ForegroundColor Cyan
Write-Host '"'
Write-Host ""
Write-Host "To make it permanent, add that line to scripts/.daimon-secrets.ps1"
Write-Host "(gitignored — see scripts/.daimon-secrets.ps1.example), which"
Write-Host "scripts/daimon.ps1 up already sources automatically."
Write-Host ""
Write-Host "Then paste the same value into the app's Settings -> Conexion remota"
Write-Host "section (or the Android app once it exists) as the API key."
Write-Host ""
Write-Host "Without DAIMON_API_KEY set, both backends run unauthenticated" -ForegroundColor Yellow
Write-Host "(fine for localhost-only use; required before exposing them to a" -ForegroundColor Yellow
Write-Host "LAN or a Tailscale tailnet)." -ForegroundColor Yellow
Write-Host ""
