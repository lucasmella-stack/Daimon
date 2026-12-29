#!/usr/bin/env pwsh
# El núcleo local de Daimon: Gemma E2B (daimon-charla), GLM-OCR (daimon-ocr) y Qwen3-VL (daimon-vista) en el PROCESADOR,
# detrás de un llama-server en modo enrutador. Es el par de scripts/start-nucleo.sh (ver ahí el
# porqué y lo medido) y sólo se arranca con DAIMON_LOCAL_NUCLEO=1.

$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot

# Igual que el bash: el perfil .daimon-runtime/nucleo.env se aplica antes de leer las variables.
$config = $env:DAIMON_NUCLEO_CONFIG
if (-not $config) { $config = Join-Path $repo ".daimon-runtime/nucleo.env" }
if (Test-Path $config) {
    foreach ($linea in @(Get-Content -Path $config -Encoding UTF8 -ErrorAction SilentlyContinue)) {
        if ($linea -match '^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(.*?)[ \t]*$') {
            $clave = $matches[1]
            $valor = $matches[2]
            if ($valor.Length -ge 2) {
                $primero = $valor.Substring(0, 1)
                $ultimo = $valor.Substring($valor.Length - 1, 1)
                if (($primero -eq '"' -and $ultimo -eq '"') -or ($primero -eq "'" -and $ultimo -eq "'")) {
                    $valor = $valor.Substring(1, $valor.Length - 2)
                }
            }
            $valor = $valor.Replace('${HOME}', $HOME)
            $valor = $valor.Replace('$HOME', $HOME)
            # El entorno manda sobre el archivo, igual que el bash y el lanzador.
            if (-not [Environment]::GetEnvironmentVariable($clave)) { Set-Item -Path ("Env:" + $clave) -Value $valor }
        }
    }
}

function Get-Valor {
    param([string]$Nombre, [string]$Defecto)
    $valor = [Environment]::GetEnvironmentVariable($Nombre)
    if ($valor) { return $valor }
    return $Defecto
}

$modelDir = Join-Path (Get-Valor "DAIMON_MODEL_DIR" (Join-Path $HOME "models/daimon")) "nucleo"
$port = Get-Valor "DAIMON_NUCLEO_PORT" "8005"
$threads = Get-Valor "DAIMON_NUCLEO_THREADS" "3"
$charlaThreads = Get-Valor "DAIMON_CHARLA_THREADS" "6"
$charlaCtx = Get-Valor "DAIMON_CHARLA_CTX" "8192"
$ocrTokens = Get-Valor "DAIMON_OCR_IMAGE_TOKENS" "512"
$vistaTokens = Get-Valor "DAIMON_VISTA_IMAGE_TOKENS" "256"
# Capas de la charla en la placa (0 = procesador). Con 99 lee ~3× (21/11), igual que en start-nucleo.sh.
$charlaGpuLayers = Get-Valor "DAIMON_CHARLA_GPU_LAYERS" "0"
$charlaDevice = Get-Valor "DAIMON_CHARLA_DEVICE" "CUDA0"
if ($charlaGpuLayers -notmatch '^[0-9]+$') {
    Write-Host ("ERROR: CHARLA_GPU_LAYERS tiene que ser un entero (0 = procesador), no «" + $charlaGpuLayers + "».")
    exit 1
}
foreach ($par in @(@("PORT", $port), @("THREADS", $threads), @("CHARLA_THREADS", $charlaThreads), @("CHARLA_CTX", $charlaCtx),
                   @("OCR_TOKENS", $ocrTokens), @("VISTA_TOKENS", $vistaTokens))) {
    if ($par[1] -notmatch '^[1-9][0-9]*$') {
        Write-Host ("ERROR: " + $par[0] + " tiene que ser un entero positivo, no «" + $par[1] + "».")
        exit 1
    }
}

$bin = Get-Valor "DAIMON_NUCLEO_BIN" ""
if (-not $bin) {
    $cmd = Get-Command "llama-server" -ErrorAction SilentlyContinue
    if ($cmd) { $bin = $cmd.Source }
}
if (-not $bin -or -not (Test-Path $bin)) {
    Write-Host "ERROR: no encontré llama-server (seteá DAIMON_NUCLEO_BIN)."
    exit 1
}

# Quien levanta OTRO núcleo al lado apunta su archivo a otro lado (igual que start-nucleo.sh). El
# nombre no cambia: por él lo reconoce el lanzador (Get-PatternOf nucleo).
$preset = $env:DAIMON_NUCLEO_PRESET
if (-not $preset) { $preset = Join-Path (Join-Path $repo ".daimon-runtime") "nucleo-models.ini" }
if ((Split-Path -Leaf $preset) -ne "nucleo-models.ini") {
    Write-Host "ERROR: DAIMON_NUCLEO_PRESET tiene que llamarse nucleo-models.ini, no «$(Split-Path -Leaf $preset)»."
    exit 1
}
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $preset) | Out-Null
$lineas = @(
    "; Escrito por scripts/start-nucleo.ps1: no editar a mano (se pisa en cada arranque).",
    "version = 1",
    "",
    "[*]",
    "jinja = true",
    "parallel = 1",
    "device = none",
    "load-on-startup = true",
    "poll = 0"
)
$vision = @("c = 4096", "threads = $threads", "prio = -1", "no-mmproj-offload = true", "image-min-tokens = 64")
$servidos = @()
foreach ($m in @(
    @{ Alias = "daimon-charla"; Gguf = (Get-Valor "DAIMON_CHARLA_GGUF" (Join-Path $modelDir "gemma-4-E2B_q4_0-it.gguf")); Mmproj = "";
       Extra = @("c = $charlaCtx", "threads = $charlaThreads", "reasoning-budget = 0", 'chat-template-kwargs = {"enable_thinking":false}') +
               $(if ([int]$charlaGpuLayers -gt 0) { @("device = $charlaDevice", "n-gpu-layers = $charlaGpuLayers", "flash-attn = on") } else { @() }) },
    @{ Alias = "daimon-ocr"; Gguf = (Get-Valor "DAIMON_OCR_GGUF" (Join-Path $modelDir "GLM-OCR-Q8_0.gguf"));
       Mmproj = (Get-Valor "DAIMON_OCR_MMPROJ" (Join-Path $modelDir "mmproj-GLM-OCR-Q8_0.gguf")); Extra = ($vision + @("image-max-tokens = $ocrTokens")) },
    @{ Alias = "daimon-vista"; Gguf = (Get-Valor "DAIMON_VISTA_GGUF" (Join-Path $modelDir "Qwen3VL-2B-Instruct-Q4_K_M.gguf"));
       Mmproj = (Get-Valor "DAIMON_VISTA_MMPROJ" (Join-Path $modelDir "mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf")); Extra = ($vision + @("image-max-tokens = $vistaTokens")) }
)) {
    if (-not (Test-Path $m.Gguf) -or ($m.Mmproj -and -not (Test-Path $m.Mmproj))) {
        Write-Host ("AVISO: " + $m.Alias + " no está instalado (" + $m.Gguf + "): se sirve sin él.")
        continue
    }
    $lineas += @("", ("[" + $m.Alias + "]"), ("model = " + $m.Gguf))
    if ($m.Mmproj) { $lineas += ("mmproj = " + $m.Mmproj) }
    $lineas += $m.Extra
    $servidos += $m.Alias
}
if ($servidos.Count -eq 0) {
    Write-Host ("ERROR: el núcleo local no está instalado (faltan Gemma E2B, GLM-OCR y Qwen3-VL en " + $modelDir + ").")
    exit 1
}
Set-Content -Path $preset -Value $lineas -Encoding UTF8

Write-Host ("==> núcleo local en 127.0.0.1:" + $port + " (procesador)")
Write-Host ("    modelos: " + ($servidos -join " "))
# `--host` primero, igual que el bash: así el patrón del `llm` no matchea el enrutador.
$argumentos = @("--host", "127.0.0.1", "--port", $port, "--models-preset", $preset, "--models-max", "3")
& $bin @argumentos
exit $LASTEXITCODE
