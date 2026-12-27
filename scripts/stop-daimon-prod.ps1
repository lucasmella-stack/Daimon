#!/usr/bin/env pwsh
# Stop the Daimon stack.
#
# This is the old production entry point. It no longer keeps its own process
# list: `scripts/daimon.ps1 down` is the single owner of the service/port table
# and stops each service by the owner of its port. Keeping a second list here
# meant stopping the stack of July and leaving the current one running.

$ErrorActionPreference = "Continue"

$daimonScript = Join-Path $PSScriptRoot "daimon.ps1"
if (-not (Test-Path $daimonScript)) {
    Write-Host "ERROR: missing $daimonScript" -ForegroundColor Red
    exit 1
}

# Relaunch with the same engine that invoked us (powershell.exe on 5.1, pwsh on
# 7). Hardcoding "pwsh" breaks a machine that only has Windows PowerShell.
$hostExe = $null
try { $hostExe = (Get-Process -Id $PID).Path } catch { $hostExe = $null }
if (-not $hostExe) {
    $pwsh = Get-Command pwsh -ErrorAction SilentlyContinue
    if ($pwsh) { $hostExe = $pwsh.Source } else { $hostExe = "powershell.exe" }
}

& $hostExe -NoProfile -ExecutionPolicy Bypass -File $daimonScript "down"
exit $LASTEXITCODE
