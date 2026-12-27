#!/usr/bin/env pwsh
# Build the local production bundle and native host binary, then optionally
# start it with the orchestrator.
#
# Starting is `scripts/daimon.ps1 up` (or `-Start` here): that is the only
# owner of the service list and ports. The old production start script kept a
# second copy of the stack and both drifted apart.

param(
    [switch]$Start
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot

Set-Location $repo

Write-Host "Installing JS dependencies..."
pnpm install

Write-Host "Building shell production bundle..."
pnpm --filter @daimon/shell build

Write-Host "Building host-rs release binary..."
Push-Location (Join-Path $repo "services/host-rs")
cargo build --release
Pop-Location

Write-Host "Installing host Python Workbench dependencies..."
Push-Location (Join-Path $repo "services/host")
uv sync --extra workbench
uv run playwright install chromium
Pop-Location

Write-Host ""
Write-Host "Production build ready." -ForegroundColor Green

$daimonScript = Join-Path $PSScriptRoot "daimon.ps1"
if (-not (Test-Path $daimonScript)) {
    Write-Host "ERROR: missing orchestrator: $daimonScript" -ForegroundColor Red
    exit 1
}

if ($Start) {
    # daimon.ps1 ends with `exit`, so run it in a child process of the same
    # engine: invoking it inline would end this installer (and its host shell).
    $hostExe = $null
    try { $hostExe = (Get-Process -Id $PID).Path } catch { $hostExe = $null }
    if (-not $hostExe) {
        $pwsh = Get-Command pwsh -ErrorAction SilentlyContinue
        if ($pwsh) { $hostExe = $pwsh.Source } else { $hostExe = "powershell.exe" }
    }
    & $hostExe -NoProfile -ExecutionPolicy Bypass -File $daimonScript "up"
    exit $LASTEXITCODE
} else {
    Write-Host "Start it with: pwsh scripts/daimon.ps1 up"
    Write-Host "  (or rerun this script with -Start)"
}
