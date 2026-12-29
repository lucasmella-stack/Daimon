#requires -Version 5.1
# Compatibilidad legacy. Antes de migrar a Windows, la receta vivía aquí:
# un arranque con switches -Skip* por servicio y un directorio de pids propio
# en .daimon-runtime/prod. Ahora el dueño es daimon.ps1, que arranca desde
# .daimon-runtime/workbench igual que daimon lo hace en Linux.
#
# Este shim traduce los switches de entonces a DAIMON_SERVICES y relanza
# daimon.ps1 "up" con el mismo motor de PowerShell que lo invocó. Los
# llamantes que quedan (npm run prod:start, scripts de Kaggle, bench) siguen
# funcionando sin cambios, pero ya no hay una copia divergente del arranque.
#
# Traducción de switches:
#   -SkipLlm    -> quita llm
#   -SkipVision -> quita helper (la visión de julio era llama-server-vision :8002)
#   -SkipHost   -> quita hostrs y host
#   -SkipVoice  -> quita voice
#   -SkipStt    -> quita whisper
#   -SkipShell  -> quita shell
#   -WithVision / -WithVoice -> compatibilidad: en modo legacy la base ya es full
#   -Build      -> ejecuta install-daimon-prod.ps1 antes de arrancar
#
# Cualquier switch de la receta vieja entra en modo legacy: la base es el stack
# entero de julio menos los -Skip* (nunca embed ni rag: no existían). Sin
# switches manda DAIMON_PROFILE, así que un `prod:start` limpio arranca workbench.
param(
    [switch]$Build,
    [switch]$SkipLlm,
    [switch]$SkipVision,
    [switch]$SkipHost,
    [switch]$SkipVoice,
    [switch]$SkipStt,
    [switch]$SkipShell,
    [switch]$WithVision,
    [switch]$WithVoice
)

$ErrorActionPreference = "Stop"

$daimonScript = Join-Path $PSScriptRoot "daimon.ps1"
if (-not (Test-Path $daimonScript)) {
    Write-Host "[prod] daimon.ps1 not found: $daimonScript" -ForegroundColor Red
    exit 1
}

$productProfile = $env:DAIMON_PROFILE
if (-not $productProfile) { $productProfile = "workbench" }
if ($productProfile -notin @("workbench", "full")) {
    Write-Host "[prod] DAIMON_PROFILE must be workbench or full (got '$productProfile')" -ForegroundColor Red
    exit 1
}

$legacy = $SkipLlm -or $SkipVision -or $SkipHost -or $SkipVoice -or $SkipStt -or $SkipShell -or $WithVision -or $WithVoice
if ($legacy -or $productProfile -eq "full") {
    $services = @("llm", "helper", "hostrs", "host", "voice", "whisper", "shell")
} else {
    $services = @("llm", "hostrs", "host", "shell")
}

if ($SkipLlm) { $services = @($services | Where-Object { $_ -ne "llm" }) }
if ($SkipVision) { $services = @($services | Where-Object { $_ -ne "helper" }) }
if ($SkipHost) { $services = @($services | Where-Object { $_ -ne "hostrs" -and $_ -ne "host" }) }
if ($SkipVoice) { $services = @($services | Where-Object { $_ -ne "voice" }) }
if ($SkipStt) { $services = @($services | Where-Object { $_ -ne "whisper" }) }
if ($SkipShell) { $services = @($services | Where-Object { $_ -ne "shell" }) }

if ($services.Count -eq 0) {
    Write-Host "[prod] no services left to start" -ForegroundColor Red
    exit 1
}

if ($Build) {
    & (Join-Path $PSScriptRoot "install-daimon-prod.ps1")
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$env:DAIMON_SERVICES = ($services -join ",")
Write-Host "[prod] delegating to daimon.ps1 (services: $env:DAIMON_SERVICES)" -ForegroundColor Cyan

$hostExe = $null
try { $hostExe = (Get-Process -Id $PID).Path } catch { $hostExe = $null }
if (-not $hostExe) {
    $pwsh = Get-Command pwsh -ErrorAction SilentlyContinue
    if ($pwsh) { $hostExe = $pwsh.Source } else { $hostExe = "powershell.exe" }
}

& $hostExe -NoProfile -ExecutionPolicy Bypass -File $daimonScript "up"
exit $LASTEXITCODE
