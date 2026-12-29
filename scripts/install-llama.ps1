#!/usr/bin/env pwsh
# Instala llama-server en Windows desde los releases OFICIALES de ggml-org/llama.cpp.
#
# Es el par de scripts/install-llama.sh y deja el binario donde lo buscan
# scripts/start-llm.ps1 y scripts/daimon.ps1:
#   $HOME\.local\src\llama.cpp\build\bin\llama-server.exe  (+ las DLLs al lado)
#
# Variante: si `nvidia-smi.exe` ve una GPU NVIDIA baja el zip CUDA y su
# cudart; si no, el zip CPU. El zip CUDA no trae cublas/cudart, por eso se baja
# tambien cudart-llama-bin-win-cuda-<ver>-x64.zip del MISMO release.
#
# Version: -Tag fija el release (por ejemplo -Tag b11753). Por defecto es
# "latest", igual que install-llama.sh, que tampoco fija una version: se
# resuelve contra la API y se elige el primer release que tenga binarios
# win-x64 (hay tags fuente sin assets). La que pide la app ($Fijada) se baja
# directo, sin la API y con sus huellas escritas aca.
#
# Idempotente: si esa version ya esta instalada no descarga nada. -Force
# reinstala. -Destination lo deja en otra carpeta: asi lo pide la app instalada,
# que guarda el motor junto a los modelos.
#
# Uso:
#   pwsh -NoProfile -File scripts/install-llama.ps1
#   pwsh -NoProfile -File scripts/install-llama.ps1 -Tag b11753
#   pwsh -NoProfile -File scripts/install-llama.ps1 -Force
#   pwsh -NoProfile -File scripts/install-llama.ps1 -Destination C:\motor   (lo que haya en esa carpeta se borra)
#
# Compatible con Windows PowerShell 5.1 y PowerShell 7.

param(
    [string]$Tag = "latest",
    [string]$Destination = "",
    [switch]$Force
)

$ErrorActionPreference = "Stop"
# Solo los modulos que usa: buscar un nvidia-smi que no esta los abria todos (ver daimon.ps1).
Import-Module Microsoft.PowerShell.Management, Microsoft.PowerShell.Utility, Microsoft.PowerShell.Archive
$PSModuleAutoLoadingPreference = "None"
# Windows PowerShell 5.1 arranca con TLS 1.0 y GitHub exige 1.2+.
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {
    # PowerShell 7 ya negocia solo; si el tipo no existe, no hay nada que hacer.
}
# La barra de progreso de Invoke-WebRequest en 5.1 frena las descargas grandes.
$ProgressPreference = "SilentlyContinue"

$Repositorio = "ggml-org/llama.cpp"
$ApiBase = "https://api.github.com/repos/$Repositorio"
# La version que usa Daimon. La API de GitHub contesta 60 preguntas por hora a cada conexion: en una oficina o con
# internet compartido decia "prohibido" y el modelo no se podia bajar.
$Fijada = @{
    tag_name = "b12721"
    assets   = @(
        @{ name = "llama-b12721-bin-win-cpu-x64.zip"; size = 25224867
           digest = "sha256:bef517fbed4bc174c9668bc153554726fc3094635af475bf57f2956fc8003046" }
        @{ name = "llama-b12721-bin-win-cuda-12.4-x64.zip"; size = 358622140
           digest = "sha256:04b27eeca21dd69a44e565210590a4b9130c2875611a7f783e2164001473ab53" }
        @{ name = "cudart-llama-bin-win-cuda-12.4-x64.zip"; size = 391443627
           digest = "sha256:8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6" }
    )
}
foreach ($asset in $Fijada.assets) {
    $asset.browser_download_url = "https://github.com/$Repositorio/releases/download/$($Fijada.tag_name)/$($asset.name)"
}
$Destino = Join-Path $HOME ".local/src/llama.cpp/build/bin"
if ($Destination) { $Destino = $Destination }
$Exe = Join-Path $Destino "llama-server.exe"
$Marcador = Join-Path $Destino ".daimon-version"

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
        $datos = Invoke-RestMethod -Uri $Url -Headers @{ "User-Agent" = "daimon-install-llama" } -TimeoutSec 60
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
    $ErrorActionPreference = "Continue"
    try {
        $salida = @(& $cmd.Source -L 2>$null)
        return (($salida -join "`n") -match "(?i)gpu")
    } catch {
        return $false
    }
}

# Devuelve la variante y los assets del release, o $null si no tiene binarios
# win-x64. Para CUDA exige que exista el cudart del MISMO release: sin esas
# DLLs el binario CUDA no arranca, y bajar un cudart de otra version es peor
# que caer a CPU con un aviso.
function Get-Plan {
    param($Release, [bool]$ConGpu)

    if ($ConGpu) {
        $cuda = @($Release.assets | Where-Object { $_.name -match '^llama-[^-]+-bin-win-cuda-[0-9.]+-x64\.zip$' })
        # 12.x primero: anda con mas drivers que 13.x y es lo que publica el release.
        $ordenados = @($cuda | Where-Object { $_.name -match '-cuda-12\.' }) +
            @($cuda | Where-Object { $_.name -notmatch '-cuda-12\.' })
        foreach ($binario in $ordenados) {
            if ($binario.name -match '-cuda-([0-9.]+)-x64\.zip$') {
                $version = $matches[1]
                $runtime = @($Release.assets | Where-Object {
                    $_.name -eq "cudart-llama-bin-win-cuda-$version-x64.zip"
                })
                if ($runtime.Count -gt 0) {
                    return @{
                        Variante = "cuda-$version"
                        Binario  = $binario
                        Runtime  = $runtime[0]
                    }
                }
            }
        }
    }

    $cpu = @($Release.assets | Where-Object { $_.name -match '^llama-[^-]+-bin-win-cpu-x64\.zip$' })
    if ($cpu.Count -gt 0) {
        return @{ Variante = "cpu"; Binario = $cpu[0]; Runtime = $null }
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

function Show-Version {
    param([string]$Binario)
    Write-Host ""
    Write-Host "==> $Binario --version"
    $ejecutado = $true
    # La version la escribe por la salida de errores, y con 'Stop' PowerShell 5.1 corta ahi.
    $ErrorActionPreference = "Continue"
    try {
        $salida = @(& $Binario --version 2>&1)
    } catch {
        # El .exe existe pero Windows no lo puede arrancar (por ejemplo, el
        # antivirus lo bloqueo o falta una DLL): sigue por el camino de error.
        # Primera linea nomas: el mensaje completo trae el codigo del script.
        $ejecutado = $false
        $salida = @("no se pudo ejecutar: " + (($_.Exception.Message -split "`n")[0]))
    }
    foreach ($linea in $salida) { Write-Host "    $linea" }
    $texto = ($salida -join "`n")
    # El codigo de salida de --version no es contrato estable entre builds;
    # la evidencia real es que haya impreso la version. Sin DLLs no imprime nada.
    if (-not $ejecutado -or $texto -notmatch "(?i)version|build") {
        Write-Host ""
        if ($ejecutado) {
            Write-Host "ERROR: llama-server no pudo imprimir su version (codigo $LASTEXITCODE)." -ForegroundColor Red
        } else {
            Write-Host "ERROR: Windows no pudo ejecutar llama-server.exe." -ForegroundColor Red
        }
        Write-Host "  -> suele faltar el Visual C++ Redistributable o el runtime CUDA." -ForegroundColor Yellow
        Write-Host "     Instala 'Microsoft Visual C++ Redistributable x64' y, si es CUDA," -ForegroundColor Yellow
        Write-Host "     un driver NVIDIA al dia; luego reintenta con -Force." -ForegroundColor Yellow
        return $false
    }
    return $true
}

Write-Host "==> llama.cpp para Windows x64"
if ($Tag -eq "latest") {
    Write-Host "    tag: latest (install-llama.sh tampoco fija una version: se resuelve contra la API)"
} else {
    Write-Host "    tag: $Tag"
}
Write-Host "    destino: $Destino"

$conGpu = Test-NvidiaGpu
if ($conGpu) {
    Write-Host "==> GPU NVIDIA detectada con nvidia-smi: variante CUDA"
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
        Fail "ningun release reciente trae binarios llama-*-win-x64" `
            "pasa un tag explicito con -Tag <tag> (mira https://github.com/$Repositorio/releases)"
    }
} else {
    $tagResuelto = $Tag
    $release = $Fijada
    if ($Tag -ne $Fijada.tag_name) { $release = Get-Json "$ApiBase/releases/tags/$Tag" }
    $plan = Get-Plan $release $conGpu
    if (-not $plan) {
        $nombres = @($release.assets | ForEach-Object { $_.name })
        Fail "el tag $Tag no tiene binarios de Windows x64" `
            ("assets del release: " + (($nombres -join ", ") -replace "^$", "(ninguno)"))
    }
}

if ($conGpu -and $plan.Variante -eq "cpu") {
    Write-Host "AVISO: ese release no publica CUDA x64 con cudart; se instala CPU (mas lento)." -ForegroundColor Yellow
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
    Write-Host "==> llama.cpp $tagResuelto ya esta instalado: no bajo nada."
    Write-Host "    (para reinstalar igual: -Force)"
    if (-not (Show-Version $Exe)) { exit 1 }
    Write-Host ""
    Write-Host "    Arranca el stack con: pwsh scripts/daimon.ps1 up"
    exit 0
}

$temp = Join-Path ([System.IO.Path]::GetTempPath()) ("daimon-llama-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $temp | Out-Null
try {
    $zip = Join-Path $temp $plan.Binario.name
    Save-Asset $plan.Binario $zip

    $extraido = Join-Path $temp "extraido"
    Expand-Zip $zip $extraido

    if ($plan.Runtime) {
        $zipRuntime = Join-Path $temp $plan.Runtime.name
        Save-Asset $plan.Runtime $zipRuntime
        Expand-Zip $zipRuntime $extraido
    }

    $encontrados = @(Get-ChildItem -Path $extraido -Filter "llama-server.exe" -Recurse -File)
    if ($encontrados.Count -eq 0) {
        Fail "el zip $($plan.Binario.name) no trae llama-server.exe" `
            "el asset cambio de formato en ese release: proba otro -Tag o avisa en el repo"
    }
    $origen = $encontrados[0].Directory.FullName

    # Recien ahora, con todo descargado y descomprimido, se toca el destino:
    # un fallo de red no deja una instalacion a medias.
    if (Test-Path $Destino) { Remove-Item -Path $Destino -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $Destino | Out-Null
    Copy-Item -Path (Join-Path $origen "*") -Destination $Destino -Recurse -Force

    $info = @{
        tag       = $tagResuelto
        variante  = $plan.Variante
        instalado = (Get-Date).ToString("s")
    }
    $info | ConvertTo-Json | Set-Content -Path $Marcador -Encoding UTF8
} finally {
    Remove-Item -Path $temp -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host ""
Write-Host "==> Instalado en $Destino"
if (-not (Show-Version $Exe)) { exit 1 }

Write-Host ""
Write-Host "    Variante: $($plan.Variante)"
Write-Host "    Binario:  $Exe"
if (-not $Destination) {
    Write-Host "    El lanzador lo encuentra ahi solo (no hace falta tocar el PATH)."
    Write-Host "    Arranca el stack con: pwsh scripts/daimon.ps1 up"
}
