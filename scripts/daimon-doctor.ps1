#!/usr/bin/env pwsh
# daimon-doctor.ps1 -- comprueba que el stack local este sano antes de usarlo.
#
# Dos reglas, las dos nacieron de bugs reales (CONTRIBUTING, seccion 0):
#
#   1. Los servicios y puertos NO se copian aca. Se leen de
#      `pwsh scripts/daimon.ps1 status`, que es el unico duenio de esa tabla.
#      La copia de julio chequeaba puertos que ya no existian y decia FAIL con
#      el stack sano.
#
#   2. Toda llamada HTTP manda X-Daimon-Key (el header de scripts/daimon_auth.py).
#      Sin el header, con DAIMON_API_KEY configurada, los backends contestan 401
#      y el doctor reportaba "el stack esta roto" cuando en realidad estaba sano.
#
# Los chequeos que quedaron del stack de julio (transformers, bitsandbytes,
# ParasitCortex con una ruta de otro usuario) se sacaron: ese stack ya no es el
# que arranca scripts/daimon.ps1.
#
# Uso:
#   pwsh -NoProfile -File scripts/daimon-doctor.ps1

$ErrorActionPreference = "Continue"
$repo = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $repo "services/host/.env"

$script:ok = $true
$script:sawUnauthorized = $false

function Check {
    param([string]$Nombre, [bool]$Condicion, [string]$Pista = "")
    if ($Condicion) {
        Write-Host "[OK]   $Nombre" -ForegroundColor Green
    } else {
        Write-Host "[FAIL] $Nombre  $Pista" -ForegroundColor Red
        $script:ok = $false
    }
}

# La key que usan los backends: el entorno manda; si no, la del .env que
# daimon.ps1 les pasa a host-rs y host-python. Una key vacia equivale a no
# tener key: los backends fallan abierto y mandar el header en blanco daria 401.
function Get-ApiKey {
    param([string]$RutaEnv)
    $key = [Environment]::GetEnvironmentVariable("DAIMON_API_KEY")
    if ($key -and $key.Trim()) { return $key.Trim() }
    if (-not (Test-Path $RutaEnv)) { return "" }
    foreach ($linea in @(Get-Content -Path $RutaEnv -Encoding UTF8 -ErrorAction SilentlyContinue)) {
        if ($linea -match '^[ \t]*DAIMON_API_KEY[ \t]*=[ \t]*(.*)$') {
            $valor = $matches[1].Trim()
            if ($valor.Length -ge 2) {
                $primero = $valor.Substring(0, 1)
                $ultimo = $valor.Substring($valor.Length - 1, 1)
                if (($primero -eq '"' -and $ultimo -eq '"') -or ($primero -eq "'" -and $ultimo -eq "'")) {
                    $valor = $valor.Substring(1, $valor.Length - 2)
                }
            }
            return $valor.Trim()
        }
    }
    return ""
}

function Get-HostExe {
    $exe = $null
    try { $exe = (Get-Process -Id $PID).Path } catch { $exe = $null }
    if (-not $exe) {
        $pwsh = Get-Command pwsh -ErrorAction SilentlyContinue
        if ($pwsh) { $exe = $pwsh.Source } else { $exe = "powershell.exe" }
    }
    return $exe
}

# Igual que `status` del orquestador: mismo motor (5.1 o 7), misma salida.
function Invoke-DaimonStatus {
    $scriptPath = Join-Path $PSScriptRoot "daimon.ps1"
    if (-not (Test-Path $scriptPath)) {
        Check "orquestador scripts/daimon.ps1" $false "(falta $scriptPath)"
        return @()
    }
    $salida = @(& (Get-HostExe) -NoProfile -ExecutionPolicy Bypass -File $scriptPath "status" 2>&1)
    $codigo = $LASTEXITCODE
    foreach ($linea in $salida) { Write-Host ([string]$linea) }
    Check "daimon.ps1 status (mismos servicios y puertos que el orquestador)" ($codigo -eq 0) `
        "(hay servicios caidos: arrancalos con: pwsh scripts/daimon.ps1 up)"
    return $salida
}

# El puerto sale de la linea que imprimio `status`: "  [ok] host-python
# :8082 PID 123". Si el formato cambia, el doctor se queda sin puerto y lo dice
# en vez de inventar uno.
function Get-PortFromStatus {
    param([string[]]$Lineas, [string]$Etiqueta)
    foreach ($linea in $Lineas) {
        if ($linea -match '^\s*\[(?:ok|--)\]\s+(.+?)\s*:(\d{2,5})\b') {
            if ($matches[1].Trim() -eq $Etiqueta) { return [int]$matches[2] }
        }
    }
    return 0
}

function Test-HostHealth {
    param([string]$Etiqueta, [int]$Puerto, [hashtable]$Headers)
    if ($Puerto -le 0) {
        Check "$Etiqueta /health" $false "(no pude leer su puerto en la salida de daimon.ps1 status)"
        return
    }
    $url = "http://127.0.0.1:$Puerto/health"
    try {
        $respuesta = Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 -Uri $url -Headers $Headers
        Check "$Etiqueta /health (:$Puerto, con auth)" `
            ($respuesta.StatusCode -ge 200 -and $respuesta.StatusCode -lt 300) `
            "(HTTP $($respuesta.StatusCode))"
    } catch {
        $estado = 0
        if ($_.Exception.Response) {
            try { $estado = [int]$_.Exception.Response.StatusCode } catch { $estado = 0 }
        }
        if ($estado -eq 401) {
            $script:sawUnauthorized = $true
            Check "$Etiqueta /health (:$Puerto, con auth)" $false `
                "(401: la key enviada no es la que usan los backends)"
        } else {
            Check "$Etiqueta /health (:$Puerto, con auth)" $false "($($_.Exception.Message))"
        }
    }
}

Write-Host ""
Write-Host "=== daimon doctor ==="
Write-Host ""

# --- Auth: la misma key que ven los backends --------------------------------
$apiKey = Get-ApiKey $envFile
$authHeaders = @{}
if ($apiKey) {
    $authHeaders["X-Daimon-Key"] = $apiKey
    Write-Host "Auth: X-Daimon-Key configurada ($($apiKey.Length) caracteres)."
} else {
    Write-Host "Auth: sin DAIMON_API_KEY (ni en el entorno ni en services/host/.env);" -ForegroundColor Yellow
    Write-Host "      los backends fallan abierto: no mando header." -ForegroundColor Yellow
}
Write-Host ""

# --- GPU (decide la variante de los instaladores) ---------------------------
$gpu = $null
try {
    $cmd = Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue
    if (-not $cmd) { $cmd = Get-Command nvidia-smi -ErrorAction SilentlyContinue }
    if ($cmd) { $gpu = @(& $cmd.Source --query-gpu=name --format=csv,noheader 2>$null) }
} catch {
    $gpu = $null
}
$gpuNombre = ""
if ($gpu -and $gpu.Count -gt 0) { $gpuNombre = ([string]$gpu[0]).Trim() }
Check "GPU NVIDIA visible (nvidia-smi)" ([bool]$gpuNombre) `
    "(sin GPU los instaladores usan la variante CPU; el stack anda, mas lento)"
if ($gpuNombre) { Write-Host "       -> $gpuNombre" }

$manifest = Join-Path $repo "services/host-rs/spores_manifest.json"
Check "manifiesto de esporas ($manifest)" (Test-Path $manifest) `
    "(host-rs no arranca sin el: revisa el clon)"

# --- Servicios y puertos: los del orquestador, no una copia -----------------
Write-Host ""
Write-Host "--- daimon.ps1 status ---"
$statusLines = @(Invoke-DaimonStatus)
Write-Host ""

# --- Auth contra los dos hosts ---------------------------------------------
$rsPort = Get-PortFromStatus $statusLines "host-rs"
$pyPort = Get-PortFromStatus $statusLines "host-python"
Test-HostHealth "host-rs" $rsPort $authHeaders
Test-HostHealth "host-python" $pyPort $authHeaders

Write-Host ""
if ($script:ok) {
    Write-Host "Todo en orden. El stack esta arriba y los hosts aceptan la key." -ForegroundColor Green
    exit 0
}

if ($script:sawUnauthorized) {
    Write-Host "Un 401 NO es 'el stack esta caido': es la API key." -ForegroundColor Yellow
    if (-not $apiKey) {
        Write-Host "  Los backends estan exigiendo key y este shell no la tiene." -ForegroundColor Yellow
        Write-Host "  Exportala o ponela en services/host/.env:  `$env:DAIMON_API_KEY = '<key>'" -ForegroundColor Yellow
    } else {
        Write-Host "  La key configurada no coincide con la de los backends." -ForegroundColor Yellow
        Write-Host "  Revisa services/host/.env o regenera con scripts/generate-daimon-api-key.ps1." -ForegroundColor Yellow
    }
}

Write-Host "Algun chequeo fallo -- mira las lineas [FAIL] de arriba." -ForegroundColor Yellow
Write-Host "Para levantarlo:  pwsh scripts/daimon.ps1 up" -ForegroundColor Yellow
exit 1
