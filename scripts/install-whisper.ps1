#!/usr/bin/env pwsh
# Instala whisper-server en Windows desde los releases OFICIALES de
# ggml-org/whisper.cpp y deja el modelo base de ggml.
#
# Es el par de scripts/install-llama.ps1 para el oido. Deja exactamente lo que
# esperan scripts/daimon.ps1 y scripts/start-whisper.ps1:
#   tools\whisper\Release\whisper-server.exe   (+ las DLLs al lado)
#   tools\whisper\ggml-base.bin                (modelo, desde Hugging Face)
#
# Variante: si `nvidia-smi.exe` ve una GPU NVIDIA y el release publica un zip
# CUDA x64, baja ese (trae cublas/cudart adentro); si no, el zip CPU x64.
#
# Version: -Tag fija el release. Por defecto es "latest" y se resuelve contra
# la API: hay tags (por ejemplo v1.9.5) que son solo codigo fuente y no traen
# assets, asi que se elige el primer release con binarios de Windows.
#
# Idempotente: si esa version ya esta instalada no baja el zip; el modelo se
# verifica siempre (si falta, se baja). -Force reinstala el binario.
#
# Uso:
#   pwsh -NoProfile -File scripts/install-whisper.ps1
#   pwsh -NoProfile -File scripts/install-whisper.ps1 -Tag b5454
#   pwsh -NoProfile -File scripts/install-whisper.ps1 -Force
#
# Compatible con Windows PowerShell 5.1 y PowerShell 7.

param(
    [string]$Tag = "latest",
    [switch]$Force
)

$ErrorActionPreference = "Stop"
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {
    # PowerShell 7 ya negocia solo.
}
$ProgressPreference = "SilentlyContinue"

$Repositorio = "ggml-org/whisper.cpp"
$ApiBase = "https://api.github.com/repos/$Repositorio"
$repo = Split-Path -Parent $PSScriptRoot
# El orquestador (scripts/daimon.ps1, Get-ServiceProblem) lee estas dos rutas.
$Destino = Join-Path $repo "tools/whisper"
$ReleaseDir = Join-Path $repo "tools/whisper/Release"
$Exe = Join-Path $ReleaseDir "whisper-server.exe"
$Marcador = Join-Path $Destino ".daimon-version"
$Modelo = Join-Path $Destino "ggml-base.bin"
$ModeloUrl = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin"

function Fail {
    param([string]$Mensaje, [string]$Siguiente)
    Write-Host ""
    Write-Host "ERROR: $Mensaje" -ForegroundColor Red
    if ($Siguiente) { Write-Host "  -> $Siguiente" -ForegroundColor Yellow }
    exit 1
}

function Get-Json {
    param([string]$Url)
    try {
        $datos = Invoke-RestMethod -Uri $Url -Headers @{ "User-Agent" = "daimon-install-whisper" } -TimeoutSec 60
    } catch {
        Fail ("no pude consultar la API de GitHub ($Url): $($_.Exception.Message)") `
            "revisa la conexion o el proxy; si GitHub te esta limitando, espera unos minutos o pasa -Tag <tag>"
    }
    # Invoke-RestMethod devuelve un array JSON como UN solo objeto, y '@(...)'
    # no lo aplana: el bucle de releases veria un unico elemento anidado.
    # Emitimos cada elemento para que el llamador reciba la lista de verdad.
    foreach ($item in @($datos)) { $item }
}

function Test-NvidiaGpu {
    $cmd = Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue
    if (-not $cmd) { $cmd = Get-Command nvidia-smi -ErrorAction SilentlyContinue }
    if (-not $cmd) { return $false }
    try {
        $salida = @(& $cmd.Source -L 2>$null)
        return (($salida -join "`n") -match "(?i)gpu")
    } catch {
        return $false
    }
}

# Devuelve @{ Variante; Binario } o $null si el release no trae binarios win-x64.
# whisper.cpp publica "whisper-bin-x64.zip" (CPU) y
# "whisper-bin-win-cuda-<ver>-x64.zip" (CUDA, con las DLLs de cublas adentro).
function Get-Plan {
    param($Release, [bool]$ConGpu)

    if ($ConGpu) {
        $cuda = @($Release.assets | Where-Object { $_.name -match '^whisper-bin-win-cuda-[0-9.]+-x64\.zip$' })
        # 12.x primero: anda con mas drivers NVIDIA que 11.8/13.x.
        $ordenados = @($cuda | Where-Object { $_.name -match '-cuda-12\.' }) +
            @($cuda | Where-Object { $_.name -notmatch '-cuda-12\.' })
        if ($ordenados.Count -gt 0) {
            return @{ Variante = "cuda"; Binario = $ordenados[0] }
        }
    }

    $cpu = @($Release.assets | Where-Object { $_.name -eq "whisper-bin-x64.zip" })
    if ($cpu.Count -gt 0) {
        return @{ Variante = "cpu"; Binario = $cpu[0] }
    }
    return $null
}

# La API de GitHub publica el sha256 de cada asset (contenido verificado por
# GitHub). Cuando esta presente se comprueba antes de descomprimir nada.
function Get-AssetSha256 {
    param($Asset)
    if (-not $Asset.digest) { return $null }
    $m = [regex]::Match([string]$Asset.digest, '^sha256:([0-9a-fA-F]{64})$')
    if (-not $m.Success) { return $null }
    return $m.Groups[1].Value.ToLowerInvariant()
}

function Save-Asset {
    param($Asset, [string]$Ruta)
    $mb = [math]::Round(([double]$Asset.size / 1MB), 1)
    Write-Host "    bajando $($Asset.name) ($mb MB)..."
    try {
        Invoke-WebRequest -Uri $Asset.browser_download_url -OutFile $Ruta -UseBasicParsing -TimeoutSec 1800
    } catch {
        Fail ("no se pudo bajar $($Asset.name): $($_.Exception.Message)") `
            "revisa la conexion o el proxy; si el asset ya no existe, proba con -Tag <otro tag>"
    }
    if (-not (Test-Path $Ruta) -or (Get-Item $Ruta).Length -le 0) {
        Fail "la descarga de $($Asset.name) quedo vacia" "volve a intentarlo; si persiste, proba -Tag <otro tag>"
    }
    $esperado = Get-AssetSha256 $Asset
    if (-not $esperado) {
        Write-Host "    AVISO: el release no publica sha256 para $($Asset.name); sin verificar" -ForegroundColor Yellow
        return
    }
    $real = (Get-FileHash -Algorithm SHA256 -LiteralPath $Ruta).Hash.ToLowerInvariant()
    if ($real -ne $esperado) {
        Remove-Item -LiteralPath $Ruta -Force -ErrorAction SilentlyContinue
        Fail "sha256 no coincide para $($Asset.name) (esperado $esperado, obtenido $real)" `
            "reintenta la descarga; si persiste, no confies en ese release"
    }
}

function Expand-Zip {
    param([string]$Archivo, [string]$Carpeta)
    try {
        Expand-Archive -LiteralPath $Archivo -DestinationPath $Carpeta -Force
    } catch {
        Fail ("no pude descomprimir $Archivo : $($_.Exception.Message)") `
            "borra $Carpeta y volve a intentarlo con -Force"
    }
}

# Hugging Face publica el sha256 (lfs.oid) del modelo en su API. Igual que con
# GitHub, si esta disponible se comprueba antes de renombrar el .part.
function Get-ModelSha256 {
    try {
        $respuesta = Invoke-RestMethod -Uri "https://huggingface.co/api/models/ggerganov/whisper.cpp/tree/main" `
            -UserAgent "daimon-install-whisper" -TimeoutSec 60
    } catch {
        return $null
    }
    $entrada = @($respuesta) | Where-Object { $_.path -eq "ggml-base.bin" } | Select-Object -First 1
    if (-not $entrada -or -not $entrada.lfs -or -not $entrada.lfs.oid) { return $null }
    return ([string]$entrada.lfs.oid).ToLowerInvariant()
}

# El modelo es la otra mitad del oido: sin ggml-base.bin whisper-server
# arranca y falla al cargar. Se baja a un .part y se renombra al final para no
# dejar un modelo truncado con el nombre bueno.
function Ensure-Model {
    if (Test-Path $Modelo) {
        $tamanoMb = [math]::Round((Get-Item $Modelo).Length / 1MB, 1)
        if ((Get-Item $Modelo).Length -ge 50MB) {
            Write-Host "==> Modelo ya presente: $Modelo ($tamanoMb MB)"
            return
        }
        Write-Host "AVISO: $Modelo parece incompleto ($tamanoMb MB); lo vuelvo a bajar." -ForegroundColor Yellow
    }
    $parcial = "$Modelo.part"
    Write-Host "==> Bajando ggml-base.bin desde Hugging Face..."
    try {
        Invoke-WebRequest -Uri $ModeloUrl -OutFile $parcial -UseBasicParsing -TimeoutSec 1800
    } catch {
        Remove-Item -Path $parcial -Force -ErrorAction SilentlyContinue
        Fail ("no se pudo bajar el modelo: $($_.Exception.Message)") `
            "revisa la conexion a huggingface.co y reintenta; el binario ya quedo instalado"
    }
    if (-not (Test-Path $parcial) -or (Get-Item $parcial).Length -lt 50MB) {
        Remove-Item -Path $parcial -Force -ErrorAction SilentlyContinue
        Fail "el modelo bajado esta incompleto (menos de 50 MB)" `
            "borra $Modelo y reintenta; si persiste, baja $ModeloUrl a mano"
    }
    $esperado = Get-ModelSha256
    if (-not $esperado) {
        Write-Host "    AVISO: la API de Hugging Face no publica sha256; sin verificar" -ForegroundColor Yellow
    } else {
        $real = (Get-FileHash -Algorithm SHA256 -LiteralPath $parcial).Hash.ToLowerInvariant()
        if ($real -ne $esperado) {
            Remove-Item -Path $parcial -Force -ErrorAction SilentlyContinue
            Fail "sha256 no coincide para ggml-base.bin (esperado $esperado, obtenido $real)" `
                "vuelve a intentarlo; si persiste, no confies en la descarga"
        }
    }
    Move-Item -Path $parcial -Destination $Modelo -Force
    $tamanoMb = [math]::Round((Get-Item $Modelo).Length / 1MB, 1)
    Write-Host "    modelo listo: $Modelo ($tamanoMb MB)"
}

Write-Host "==> whisper.cpp para Windows x64"
if ($Tag -eq "latest") {
    Write-Host "    tag: latest (se resuelve contra la API; hay tags solo-fuente sin assets)"
} else {
    Write-Host "    tag: $Tag"
}
Write-Host "    destino: $ReleaseDir"

$conGpu = Test-NvidiaGpu
if ($conGpu) {
    Write-Host "==> GPU NVIDIA detectada con nvidia-smi: variante CUDA si el release la publica"
} else {
    Write-Host "==> nvidia-smi no ve una GPU NVIDIA: variante CPU"
}

if ($Tag -eq "latest") {
    Write-Host "==> Resolviendo el ultimo release con binarios de Windows x64..."
    $releases = @(Get-Json "$ApiBase/releases?per_page=40")
    $plan = $null
    $tagResuelto = ""
    foreach ($release in $releases) {
        # Los builds bXXXX se publican como prerelease: es el canal normal de
        # binarios. Solo se descartan los drafts (sin assets publicados).
        if ($release.draft) { continue }
        $candidato = Get-Plan $release $conGpu
        if ($candidato) {
            $plan = $candidato
            $tagResuelto = [string]$release.tag_name
            break
        }
    }
    if (-not $plan) {
        Fail "ningun release reciente trae binarios whisper-*-win-x64" `
            "pasa un tag explicito con -Tag <tag> (mira https://github.com/$Repositorio/releases)"
    }
} else {
    $tagResuelto = $Tag
    $release = Get-Json "$ApiBase/releases/tags/$Tag"
    $plan = Get-Plan $release $conGpu
    if (-not $plan) {
        $nombres = @($release.assets | ForEach-Object { $_.name })
        Fail "el tag $Tag no tiene binarios de Windows x64" `
            ("assets del release: " + (($nombres -join ", ") -replace "^$", "(ninguno)"))
    }
}

if ($conGpu -and $plan.Variante -eq "cpu") {
    Write-Host "AVISO: ese release no publica CUDA x64; se instala CPU (mas lento)." -ForegroundColor Yellow
}
Write-Host "==> Release: $tagResuelto (variante $($plan.Variante))"

$versionInstalada = ""
if (Test-Path $Marcador) {
    $info = $null
    try { $info = Get-Content -Path $Marcador -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $info = $null }
    if ($info) { $versionInstalada = [string]$info.tag }
}

if (-not $Force -and (Test-Path $Exe) -and $versionInstalada -eq $tagResuelto) {
    Write-Host ""
    Write-Host "==> whisper.cpp $tagResuelto ya esta instalado: no bajo el zip."
    Write-Host "    (para reinstalar igual: -Force)"
    Ensure-Model
    Write-Host ""
    Write-Host "    Arranca el stack con: pwsh scripts/daimon.ps1 up"
    exit 0
}

$temp = Join-Path ([System.IO.Path]::GetTempPath()) ("daimon-whisper-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $temp | Out-Null
try {
    $zip = Join-Path $temp $plan.Binario.name
    Save-Asset $plan.Binario $zip

    $extraido = Join-Path $temp "extraido"
    Expand-Zip $zip $extraido

    $encontrados = @(Get-ChildItem -Path $extraido -Filter "whisper-server.exe" -Recurse -File)
    if ($encontrados.Count -eq 0) {
        Fail "el zip $($plan.Binario.name) no trae whisper-server.exe" `
            "el asset cambio de formato en ese release: proba otro -Tag o avisa en el repo"
    }
    # El zip trae Release\...; se copia la carpeta del exe tal cual para que las
    # DLLs queden al lado. Si un release futuro lo publica plano, tambien anda.
    $origen = $encontrados[0].Directory.FullName

    if (Test-Path $ReleaseDir) { Remove-Item -Path $ReleaseDir -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $ReleaseDir | Out-Null
    Copy-Item -Path (Join-Path $origen "*") -Destination $ReleaseDir -Recurse -Force

    $info = @{
        tag       = $tagResuelto
        variante  = $plan.Variante
        instalado = (Get-Date).ToString("s")
    }
    $info | ConvertTo-Json | Set-Content -Path $Marcador -Encoding UTF8
} finally {
    Remove-Item -Path $temp -Recurse -Force -ErrorAction SilentlyContinue
}

if (-not (Test-Path $Exe)) {
    Fail "despues de copiar no existe $Exe" "reintenta con -Force; si persiste, avisa en el repo"
}

Write-Host ""
Write-Host "==> Instalado en $ReleaseDir"
Write-Host "    Variante: $($plan.Variante)"
Write-Host "    Binario:  $Exe"

Ensure-Model

Write-Host ""
Write-Host "    El orquestador lo encuentra ahi solo (no hace falta tocar el PATH)."
Write-Host "    Arranca el stack con: pwsh scripts/daimon.ps1 up"
