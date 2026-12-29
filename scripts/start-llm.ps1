#!/usr/bin/env pwsh
# Levanta llama-server con el modelo de producción de Daimon en :8000.
# Es el par de scripts/start-llm.sh y pasa EXACTAMENTE los mismos flags:
# API OpenAI-compatible, el host la consume directo, sin intermediarios.
#
# Receta validada (medida con gpt-oss, portada a Qwen3-VL y desde el 16/10 con Gemma 4 E4B):
#   --parallel 2      dos charlas a la vez (el chat y el Observador o un bot)
#   --kv-unified      un solo KV para los dos slots: lo medido el 4→5/11 corre así
#   --slot-save-path  donde llama-server guarda slots si se le pide (NUNCA un tmpfs: es RAM)
#   -ctk/-ctv q8_0    cache cuantizado; ocupa ~4x menos
#
# Prerrequisitos:
#   llama-server instalado  → scripts/install-llama.sh
#   el GGUF del modelo      → ver DAIMON_LLM_GGUF abajo
#
# Variables de entorno:
#   DAIMON_LLM_PORT     Puerto (default: 8000)
#   DAIMON_MODEL_DIR    Directorio de los GGUF (default: ~/models/daimon)
#   DAIMON_LLM_GGUF     GGUF a servir (default: gemma-4-E4B-it-Q4_0.gguf)
#   DAIMON_LLM_MMPROJ   Proyector multimodal; si falta, se sirve sin visión
#   DAIMON_LLM_ALIAS    Alias OpenAI expuesto (default: gemma4-e4b)
#   DAIMON_SLOT_PATH    Dir de --slot-save-path (default: <MODEL_DIR>/slots_gemma4-e4b)
#   DAIMON_CTX          Ventana de contexto (default: 16384)
#   DAIMON_THREADS      Hilos CPU (default: 10)
#   DAIMON_GPU_LAYERS   Capas en GPU; sin setear, llama-server decide
#   DAIMON_N_CPU_MOE    Nº de capas MoE que se fuerzan a CPU (--n-cpu-moe N)
#   DAIMON_IMAGE_MIN_TOKENS  Piso de tokens visuales por imagen (default: 256)
#   DAIMON_IMAGE_MAX_TOKENS  Techo de tokens visuales por imagen (default: 256)
#   DAIMON_UBATCH       Tokens por tanda (--ubatch-size, default: 512).
#                       Con él seteado, ninguna imagen pasa de ese tamaño (ver abajo).
#
# Los fine-tunes propios (daimon-x, daimon-r) NO se sirven acá: están archivados
# en Hugging Face y su LoRA no encaja en este backbone.

$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot

# `.daimon-runtime/local-model.env` es un archivo runtime no versionado,
# escrito por este mismo repo/usuario: se aplica directo (igual que el `source`
# del bash) para que DAIMON_LLAMA_BIN y compañía estén elegidos sin anteponer
# variables a mano en cada arranque.
$modelConfig = $env:DAIMON_LOCAL_MODEL_CONFIG
if (-not $modelConfig) { $modelConfig = Join-Path $repo ".daimon-runtime/local-model.env" }
if (Test-Path $modelConfig) {
    foreach ($linea in @(Get-Content -Path $modelConfig -Encoding UTF8 -ErrorAction SilentlyContinue)) {
        if ($linea -match '^[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(.*?)[ \t]*$') {
            $clave = $matches[1]
            $valor = $matches[2]
            if ($valor.Length -ge 2) {
                $primero = $valor.Substring(0, 1)
                $ultimo = $valor.Substring($valor.Length - 1, 1)
                if (($primero -eq '"' -and $ultimo -eq '"') -or ($primero -eq "'" -and $ultimo -eq "'")) {
                    $valor = $valor.Substring(1, $valor.Length - 2)
                }
            }
            # El bash sourcea este archivo, así que un "$HOME/..." entre
            # comillas se expande. Sin esto, Windows buscaría un directorio
            # literal llamado `$HOME`.
            $valor = $valor.Replace('${HOME}', $HOME)
            $valor = $valor.Replace('$HOME', $HOME)
            Set-Item -Path ("Env:" + $clave) -Value $valor
        }
    }
}

# Mismo criterio que `${VAR:-default}`: una variable vacía vale como no puesta.
function Get-Valor {
    param([string]$Nombre, [string]$Defecto)
    $valor = [Environment]::GetEnvironmentVariable($Nombre)
    if ($valor) { return $valor }
    return $Defecto
}

$port = [int](Get-Valor "DAIMON_LLM_PORT" "8000")
$modelDir = Get-Valor "DAIMON_MODEL_DIR" (Join-Path $HOME "models/daimon")
$gguf = Get-Valor "DAIMON_LLM_GGUF" (Join-Path $modelDir "gemma-4-E4B-it-Q4_0.gguf")
$mmproj = Get-Valor "DAIMON_LLM_MMPROJ" (Join-Path $modelDir "mmproj-gemma-4-E4B-it-Q8_0.gguf")
$alias = Get-Valor "DAIMON_LLM_ALIAS" "gemma4-e4b"
$nCtx = Get-Valor "DAIMON_CTX" "16384"
$nThreads = Get-Valor "DAIMON_THREADS" "10"

# Igual que start-llm.sh: --slot-save-path sale de DAIMON_SLOT_PATH o de la carpeta de
# modelos. La variable de los estados nativos ya no cuenta: se sacaron el 5/11.
$slotPath = Get-Valor "DAIMON_SLOT_PATH" (Join-Path $modelDir "slots_gemma4-e4b")

# Presupuesto visual: 256 tokens por imagen, la mitad de la tanda de 512 (medido con
# Gemma 4 E4B el 4/11; ver start-llm.sh). El perfil de Qwen3-VL fija a mano 1024..2048.
$imageMin = Get-Valor "DAIMON_IMAGE_MIN_TOKENS" "256"
$imageMax = Get-Valor "DAIMON_IMAGE_MAX_TOKENS" "256"

# Una imagen tiene que entrar ENTERA en una tanda en los modelos que la leen con
# atención no causal (Gemma 4): si no, llama-server se cae con GGML_ASSERT
# "non-causal attention requires n_ubatch >= n_tokens" (29/10, ver start-llm.sh).
$ubatch = Get-Valor "DAIMON_UBATCH" "512"
# Igual que start-llm.sh: el techo por imagen se pasa con fotos no cuadradas (4/11), así que
# queda en la mitad de la tanda.
if ($ubatch) {
    $imageCap = [int][math]::Floor([int]$ubatch / 2)
    if ([int]$imageMax -gt $imageCap) {
        Write-Host "AVISO: una imagen tiene que entrar en una tanda con margen: techo de imagen $imageMax -> $imageCap tokens (la mitad de DAIMON_UBATCH=$ubatch)."
        $imageMax = $imageCap
    }
    if ([int]$imageMin -gt [int]$imageMax) { $imageMin = $imageMax }
}

# El binario puede no estar en el PATH: compilado a mano vive en el build de
# llama.cpp. Se busca en los lugares conocidos antes de rendirse, con y sin
# .exe (Windows / Linux).
$llamaBin = $env:DAIMON_LLAMA_BIN
if (-not $llamaBin) {
    $cmd = Get-Command llama-server -ErrorAction SilentlyContinue
    if ($cmd) { $llamaBin = $cmd.Source }
}
if (-not $llamaBin) {
    $candidatos = @(
        (Join-Path $HOME ".local/src/llama.cpp/build/bin/llama-server.exe"),
        (Join-Path $HOME ".local/src/llama.cpp/build/bin/llama-server"),
        (Join-Path $HOME "llama.cpp/build/bin/llama-server.exe"),
        (Join-Path $HOME "llama.cpp/build/bin/llama-server"),
        "/usr/local/bin/llama-server"
    )
    foreach ($candidato in $candidatos) {
        if (Test-Path $candidato) { $llamaBin = $candidato; break }
    }
}
if (-not $llamaBin) {
    Write-Host "ERROR: llama-server no encontrado."
    Write-Host "  Buscado en: PATH, ~/.local/src/llama.cpp/build/bin, ~/llama.cpp/build/bin, /usr/local/bin"
    Write-Host "  Instalá con: scripts/install-llama.sh  (o seteá DAIMON_LLAMA_BIN)"
    exit 1
}

# DAIMON_CPU_MOE (--cpu-moe: TODOS los expertos a CPU) y DAIMON_N_CPU_MOE
# (--n-cpu-moe N: sólo N capas) son flags de colocación mutuamente excluyentes
# en llama-server. Pasar ambas deja que el binario decida en silencio cuál gana;
# se aborta acá con un mensaje claro.
$cpuMoe = Get-Valor "DAIMON_CPU_MOE" "0"
$nCpuMoe = [Environment]::GetEnvironmentVariable("DAIMON_N_CPU_MOE")
if ($cpuMoe -eq "1" -and $nCpuMoe) {
    Write-Host "ERROR: DAIMON_CPU_MOE=1 y DAIMON_N_CPU_MOE están seteadas juntas (flags de colocación en conflicto)."
    Write-Host "  Usá una sola: DAIMON_CPU_MOE=1 (--cpu-moe, todos los expertos a CPU) o DAIMON_N_CPU_MOE=N (--n-cpu-moe N)."
    exit 1
}

if (-not (Test-Path $gguf)) {
    Write-Host "ERROR: no existe el GGUF: $gguf"
    Write-Host "  Seteá DAIMON_LLM_GGUF, o bajá el modelo a $modelDir"
    exit 1
}

# El slot-save-path en tmpfs se pierde al reiniciar Y compite por RAM con el
# modelo. Los estados pesan cientos de MB cada uno: tiene que ser disco real.
if ($slotPath -match '^(/tmp/|/dev/shm/)') {
    Write-Host "ERROR: DAIMON_SLOT_PATH apunta a tmpfs (RAM): $slotPath"
    Write-Host "  Los estados nativos necesitan disco real."
    exit 1
}
if (-not (Test-Path $slotPath)) { New-Item -ItemType Directory -Force -Path $slotPath | Out-Null }

$argumentos = @(
    "--model", $gguf,
    "--host", "127.0.0.1",
    "--port", [string]$port,
    "--ctx-size", $nCtx,
    "--threads", $nThreads,
    "--alias", $alias,
    "--parallel", "2",
    "--slot-save-path", $slotPath,
    "-ctk", "q8_0", "-ctv", "q8_0", "-fa", "on", "--kv-unified"
)

# Visión: sin el proyector el modelo sirve igual, sólo que ciego. Se avisa, salvo que el
# perfil diga que el modelo es sólo texto (`none`), igual que start-llm.sh.
if ($mmproj -ceq "none") {
    $mmproj = $null
    Write-Host "    sin visión: el modelo es sólo texto (DAIMON_LLM_MMPROJ=none)."
} elseif (Test-Path $mmproj) {
    $argumentos += @(
        "--mmproj", $mmproj,
        "--image-min-tokens", $imageMin,
        "--image-max-tokens", $imageMax
    )
} else {
    Write-Host "AVISO: sin mmproj en $mmproj — se sirve SIN visión."
}

if ($ubatch) { $argumentos += @("--ubatch-size", $ubatch) }
if ($env:DAIMON_GPU_LAYERS) { $argumentos += @("--n-gpu-layers", $env:DAIMON_GPU_LAYERS) }
if ($env:DAIMON_LLM_DEVICE) { $argumentos += @("--device", $env:DAIMON_LLM_DEVICE) }
if ($cpuMoe -eq "1") { $argumentos += @("--cpu-moe") }
if ($nCpuMoe) { $argumentos += @("--n-cpu-moe", $nCpuMoe) }
if ((Get-Valor "DAIMON_MMPROJ_OFFLOAD" "1") -eq "0") { $argumentos += @("--no-mmproj-offload") }
if ((Get-Valor "DAIMON_LLM_FIT" "on") -eq "off") { $argumentos += @("--fit", "off") }

if ($env:DAIMON_LORA_GGUF) {
    if (-not (Test-Path $env:DAIMON_LORA_GGUF)) {
        Write-Host "ERROR: LoRA GGUF no encontrado: $env:DAIMON_LORA_GGUF"
        exit 1
    }
    $argumentos += @("--lora", $env:DAIMON_LORA_GGUF)
}

# Speculation is opt-in; el draft tiene que ser el MISMO modelo objetivo.
if ($env:DAIMON_DRAFT_GGUF) {
    if (-not (Test-Path $env:DAIMON_DRAFT_GGUF)) {
        Write-Host "ERROR: draft GGUF no encontrado: $env:DAIMON_DRAFT_GGUF"
        exit 1
    }
    $argumentos += @(
        "--model-draft", $env:DAIMON_DRAFT_GGUF,
        "--spec-type", (Get-Valor "DAIMON_DRAFT_TYPE" "draft-eagle3"),
        "--spec-draft-n-max", (Get-Valor "DAIMON_DRAFT_TOKENS" "2")
    )
    # Igual que start-llm.sh: la MTP corre dentro del mismo modelo, sin hilos propios.
    if ($env:DAIMON_DRAFT_THREADS) { $argumentos += @("--threads-draft", $env:DAIMON_DRAFT_THREADS) }
    if ($env:DAIMON_DRAFT_P_MIN) { $argumentos += @("--spec-draft-p-min", $env:DAIMON_DRAFT_P_MIN) }
} elseif ($env:DAIMON_DRAFT_TYPE) {
    # Igual que start-llm.sh: la MTP dentro del mismo GGUF (Mellum 2.1).
    $argumentos += @(
        "--spec-type", $env:DAIMON_DRAFT_TYPE,
        "--spec-draft-n-max", (Get-Valor "DAIMON_DRAFT_TOKENS" "2")
    )
    if ($env:DAIMON_DRAFT_P_MIN) { $argumentos += @("--spec-draft-p-min", $env:DAIMON_DRAFT_P_MIN) }
}

# Igual que start-llm.sh: el paso de los checkpoints de la ventana deslizante de Gemma.
if ($env:DAIMON_CHECKPOINT_MIN_STEP) { $argumentos += @("--checkpoint-min-step", $env:DAIMON_CHECKPOINT_MIN_STEP) }

# Igual que start-llm.sh: hilos que duermen (--poll) y prioridad baja (DAIMON_LLM_NICE), para que
# la charla del núcleo le gane el procesador a Mellum.
$poll = $env:DAIMON_LLM_POLL
if ($poll) {
    if ($poll -notmatch '^(0|[1-9][0-9]?|100)$') {
        Write-Host "ERROR: DAIMON_LLM_POLL tiene que ser un entero de 0 a 100, no «$poll»."
        exit 1
    }
    $argumentos += @("--poll", $poll)
}
$nice = Get-Valor "DAIMON_LLM_NICE" "0"
if ($nice -notmatch '^(0|[1-9]|1[0-9])$') {
    Write-Host "ERROR: DAIMON_LLM_NICE tiene que ser un entero de 0 a 19, no «$nice»."
    exit 1
}

# Igual que start-llm.sh: el razonamiento va apagado salvo DAIMON_LLM_THINKING=1; en modo
# `agente` queda callado por defecto pero con el presupuesto abierto, para que el agente de
# código lo prenda en su pedido.
$pensar = Get-Valor "DAIMON_LLM_THINKING" "0"
if ($pensar -cnotin @("0", "1", "agente")) {
    Write-Host "ERROR: DAIMON_LLM_THINKING tiene que ser 0, 1 o agente, no «$pensar»."
    exit 1
}
# La plantilla va por el entorno y no como argumento: PowerShell 5.1, el que trae Windows, le saca las comillas
# a lo que les pasa a los programas, y el motor salía con «parse error» en vez de arrancar.
if ($pensar -ceq "agente") {
    $argumentos += @("--reasoning-budget", "-1")
} elseif ($pensar -ne "1") {
    $argumentos += @("--reasoning-budget", "0")
}
if ($pensar -ne "1") { $env:LLAMA_ARG_CHAT_TEMPLATE_KWARGS = '{"enable_thinking":false}' }

Write-Host "==> llama-server en 127.0.0.1:${port}"
Write-Host "    binario: $llamaBin"
Write-Host "    modelo: $gguf"
Write-Host "    alias:  $alias   (el host debe pedir este mismo)"
Write-Host "    ctx:    $nCtx · threads: $nThreads · slots: 2"
if ($mmproj -and (Test-Path $mmproj)) {
    Write-Host "    visión: $imageMin..$imageMax tokens por imagen"
}
Write-Host "    states: $slotPath"
if ($nice -ne "0") {
    Write-Host "    prioridad: nice $nice"
    # Windows no tiene nice: la clase de prioridad del proceso, que hereda llama-server.
    try {
        $clase = "BelowNormal"
        if ([int]$nice -ge 15) { $clase = "Idle" }
        (Get-Process -Id $PID).PriorityClass = $clase
    } catch {
        Write-Host "    AVISO: no pude bajar la prioridad ($($_.Exception.Message))"
    }
}
Write-Host ""

& $llamaBin @argumentos
if ($null -eq $LASTEXITCODE) { exit 1 }
exit $LASTEXITCODE
