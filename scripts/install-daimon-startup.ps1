#!/usr/bin/env pwsh
# Register the Daimon stack for the current Windows user at logon.
#
# This is deliberately a per-user interactive task, not a machine-wide service:
# Daimon uses the current user's GPU, local models and `%LOCALAPPDATA%` account
# database. It needs no elevation and never runs while the user is logged out.
#
# The task runs `scripts/daimon.ps1 up`: that script owns the service list,
# ports and idempotency. The old production start script kept a second copy of
# the stack and both drifted apart.

param(
    [switch]$RunNow
)

$ErrorActionPreference = "Stop"
$taskName = "Daimon Local Stack"
$scriptPath = Join-Path $PSScriptRoot "daimon.ps1"

# Run the task with the engine that registered it. The same user shell here is
# pwsh 7 or Windows PowerShell 5.1; both can run daimon.ps1, and inheriting the
# current engine avoids a hard dependency on pwsh in 5.1-only machines.
$pwsh = $null
try { $pwsh = (Get-Process -Id $PID).Path } catch { $pwsh = $null }
if (-not $pwsh) {
    $pwshCmd = Get-Command pwsh -ErrorAction SilentlyContinue
    if ($pwshCmd) { $pwsh = $pwshCmd.Source } else { $pwsh = "powershell.exe" }
}
$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

if (-not (Test-Path $scriptPath)) {
    throw "Missing orchestrator: $scriptPath"
}

$arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`" up"
$action = New-ScheduledTaskAction -Execute $pwsh -Argument $arguments
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
# `up` waits for the model to load (llama-server and voice allow up to 300s
# each); the old 5-minute cap killed the task in the middle of the wait.
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 30)

Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Principal $principal `
    -Settings $settings `
    -Force | Out-Null

Write-Host "Daimon will start automatically for $currentUser at logon." -ForegroundColor Green
Write-Host "Task: $taskName  ->  $scriptPath up"

if ($RunNow) {
    Start-ScheduledTask -TaskName $taskName
    Write-Host "Startup task launched." -ForegroundColor Green
}
