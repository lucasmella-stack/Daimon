#!/usr/bin/env pwsh
# Daimon en Windows: levanta, para y revisa el stack completo. Es el par de
# scripts/daimon (bash) y se comporta igual a propósito: los mismos servicios,
# los mismos puertos, las mismas variables y la misma idempotencia. Si un
# servicio ya escucha en su puerto, NO se vuelve a arrancar: dos instancias
# peleando por el puerto dejan procesos zombis, y con XTTS son varios GB de RAM
# por instancia.
#
#   daimon.ps1 up          levanta lo que falte y deja la app servida
#   daimon.ps1 down        para todo
#   daimon.ps1 status      qué está vivo y por qué falta lo que falta
#   daimon.ps1 pids        qué procesos mataría `down` (auditoría)
#   daimon.ps1 logs [srv]  sigue los logs
#   daimon.ps1 restart
#   daimon.ps1 restart-one whisper|llm|nucleo
#   daimon.ps1 stop-one llm|nucleo
#
# Se corre desde el clon, sin instalar nada:
#   pwsh -NoProfile -File scripts/daimon.ps1 up
#
# Servicios: llama-server :8000 · embed :8091 · host-rs · host-python ·
#            RAG (MonkeyGrab) · voz :7869 · whisper :8001 · shell :5273
#            (NO el 5173: default de Vite; ver $SERVICE_PORTS).
# `embed` se inserta siempre justo antes de `rag` (es el embedder que MonkeyGrab
# consume), y `helper` sólo con DAIMON_LOCAL_TEAM=1, igual que el lanzador bash.
#
# Los puertos de los dos hosts NO se hardcodean: los elige setup-workbench.py
# entre 8180/8280/8380/8080 según cuál esté libre y los escribe en
# services/host/.env. Ver Get-PortOf.
#
# Compatible con Windows PowerShell 5.1 y PowerShell 7: nada de `??`, `?.` ni
# ternarios. En Linux corre igual (con limitaciones: sin taskkill no hay
# `down`, y Get-NetTCPConnection no existe, así que se cae a `netstat -ano`).

$ErrorActionPreference = "Stop"
# Con PowerShell 7 instalado, el 5.1 puede heredar los módulos del otro y no encontrar los suyos (`Get-FileHash`).
if ($PSVersionTable.PSEdition -eq "Desktop") { $env:PSModulePath = "$PSHOME\Modules;$env:PSModulePath" }
# Los módulos que usa, y ninguno más: por un programa que no está (`nvidia-smi`, `llama-server`) PowerShell abre todos
# los instalados, a ver si alguno trae ese comando. Donde nadie la usó nunca, eran 20 segundos en cada arranque.
Import-Module Microsoft.PowerShell.Management, Microsoft.PowerShell.Utility, NetTCPIP, CimCmdlets -ErrorAction SilentlyContinue
$PSModuleAutoLoadingPreference = "None"

$repo = Split-Path -Parent $PSScriptRoot
$run = $env:DAIMON_RUN_DIR
if (-not $run) { $run = Join-Path $repo ".daimon-runtime/run" }
if (-not (Test-Path $run)) { New-Item -ItemType Directory -Force -Path $run | Out-Null }

$envFile = Join-Path $repo "services/host/.env"
# La app instalada (scripts/paquete): trae su pantalla y su voz adentro, y no hay código que compilar.
$PAQUETE = Test-Path (Join-Path $repo "PAQUETE")
if ($PAQUETE) {
    # Al final del PATH: si la persona ya tiene git, se usa el suyo. Junto al oído están las bibliotecas de
    # Visual C++, que un Windows recién instalado no trae y el motor del modelo también necesita.
    $env:PATH = @($env:PATH, (Join-Path $repo "git/cmd"), (Join-Path $repo "tools/whisper/Release")) -join [IO.Path]::PathSeparator
}
# Sin esto, en Windows Python lee y escribe los archivos en la codificación vieja del sistema y no en UTF-8.
$env:PYTHONUTF8 = "1"
# Y sin esto se lee mal lo que contesta: una carpeta «María José» llegaba como «MarÃ­a JosÃ©».
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { Write-Verbose "sin consola" }

# Lo que contesta un programa, sin sus quejas. Con «Stop», PowerShell 5.1 corta a la primera línea que un programa
# escribe por la salida de errores, aunque esté tapada.
function Get-ProgramOutput {
    param([string]$Exe, [string[]]$Argumentos)
    $ErrorActionPreference = "Continue"
    return @(& $Exe @Argumentos 2>$null)
}

# Para relanzar los .ps1 de cada servicio con el mismo motor que nos invocó
# (powershell.exe en 5.1, pwsh en 7). Usar "pwsh" a secas rompería en una
# máquina donde sólo está Windows PowerShell.
$script:HostExe = $null
try { $script:HostExe = (Get-Process -Id $PID).Path } catch { $script:HostExe = $null }
if (-not $script:HostExe) {
    if (Get-Command pwsh -ErrorAction SilentlyContinue) {
        $script:HostExe = (Get-Command pwsh).Source
    } else {
        $script:HostExe = "powershell.exe"
    }
}

# ---------------------------------------------------------------------------
# Servicios y puertos
# ---------------------------------------------------------------------------
# Estas dos listas son el contrato con scripts/daimon. El test
# tests/test_daimon_ps1_parity.py las compara línea a línea con el bash: si una
# copia cambia sola, `status` miente (dice "caído" con el servicio vivo) y `up`
# arranca un segundo proceso que muere al chocar por el puerto.
$BASE_SERVICES = @("llm", "hostrs", "host", "rag", "voice", "whisper", "shell")
$TEAM_SERVICES = @("llm", "helper", "hostrs", "host", "rag", "voice", "whisper", "shell")

# embeddinggemma-2 es el ÚNICO embedder que Daimon arranca, y lo sirve el
# servicio `embed` en CPU. Tiene que estar arriba ANTES de que MonkeyGrab
# empiece a indexar o a preguntar: se inserta justo antes de `rag`, SIEMPRE.
$EMBED_SERVICE = "embed"

# La visión local (GLM-OCR y Qwen3-VL en el procesador, start-nucleo.ps1): opcional, con
# DAIMON_LOCAL_NUCLEO=1 va justo después de `llm`, igual que el bash.
$NUCLEO_SERVICE = "nucleo"

# Tabla de puertos. `Env` vacío = puerto fijo (como el `echo 8001` del bash);
# con `Env` = se lee esa variable del entorno o de services/host/.env.
# El test de paridad extrae esta tabla y la compara con port_of() del bash.
$SERVICE_PORTS = @(
    @{ Name = "llm"; Port = 8000; Env = "DAIMON_LLM_PORT" },
    @{ Name = "embed"; Port = 8091; Env = "DAIMON_EMBED_PORT" },
    @{ Name = "helper"; Port = 8002; Env = "DAIMON_HELPER_PORT" },
    @{ Name = "nucleo"; Port = 8005; Env = "DAIMON_NUCLEO_PORT" },
    @{ Name = "hostrs"; Port = 8180; Env = "DAIMON_HOST_PORT" },
    @{ Name = "host"; Port = 8082; Env = "DAIMON_HOST_PYTHON_PORT" },
    @{ Name = "rag"; Port = 5050; Env = "DAIMON_MONKEYGRAB_PORT" },
    @{ Name = "voice"; Port = 7869; Env = "DAIMON_VOICE_PORT" },
    @{ Name = "whisper"; Port = 8001; Env = "DAIMON_WHISPER_PORT" },
    # NO es el 5173: ese es el default de Vite, y este preview vive detachado
    # tras `up` — en el 5173 le robaba el puerto a cualquier otro proyecto Vite
    # de la máquina.
    @{ Name = "shell"; Port = 5273; Env = "DAIMON_SHELL_PORT" }
)

function Get-Label {
    param([string]$Svc)
    switch ($Svc) {
        "llm"     { if ((Resolve-LlmProvider) -eq "ollama") { return "Ollama" } else { return "llama-server" } }
        "embed"   { return "embeddings (embeddinggemma-2)" }
        "helper"  { return "Qwen auxiliar" }
        "nucleo"  { return "núcleo local (charla y visión)" }
        "hostrs"  { return "host-rs" }
        "host"    { return "host-python" }
        "rag"     { return "RAG (MonkeyGrab)" }
        "voice"   { return "voz (Daimon)" }
        "whisper" { return "oído (Whisper)" }
        "shell"   { return "app (shell)" }
    }
    return $Svc
}

# Lee el .env como DATOS, nunca como código. El bash usa sed por la misma
# razón: sourcear un archivo para sacar un número convierte cualquier línea en
# código del lanzador.
function Get-EnvFileValues {
    $valores = @{}
    if (-not (Test-Path $envFile)) { return $valores }
    foreach ($linea in @(Get-Content -Path $envFile -Encoding UTF8 -ErrorAction SilentlyContinue)) {
        if ($linea -match '^[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(.*)$') {
            $clave = $matches[1]
            $valor = $matches[2].Trim()
            if ($valor.Length -ge 2) {
                $primero = $valor.Substring(0, 1)
                $ultimo = $valor.Substring($valor.Length - 1, 1)
                if (($primero -eq '"' -and $ultimo -eq '"') -or ($primero -eq "'" -and $ultimo -eq "'")) {
                    $valor = $valor.Substring(1, $valor.Length - 2)
                }
            }
            $valores[$clave] = $valor
        }
    }
    return $valores
}

# El puerto que setup-workbench.py dejó escrito, o el default si aún no corrió.
# Sólo entra lo que ya era un número: una línea con otra cosa se ignora.
function Get-EnvPort {
    param([string]$Clave, [int]$Defecto)
    if (-not (Test-Path $envFile)) { return $Defecto }
    $patron = '^[ \t]*' + [regex]::Escape($Clave) + '[ \t]*=[ \t]*["'']?([0-9]{1,5})["'']?[ \t]*$'
    $valor = ""
    foreach ($linea in @(Get-Content -Path $envFile -Encoding UTF8 -ErrorAction SilentlyContinue)) {
        if ($linea -match $patron) { $valor = $matches[1] }
    }
    if ($valor) { return [int]$valor }
    return $Defecto
}

# Como Get-EnvPort, pero para strings (rutas, tokens): sin la restricción a
# dígitos. Se usa para DAIMON_MONKEYGRAB_ROOT antes de arrancar `rag`.
function Get-EnvValue {
    param([string]$Clave)
    return (Get-FileValue $envFile $Clave)
}

function Get-FileValue {
    param([string]$Archivo, [string]$Clave)
    if (-not (Test-Path $Archivo)) { return "" }
    $patron = '^[ \t]*' + [regex]::Escape($Clave) + '[ \t]*=[ \t]*["'']?([^"'']*)["'']?[ \t]*$'
    $valor = ""
    foreach ($linea in @(Get-Content -Path $Archivo -Encoding UTF8 -ErrorAction SilentlyContinue)) {
        if ($linea -match $patron) { $valor = $matches[1] }
    }
    return $valor
}

# Una clave con override explícito en el entorno del proceso, si no lo que dice
# el .env del host, si no el default. Mismo orden que scoped_env del bash.
function Get-ScopedEnv {
    param([string]$Clave, [string]$Defecto)
    $valor = [Environment]::GetEnvironmentVariable($Clave)
    if (-not $valor) { $valor = Get-EnvValue $Clave }
    if (-not $valor) { $valor = $Defecto }
    return $valor
}

function Get-PortOf {
    param([string]$Svc)
    foreach ($entrada in $SERVICE_PORTS) {
        if ($entrada.Name -eq $Svc) {
            if ($entrada.Env) {
                # Mismo orden que scoped_env del bash: entorno del proceso, después
                # el .env, después el default. Antes sólo miraba el .env, así que un
                # DAIMON_*_PORT exportado en la sesión no movía el puerto y `up`
                # arrancaba al lado de un stack ya configurado.
                $crudo = [Environment]::GetEnvironmentVariable($entrada.Env)
                if ($crudo -match '^[0-9]{1,5}$') { return [int]$crudo }
                return (Get-EnvPort $entrada.Env $entrada.Port)
            }
            return [int]$entrada.Port
        }
    }
    return 0
}

function Get-Services {
    $base = $BASE_SERVICES
    if ((Get-ScopedEnv "DAIMON_LOCAL_TEAM" "0") -eq "1") { $base = $TEAM_SERVICES }
    if ($PAQUETE) { $base = @($base | Where-Object { $_ -ne "shell" }) }
    $lista = @()
    foreach ($svc in $base) {
        if ($svc -eq "rag") { $lista += $EMBED_SERVICE }
        $lista += $svc
        # Igual que el bash: la visión local, opcional, justo después del modelo.
        if ($svc -eq "llm" -and (Get-ScopedEnv "DAIMON_LOCAL_NUCLEO" "0") -eq "1") { $lista += $NUCLEO_SERVICE }
    }
    # Selector compartido con el bash (DAIMON_SERVICES=a,b): lo usa el shim de
    # start-daimon-prod.ps1 para traducir sus viejos -Skip*. Sin selector, todo.
    $filtro = Get-ScopedEnv "DAIMON_SERVICES" ""
    if ($filtro) {
        $permitidos = @($filtro.Split(",") | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        $lista = @($lista | Where-Object { $permitidos -contains $_ })
    }
    return $lista
}

# Lo que tarda cada uno en abrir su puerto en el peor caso razonable. El modelo
# y XTTS cargan pesos; los hosts son inmediatos.
function Get-WaitSecs {
    param([string]$Svc)
    switch ($Svc) {
        "llm"     { return 300 }
        "voice"   { return 300 }
        "shell"   { return 90 }
        "host"    { return 60 }
        "whisper" { return 60 }
        "embed"   { return 60 }
    }
    return 30
}

# ---------------------------------------------------------------------------
# Perfil del RAG
# ---------------------------------------------------------------------------
# `standard` o `lite` (preset liviano de MonkeyGrab + generador 2B).
# DAIMON_RAG_PROFILE (entorno o .env) manda. Si no está —o trae otra cosa— se
# deduce de la VRAM LIBRE, no de la total: el modelo de chat arrancó antes y se
# quedó su parte. Con menos de DAIMON_RAG_MIN_FREE_MIB (6000 por defecto), o sin
# nvidia-smi/salida ilegible, → `lite`; con eso o más → `standard`. Cada arranque
# lo resuelve solo (el .env no se reescribe) y deja el motivo en
# $script:RagProfileReason, que `status` muestra al lado del perfil.
$script:RagProfileValue = ""
$script:RagProfileReason = ""

function Get-RagProfile {
    if ($script:RagProfileValue) { return $script:RagProfileValue }
    $explicito = Get-ScopedEnv "DAIMON_RAG_PROFILE" ""
    if ($explicito -eq "standard" -or $explicito -eq "lite") {
        $script:RagProfileValue = $explicito
        $script:RagProfileReason = "forzado por DAIMON_RAG_PROFILE"
        return $script:RagProfileValue
    }
    $nvidia = Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue
    if (-not $nvidia) { $nvidia = Get-Command nvidia-smi -ErrorAction SilentlyContinue }
    $vram = -1
    if ($nvidia) {
        try {
            $salida = @(Get-ProgramOutput $nvidia.Source @("--query-gpu=memory.free", "--format=csv,noheader,nounits"))
            if ($salida.Count -gt 0) {
                $digitos = ([string]$salida[0]) -replace '[^0-9]', ''
                if ($digitos) { $vram = [int]$digitos }
            }
        } catch {
            $vram = -1
        }
    }
    $minimo = [int](Get-ScopedEnv "DAIMON_RAG_MIN_FREE_MIB" "6000")
    if ($vram -lt 0) {
        $script:RagProfileValue = "lite"
        $script:RagProfileReason = "sin GPU NVIDIA"
    } elseif ($vram -lt $minimo) {
        $script:RagProfileValue = "lite"
        $script:RagProfileReason = "$vram MiB de VRAM libre"
    } else {
        $script:RagProfileValue = "standard"
        $script:RagProfileReason = "$vram MiB de VRAM libre"
    }
    return $script:RagProfileValue
}

# main de MonkeyGrab es el RAG completo; la variante de 4 GB vive en su rama
# `rag-lite`, en otro checkout. Cada uno tiene su pin: el host compara el commit
# que corre con el del perfil que arrancó, no con uno fijo.
function Get-RagPinPath {
    if ((Get-RagProfile) -eq "lite") {
        return (Join-Path $repo "services/host/monkeygrab-lite.pin")
    }
    return (Join-Path $repo "services/host/monkeygrab.pin")
}

# ---------------------------------------------------------------------------
# Configuración persistida (voz y oído)
# ---------------------------------------------------------------------------
# El modelo de Whisper elegido en Cerebro → Modelos (.daimon-runtime/whisper.env,
# escrito por el host). Si el entorno ya trae DAIMON_WHISPER_MODEL, el archivo
# no lo pisa. Default en Windows: tools/whisper/ggml-base.bin, la ruta que ya
# usaba scripts/start-daimon-prod.ps1; en la app instalada, el que baja la propia app.
function Resolve-WhisperModel {
    $modelo = $env:DAIMON_WHISPER_MODEL
    if (-not $modelo) {
        $config = $env:DAIMON_WHISPER_CONFIG
        if (-not $config) { $config = Join-Path $repo ".daimon-runtime/whisper.env" }
        if (Test-Path $config) {
            foreach ($linea in @(Get-Content -Path $config -Encoding UTF8 -ErrorAction SilentlyContinue)) {
                if ($linea -match '^[ \t]*DAIMON_WHISPER_MODEL[ \t]*=[ \t]*(.+?)[ \t]*$') {
                    $modelo = $matches[1].Trim('"').Trim("'")
                }
            }
        }
    }
    if (-not $modelo -and $PAQUETE) { $modelo = Join-Path $HOME "models/daimon/whisper/ggml-small.bin" }
    if (-not $modelo) { $modelo = Join-Path $repo "tools/whisper/ggml-base.bin" }
    return $modelo
}

function Resolve-WhisperBin {
    return (Get-ScopedEnv "DAIMON_WHISPER_BIN" (Join-Path $repo "tools/whisper/Release/whisper-server.exe"))
}

# El detector de voz (Silero), igual que resolve_whisper_vad del bash: sin él, Whisper convierte música,
# teclas y silencio en frases.
function Resolve-WhisperVad {
    $lugares = @(
        # La app instalada lo trae junto a su Whisper.
        (Join-Path (Split-Path -Parent (Resolve-WhisperBin)) "detector.bin"),
        (Join-Path $HOME "models/daimon/whisper/ggml-silero-v6.2.0.bin"),
        (Join-Path $HOME ".local/src/whisper.cpp/models/for-tests-silero-v6.2.0-ggml.bin")
    )
    if ($env:DAIMON_WHISPER_VAD_MODEL) { $lugares = @($env:DAIMON_WHISPER_VAD_MODEL) }
    foreach ($lugar in $lugares) { if (Test-Path $lugar) { return $lugar } }
    return ""
}

# Igual que resolve_voice_script del bash: el entorno manda; si no, lo
# persistido en .daimon-runtime/voice.env; si no, voice:serve. En Windows el
# arranque real usa scripts/.venv-voice (ver Start-One), pero `status` muestra
# el nombre del script elegido para que la elección quede a la vista.
# Igual que resolve_model_ctx del bash: la ventana del modelo local, de la misma
# fuente que start-llm.ps1 (.daimon-runtime/local-model.env, default 16384).
# El host la necesita para recortar la conversación del agente.
# El núcleo local (DAIMON_LOCAL_NUCLEO=1), igual que el bash: la charla es Gemma E2B en el
# procesador y la placa queda para Mellum, fijo, con el perfil de código (12/11/2026).
function Test-NucleoOn { return ((Get-ScopedEnv "DAIMON_LOCAL_NUCLEO" "0") -eq "1") }

function Get-CodeModelConfig {
    return (Get-ScopedEnv "DAIMON_CODE_MODEL_CONFIG" (Join-Path $repo ".daimon-runtime/local-model.codigo.env"))
}

# La ventana de la charla del núcleo: el entorno, si no nucleo.env, si no 8192 (start-nucleo.ps1).
function Resolve-CharlaCtx {
    $ctx = $env:DAIMON_CHARLA_CTX
    if (-not $ctx) {
        $config = $env:DAIMON_NUCLEO_CONFIG
        if (-not $config) { $config = Join-Path $repo ".daimon-runtime/nucleo.env" }
        if (Test-Path $config) {
            foreach ($linea in @(Get-Content -Path $config -Encoding UTF8 -ErrorAction SilentlyContinue)) {
                if ($linea -match '^[ \t]*DAIMON_CHARLA_CTX[ \t]*=[ \t]*["'']?([0-9]+)') { $ctx = $matches[1] }
            }
        }
    }
    if (-not $ctx) { $ctx = "8192" }
    return $ctx
}

function Resolve-ModelCtx {
    $ctx = $env:DAIMON_CTX
    if (-not $ctx) {
        $config = $env:DAIMON_LOCAL_MODEL_CONFIG
        if (-not $config) { $config = Join-Path $repo ".daimon-runtime/local-model.env" }
        if (Test-Path $config) {
            foreach ($linea in @(Get-Content -Path $config -Encoding UTF8 -ErrorAction SilentlyContinue)) {
                if ($linea -match '^[ \t]*DAIMON_CTX[ \t]*=[ \t]*["'']?([0-9]+)') { $ctx = $matches[1] }
            }
        }
    }
    if (-not $ctx) { $ctx = "16384" }
    return $ctx
}

# Igual que resolve_llm_thinking del bash: el modo de pensamiento con el que arranca
# llama-server (`0`, `1` o `agente`), para que el host crea lo mismo. Al revés que la
# ventana, acá el archivo le gana al entorno, porque así lo aplica start-llm.ps1: si el
# host creyera `agente` con un servidor que no deja pensar, el pensamiento caería en la
# respuesta sin ninguna marca.
function Resolve-LlmThinking {
    $modo = $env:DAIMON_LLM_THINKING
    $config = $env:DAIMON_LOCAL_MODEL_CONFIG
    if (-not $config) { $config = Join-Path $repo ".daimon-runtime/local-model.env" }
    if (Test-Path $config) {
        foreach ($linea in @(Get-Content -Path $config -Encoding UTF8 -ErrorAction SilentlyContinue)) {
            if ($linea -match '^[ \t]*DAIMON_LLM_THINKING[ \t]*=[ \t]*(.*?)[ \t]*$') {
                $modo = $matches[1]
                if ($modo.Length -ge 2) {
                    $primero = $modo.Substring(0, 1)
                    $ultimo = $modo.Substring($modo.Length - 1, 1)
                    if (($primero -eq '"' -and $ultimo -eq '"') -or ($primero -eq "'" -and $ultimo -eq "'")) {
                        $modo = $modo.Substring(1, $modo.Length - 2)
                    }
                }
            }
        }
    }
    if (-not $modo) { $modo = "0" }
    return $modo
}

# Igual que resolve_rag_model del bash: lo que MonkeyGrab pide por la puerta cruda del host.
# `local` es «el modelo que el host tenga cargado»; un DAIMON_LLM_MODEL explícito manda.
function Resolve-RagModel {
    $modelo = Get-ScopedEnv "DAIMON_LLM_MODEL" ""
    if (-not $modelo) { $modelo = "local" }
    return $modelo
}

# Proveedor del modelo local de chat: llama-server u Ollama, nunca los dos (igual
# que resolve_llm_provider del bash). Orden: entorno, lo último elegido en el
# selector (local-selection.env, lo escribe el host), local-model.env.
function Get-LocalConfigValue {
    param([string]$Clave)
    $seleccion = $env:DAIMON_LOCAL_SELECTION_FILE
    if (-not $seleccion) { $seleccion = Join-Path $repo ".daimon-runtime/local-selection.env" }
    $config = $env:DAIMON_LOCAL_MODEL_CONFIG
    if (-not $config) { $config = Join-Path $repo ".daimon-runtime/local-model.env" }
    foreach ($archivo in @($seleccion, $config)) {
        if (-not (Test-Path $archivo)) { continue }
        $valor = $null
        foreach ($linea in @(Get-Content -Path $archivo -Encoding UTF8 -ErrorAction SilentlyContinue)) {
            if ($linea -match ('^[ \t]*' + $Clave + '[ \t]*=[ \t]*["'']?([^"'' ]+)')) { $valor = $matches[1] }
        }
        if ($valor) { return $valor }
    }
    return ""
}

function Resolve-LlmProvider {
    $proveedor = Get-ScopedEnv "DAIMON_LLM_PROVIDER" ""
    if (-not $proveedor) { $proveedor = Get-LocalConfigValue "DAIMON_LLM_PROVIDER" }
    if ($proveedor -eq "ollama") { return "ollama" }
    return "llama-server"
}

function Resolve-OllamaModel {
    $tag = Get-ScopedEnv "DAIMON_OLLAMA_MODEL" ""
    if (-not $tag) { $tag = Get-LocalConfigValue "DAIMON_OLLAMA_MODEL" }
    return $tag
}

function Get-OllamaUrl {
    return (Get-ScopedEnv "DAIMON_OLLAMA_URL" "http://127.0.0.1:11434").TrimEnd("/")
}

function Get-OllamaPort {
    if ((Get-OllamaUrl) -match ':([0-9]{1,5})$') { return [int]$matches[1] }
    return 11434
}

function Get-OllamaLoaded {
    if ((Get-OllamaUrl) -match '//(127\.0\.0\.1|localhost)' -and -not (Test-Listening (Get-OllamaPort))) { return @() }
    try {
        $ps = Invoke-RestMethod -TimeoutSec 3 -Uri ((Get-OllamaUrl) + "/api/ps")
        return @($ps.models | ForEach-Object { $_.name })
    } catch {
        return @()
    }
}

# Vacía Ollama (keep_alive 0). El servicio sigue vivo: es del sistema, no de Daimon.
function Invoke-OllamaUnloadAll {
    foreach ($tag in (Get-OllamaLoaded)) {
        try {
            $cuerpo = @{ model = $tag; keep_alive = 0 } | ConvertTo-Json -Compress
            Invoke-RestMethod -TimeoutSec 30 -Method Post -ContentType "application/json" `
                -Uri ((Get-OllamaUrl) + "/api/generate") -Body $cuerpo | Out-Null
            Write-Host "  Ollama: descargado $tag (un solo modelo de chat en memoria)"
        } catch {
            Write-Host "  Ollama: no pude descargar $tag — $($_.Exception.Message)"
        }
    }
}

# El `llm` con Ollama: no se arranca nada, se comprueba que esté y que tenga el modelo.
function Test-OllamaReady {
    $url = Get-OllamaUrl
    $tag = Resolve-OllamaModel
    try {
        $version = (Invoke-RestMethod -TimeoutSec 3 -Uri ($url + "/api/version")).version
    } catch {
        Write-Host "  Ollama no responde en $url — hay que arrancarlo o volver a llama-server (DAIMON_LLM_PROVIDER)"
        return $false
    }
    if (-not $tag) {
        Write-Host "  Ollama ${version}: falta DAIMON_OLLAMA_MODEL (el tag del modelo de chat)"
        return $false
    }
    if (($tag.Split("/")[-1]) -notmatch ":") { $tag = "${tag}:latest" }
    try {
        $tags = @((Invoke-RestMethod -TimeoutSec 5 -Uri ($url + "/api/tags")).models | ForEach-Object { $_.name })
    } catch {
        $tags = @()
    }
    if ($tags -notcontains $tag) {
        Write-Host "  Ollama $version no tiene $tag — para bajarlo: ollama pull $tag"
        return $false
    }
    Write-Host "  Ollama $version en $url con $tag (externo: Daimon no lo arranca ni lo para)"
    return $true
}

# La app instalada habla con Piper, que viene en el Python del host; un clon usa su propio entorno, con torch.
function Resolve-VoicePython {
    if ($PAQUETE) { return (Join-Path $repo "services/host/.venv/Scripts/python.exe") }
    return (Join-Path $repo "scripts/.venv-voice/Scripts/python.exe")
}

function Resolve-VoiceScript {
    $vscript = $env:DAIMON_VOICE_SCRIPT
    if (-not $vscript) {
        $config = $env:DAIMON_VOICE_CONFIG
        if (-not $config) { $config = Join-Path $repo ".daimon-runtime/voice.env" }
        if (Test-Path $config) {
            foreach ($linea in @(Get-Content -Path $config -Encoding UTF8 -ErrorAction SilentlyContinue)) {
                if ($linea -match '^[ \t]*DAIMON_VOICE_SCRIPT[ \t]*=[ \t]*(.+?)[ \t]*$') {
                    $vscript = $matches[1].Trim('"').Trim("'")
                }
            }
        }
    }
    if (-not $vscript) { $vscript = "voice:serve" }
    return $vscript
}

# ---------------------------------------------------------------------------
# Rutas esperadas de binarios y modelos
# ---------------------------------------------------------------------------
# Una variable del archivo que start-llm.ps1 lee para el `llm` (llm_config_file del bash). Ahí deja la app el
# motor y el modelo elegidos en Cerebro → Modelos; sin mirarlo se los daba por faltantes. El archivo le gana al
# entorno, como en start-llm.ps1.
function Get-LlmSetting {
    param([string]$Clave)
    $config = $env:DAIMON_LOCAL_MODEL_CONFIG
    if (-not $config) { $config = Join-Path $repo ".daimon-runtime/local-model.env" }
    $codigo = Get-CodeModelConfig
    if ((Test-NucleoOn) -and $codigo -and (Test-Path $codigo)) { $config = $codigo }
    $valor = Get-FileValue $config $Clave
    if (-not $valor) { $valor = [Environment]::GetEnvironmentVariable($Clave) }
    if ($valor) { $valor = $valor.Replace('${HOME}', $HOME).Replace('$HOME', $HOME) }
    return $valor
}

function Resolve-LlamaBin {
    $elegido = Get-LlmSetting "DAIMON_LLAMA_BIN"
    if ($elegido) { return $elegido }
    $cmd = Get-Command llama-server -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidatos = @(
        (Join-Path $HOME ".local/src/llama.cpp/build/bin/llama-server.exe"),
        (Join-Path $HOME ".local/src/llama.cpp/build/bin/llama-server"),
        (Join-Path $HOME "llama.cpp/build/bin/llama-server.exe"),
        (Join-Path $HOME "llama.cpp/build/bin/llama-server"),
        "/usr/local/bin/llama-server"
    )
    foreach ($candidato in $candidatos) {
        if (Test-Path $candidato) { return $candidato }
    }
    return $null
}

function Get-ModelDir {
    return (Get-ScopedEnv "DAIMON_MODEL_DIR" (Join-Path $HOME "models/daimon"))
}

# El binario del embedder vive junto a sus DLL en Windows. Se acepta tanto el
# nombre con .exe (default de Windows) como sin extensión (default del bash).
function Get-EmbedPaths {
    $bin = Get-ScopedEnv "DAIMON_EMBED_LLAMA_SERVER" (Join-Path $HOME ".local/lib/daimon-embed-llama/llama-b11669/llama-server.exe")
    if (-not (Test-Path $bin) -and $bin.ToLowerInvariant().EndsWith(".exe")) {
        $sinExe = $bin.Substring(0, $bin.Length - 4)
        if (Test-Path $sinExe) { $bin = $sinExe }
    }
    $dir = Get-ScopedEnv "DAIMON_EMBED_MODEL_DIR" (Join-Path (Get-ModelDir) "embeddinggemma-2")
    return @{
        Bin    = $bin
        Dir    = $dir
        Gguf   = (Join-Path $dir "embeddinggemma-2-Q8_0.gguf")
        Mmproj = (Join-Path $dir "mmproj-embeddinggemma-2-Q8_0.gguf")
    }
}

# Por qué un servicio no puede arrancar, con la ruta esperada. Devuelve $null
# si no hay impedimento conocido. Esto es lo que evita el "caído" mentiroso:
# `status` lo imprime cuando el puerto no escucha.
function Get-ServiceProblem {
    param([string]$Svc)
    switch ($Svc) {
        "llm" {
            $bin = Resolve-LlamaBin
            if (-not $bin -or -not (Test-Path $bin)) {
                return "falta llama-server (busqué PATH, ~/.local/src/llama.cpp/build/bin, ~/llama.cpp/build/bin; instalá scripts/install-llama.sh o seteá DAIMON_LLAMA_BIN)"
            }
            $modelDir = Get-ModelDir
            $gguf = Get-LlmSetting "DAIMON_LLM_GGUF"
            if (-not $gguf) { $gguf = Join-Path $modelDir "gemma-4-E4B-it-Q4_0.gguf" }
            if (-not (Test-Path $gguf)) {
                return "falta el GGUF $gguf (seteá DAIMON_LLM_GGUF o bajalo a $modelDir)"
            }
        }
        "embed" {
            $p = Get-EmbedPaths
            if (-not (Test-Path $p.Bin) -or -not (Test-Path $p.Gguf) -or -not (Test-Path $p.Mmproj)) {
                return "faltan el binario ($($p.Bin)) o los GGUFs ($($p.Dir)) — corré scripts/setup-rag-lite.sh"
            }
        }
        "helper" {
            $bin = $env:DAIMON_HELPER_BIN
            if (-not $bin) { $bin = $env:DAIMON_LLAMA_BIN }
            if (-not $bin) { $bin = Resolve-LlamaBin }
            $gguf = $env:DAIMON_HELPER_GGUF
            if (-not $gguf) { $gguf = Join-Path $HOME "models/daimon/assistants/qwen3-0.6b-q8.gguf" }
            if (-not $bin -or -not (Test-Path $bin) -or -not (Test-Path $gguf)) {
                return "falta el binario ($bin) o el GGUF ($gguf) — revisá DAIMON_HELPER_BIN y DAIMON_HELPER_GGUF"
            }
        }
        "hostrs" {
            $exe = Join-Path $repo "services/host-rs/target/release/host-rs.exe"
            if (-not (Test-Path $exe)) {
                return "falta $exe (compilá: cargo build --release en services/host-rs)"
            }
        }
        "host" {
            $py = Join-Path $repo "services/host/.venv/Scripts/python.exe"
            if (-not (Test-Path $py)) {
                return "falta $py (creá el venv: python -m venv services/host/.venv)"
            }
        }
        "rag" {
            $perfil = Get-RagProfile
            $rootVar = "DAIMON_MONKEYGRAB_ROOT"
            if ($perfil -eq "lite") { $rootVar = "DAIMON_MONKEYGRAB_LITE_ROOT" }
            $mgroot = Get-EnvValue $rootVar
            $py = ""
            if ($mgroot) { $py = Join-Path $mgroot ".venv/Scripts/python.exe" }
            if (-not $mgroot -or -not (Test-Path $py)) {
                return "perfil $perfil, falta $rootVar o su .venv ($mgroot) — Proyectos queda sin motor"
            }
        }
        "voice" {
            $py = Resolve-VoicePython
            if (-not (Test-Path $py)) {
                return "falta $py (corré scripts/start-voice.ps1 una vez)"
            }
        }
        "whisper" {
            $bin = Resolve-WhisperBin
            $modelo = Resolve-WhisperModel
            if (-not (Test-Path $bin) -or -not (Test-Path $modelo)) {
                return "falta el binario ($bin) o el modelo ($modelo) — el dictado queda sin transcriptor"
            }
        }
        "shell" {
            $vite = Join-Path $repo "apps/shell/node_modules/vite/bin/vite.js"
            if (-not (Test-Path $vite)) {
                return "faltan apps/shell/node_modules (corré pnpm install)"
            }
            if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
                return "falta node en el PATH"
            }
        }
    }
    return $null
}

# ---------------------------------------------------------------------------
# Puertos y procesos
# ---------------------------------------------------------------------------
# De quién es un puerto lo dice Get-NetTCPConnection, que no existe en PowerShell
# sobre Linux (donde igual queremos poder correr `status`) ni en algunos
# Windows recortados: ahí se cae a `netstat -ano`. El parseo no depende del
# idioma del sistema: un socket que escucha tiene la dirección remota vacía
# (0.0.0.0:0 / 0.0.0.0:* / [::]:0 / *:*).
function Get-NetstatLines {
    try {
        return @(Get-ProgramOutput "netstat" @("-ano"))
    } catch {
        return @()
    }
}

function Find-NetstatListener {
    param([int]$Port, [switch]$ConPid)
    foreach ($linea in (Get-NetstatLines)) {
        $campos = @(([string]$linea).Trim() -split "[ \t]+")
        if ($campos.Count -lt 4) { continue }
        if ($campos[0].ToUpperInvariant() -ne "TCP") { continue }
        $esLocal = $false
        foreach ($campo in $campos) {
            if ($campo -match (":" + $Port + "$")) { $esLocal = $true; break }
        }
        if (-not $esLocal) { continue }
        $escucha = $false
        foreach ($campo in $campos) {
            if ($campo -match '^(\*|0\.0\.0\.0|\[::\]):(\*|0)$') { $escucha = $true; break }
        }
        if (-not $escucha) { continue }
        if (-not $ConPid) { return $true }
        # En Windows el PID es el último campo numérico. En Linux `netstat -p`
        # puede no darlo sin privilegios: en ese caso no inventamos un PID.
        for ($i = $campos.Count - 1; $i -ge 0; $i--) {
            if ($campos[$i] -match '^[0-9]+$') { return [int]$campos[$i] }
        }
        return $null
    }
    if ($ConPid) { return $null }
    return $false
}

# Milisegundos. Get-NetTCPConnection tarda segundos en cargar y con el puerto cerrado da error; conectarse a un
# puerto cerrado, en Windows, son dos segundos. `status` llegó a tardar 49.
function Test-Listening {
    param([int]$Port)
    if ($Port -le 0) { return $false }
    $red = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
    return (@($red.GetActiveTcpListeners() | Where-Object { $_.Port -eq $Port }).Count -gt 0)
}

function Get-OwnerPid {
    param([int]$Port)
    if (-not (Test-Listening $Port)) { return $null }
    if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
        try {
            $conexion = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction Stop |
                Select-Object -First 1
            if ($conexion) { return [int]$conexion.OwningProcess }
            return $null
        } catch {
            # Sin permisos o cmdlet roto: se intenta netstat.
        }
    }
    if ((Get-NetstatLines).Count -eq 0) { return $null }
    return (Find-NetstatListener -Port $Port -ConPid)
}

# Patrón de línea de comando de cada servicio. Se usa sólo para saber si un
# proceso sigue vivo mientras `up` espera: `down` mata por PUERTO (taskkill /T
# sobre el dueño), que es más seguro que matar por patrón.
function Get-PatternOf {
    param([string]$Svc)
    switch ($Svc) {
        # Anclado al alias, igual que el bash: el embedder y el auxiliar también
        # son llama-server y no se pueden matar entre ellos.
        # `--model` justo después del binario, como el bash: con `.*` también caía el núcleo
        # (`--models-preset`) y sus hijos, y `down llm` los mataba (/optimus, 12/11/2026).
        "llm"     { return 'llama-server(\.exe)?"?\s+--model\s|start-llm\.ps1' }
        "embed"   { return 'llama-server(\.exe)?.*--alias daimon-embed|start-embed\.ps1' }
        "helper"  { return 'llama-server(\.exe)?.*--alias daimon-helper|start-helper\.ps1' }
        "nucleo"  { return 'llama-server(\.exe)?.*--models-preset .*nucleo-models\.ini|start-nucleo\.ps1' }
        "hostrs"  { return 'host-rs(\.exe)?' }
        "host"    { return 'daimon_host\.server' }
        "rag"     { return 'rag\.headless' }
        "voice"   { return 'local_voice_server' }
        "whisper" { return 'whisper-server(\.exe)?.*--port' }
        "shell"   { return 'apps[\\/]shell.*preview|@daimon/shell.*preview' }
    }
    return ""
}

# ¿Esta línea de comando es del servicio? Igual que is_service_cmd del bash: el modelo, el núcleo y el
# oído de Daimon son los de SU puerto. El patrón de `llm` también calza con el auxiliar (arranca igual,
# en otro puerto) y con cualquier otro llama-server suelto, que no son de este servicio.
function Test-ServiceCommand {
    param([string]$Svc, [string]$Linea, [int]$Port)
    $patron = Get-PatternOf $Svc
    if (-not $patron -or -not $Linea) { return $false }
    if ($Linea -notmatch $patron) { return $false }
    if (@("llm", "nucleo", "whisper") -notcontains $Svc) { return $true }
    # El envoltorio start-*.ps1 todavía no tiene puerto y sí es nuestro.
    if ($Linea -notmatch 'llama-server|whisper-server') { return $true }
    return [bool]($Linea -match ('--port\s+"?' + $Port + '"?(\s|$)'))
}

function Get-ServicePids {
    param([string]$Svc)
    # $null = "no se pudo averiguar" (sin CIM, o el query falló). Un array vacío
    # sí significa "no queda ningún proceso suyo" y habilita el corte temprano
    # de Wait-For; confundir los dos casos hacía declarar "no arrancó" a un
    # servicio que sólo tardaba en cargar.
    if (-not (Get-Command Get-CimInstance -ErrorAction SilentlyContinue)) { return $null }
    $patron = Get-PatternOf $Svc
    if (-not $patron) { return $null }
    $propios = @()
    $puerto = Get-PortOf $Svc
    try {
        foreach ($proceso in @(Get-CimInstance Win32_Process -ErrorAction Stop)) {
            if ($proceso.ProcessId -eq $PID) { continue }
            if ($proceso.CommandLine -and (Test-ServiceCommand $Svc ([string]$proceso.CommandLine) $puerto)) {
                $propios += [int]$proceso.ProcessId
            }
        }
    } catch {
        return $null
    }
    # La coma conserva el array vacío: sin ella PowerShell lo desenrolla a nada
    # y el llamador no podría distinguir "no queda nadie" de "no pude mirar".
    return ,$propios
}

# ---------------------------------------------------------------------------
# Lanzamiento en segundo plano
# ---------------------------------------------------------------------------
function Get-LogTail {
    param([string]$Svc)
    $lineas = @()
    foreach ($archivo in @((Join-Path $run "$Svc.log"), (Join-Path $run "$Svc.err.log"))) {
        if (Test-Path $archivo) {
            $ultima = @(Get-Content -Path $archivo -Encoding UTF8 -Tail 1 -ErrorAction SilentlyContinue)
            if ($ultima.Count -gt 0) { $lineas += [string]$ultima[0] }
        }
    }
    return ($lineas -join " / ")
}

# Arranca un proceso oculto con stdout en <RUN>\<svc>.log y stderr en
# <RUN>\<svc>.err.log. Son dos archivos porque Start-Process no acepta el mismo
# destino para los dos flujos; `logs` sigue ambos. Las variables de $Environment
# se aplican SÓLO al hijo: Start-Process en PowerShell 5.1 no tiene -Environment,
# así que se setean en este proceso y se restauran al terminar de lanzar. Un
# valor $null significa "no se la pases" (así `rag` no ve los secretos del host).
# Los datos de la persona viven fuera del clon (ver prepare_data_dir en el bash): dónde, y la
# mudanza de la primera vez, lo resuelve el host (`daimon_host/datos.py`, el mismo código acá y en
# Linux). Devuelve la carpeta, o "" si la mudanza falló: el host no debe arrancar vacío.
function Invoke-DataDir {
    param([string]$Python, [string[]]$Argumentos, [string]$Registro)
    $previo = [Environment]::GetEnvironmentVariable("DAIMON_DATA_DIR", "Process")
    $explicito = Get-ScopedEnv "DAIMON_DATA_DIR" ""
    if ($explicito) { $env:DAIMON_DATA_DIR = $explicito }
    $salida = @()
    $codigo = 1
    $ErrorActionPreference = "Continue"  # como en Get-ProgramOutput: acá las quejas se guardan
    Push-Location (Join-Path $repo "services/host")
    try {
        $todo = @(& $Python -m daimon_host.datos @Argumentos 2>&1)
        $codigo = $LASTEXITCODE
        $salida = @($todo | Where-Object { $_ -isnot [Management.Automation.ErrorRecord] })
        $avisos = @($todo | Where-Object { $_ -is [Management.Automation.ErrorRecord] } | ForEach-Object { $_.ToString() })
        [IO.File]::WriteAllLines($Registro, [string[]]$avisos)
    } catch {
        $codigo = 1
    } finally {
        Pop-Location
        if ($null -eq $previo) {
            Remove-Item -Path "Env:DAIMON_DATA_DIR" -ErrorAction SilentlyContinue
        } else {
            $env:DAIMON_DATA_DIR = $previo
        }
    }
    if ($codigo -ne 0 -or $salida.Count -eq 0) { return "" }
    return ([string]$salida[$salida.Count - 1]).Trim()
}

function Get-PreparedDataDir {
    param([string]$Python)
    $registro = Join-Path $run "datos.log"
    $carpeta = Invoke-DataDir $Python @("preparar", "--env-file", $envFile) $registro
    if (Test-Path $registro) {
        foreach ($linea in @(Get-Content -Path $registro -Encoding UTF8 -ErrorAction SilentlyContinue)) { Write-Host $linea }
    }
    return $carpeta
}

function Resolve-DataDir {
    $py = Join-Path $repo "services/host/.venv/Scripts/python.exe"
    if (-not (Test-Path $py)) { return "" }
    return (Invoke-DataDir $py @("donde") (Join-Path $run "datos-donde.log"))
}

function Start-Background {
    param(
        [string]$Name,
        [string]$FilePath,
        [string[]]$ArgumentList,
        [string]$WorkingDirectory,
        [hashtable]$Environment
    )
    $salida = Join-Path $run "$Name.log"
    $errores = Join-Path $run "$Name.err.log"
    $guardado = @{}
    if ($Environment) {
        foreach ($clave in @($Environment.Keys)) {
            $guardado[$clave] = [Environment]::GetEnvironmentVariable($clave, "Process")
            $valor = $Environment[$clave]
            if ($null -eq $valor) {
                Remove-Item -Path ("Env:" + $clave) -ErrorAction SilentlyContinue
            } else {
                Set-Item -Path ("Env:" + $clave) -Value ([string]$valor)
            }
        }
    }
    $proceso = $null
    $opcionales = @{}
    if ($ArgumentList) { $opcionales["ArgumentList"] = $ArgumentList }  # 5.1 no acepta la lista vacía
    try {
        $proceso = Start-Process -FilePath $FilePath @opcionales `
            -WorkingDirectory $WorkingDirectory -WindowStyle Hidden `
            -RedirectStandardOutput $salida -RedirectStandardError $errores -PassThru
    } catch {
        $mensaje = $_.Exception.Message
        throw "no se pudo lanzar ${Name}: $mensaje"
    } finally {
        foreach ($clave in @($guardado.Keys)) {
            $anterior = $guardado[$clave]
            if ($null -eq $anterior) {
                Remove-Item -Path ("Env:" + $clave) -ErrorAction SilentlyContinue
            } else {
                Set-Item -Path ("Env:" + $clave) -Value ([string]$anterior)
            }
        }
    }
    Start-Sleep -Milliseconds 500
    if ($proceso.HasExited) {
        Write-Host "    ${Name} terminó al arrancar (código $($proceso.ExitCode)): $(Get-LogTail $Name)"
        Write-Host "    (logs: $salida y $errores)"
        return $false
    }
    Write-Host "    PID $($proceso.Id) — log: $salida"
    return $true
}

function Start-One {
    param([string]$Svc)
    $port = Get-PortOf $Svc
    $label = Get-Label $Svc

    if ($Svc -eq "voice" -and (Get-ScopedEnv "DAIMON_DISABLE_VOICE" "0") -eq "1") {
        Write-Host "  ${label}: omitida (DAIMON_DISABLE_VOICE=1) — libera VRAM para el RAG"
        return 2
    }
    if ($Svc -eq "llm" -and (Resolve-LlmProvider) -eq "ollama") {
        # Nunca los dos, pero `up` no mata: un llama-server vivo puede ser de una
        # prueba o de alguien a mano. Se avisa con el comando que lo para.
        $viejos = Get-ServicePids "llm"
        if ($viejos) {
            Write-Host ("  AVISO: sigue vivo un llama-server (PID " + ($viejos -join " ") + ") y el modelo local es de Ollama:")
            Write-Host '         para pararlo: $env:DAIMON_SERVICES="llm"; $env:DAIMON_LLM_PROVIDER="llama-server"; scripts/daimon.ps1 down'
        }
        Test-OllamaReady | Out-Null
        return 2
    }
    if ($Svc -eq "llm") { Invoke-OllamaUnloadAll }
    if (Test-Listening $port) {
        $dueno = Get-OwnerPid $port
        # con el puerto en manos de un proceso ajeno, el "ya está"
        # y el status posterior mintían igual que el "caído" falso — la web que
        # respondía en ese puerto era la de otro proyecto. Sólo se declara
        # ajeno con la línea de comando LEÍDA y que no matchee el patrón: sin
        # poder mirar, no se inventa dueño.
        $linea = $null
        if ($dueno) { $linea = Get-CommandLineOf $dueno }
        if ($dueno -and $linea -and -not (Test-OwnService $Svc $dueno)) {
            Write-Host "  AVISO: :$port lo ocupa un proceso ajeno a Daimon (PID $dueno) — ${label} NO se sirve"
            Write-Host "         libera el puerto o fija otro en services/host/.env"
            return 2
        }
        if ($dueno) {
            Write-Host "  ${label} ya está en :$port (PID $dueno) — no lo toco"
        } else {
            Write-Host "  ${label} ya está en :$port — no lo toco"
        }
        return 0
    }
    $problema = Get-ServiceProblem $Svc
    if ($problema) {
        Write-Host "  ${label}: $problema"
        return 2
    }

    Write-Host "  levantando ${label} en :$port…"
    $ok = $false
    try {
        switch ($Svc) {
            "llm" {
                $scriptLlama = Join-Path $PSScriptRoot "start-llm.ps1"
                # Con el núcleo, la placa es de Mellum todo el tiempo: arranca con el perfil de código.
                $llmVars = @{ "DAIMON_LLM_PORT" = [string]$port }
                $codigo = Get-CodeModelConfig
                if ((Test-NucleoOn) -and $codigo -and (Test-Path $codigo)) {
                    $llmVars["DAIMON_LOCAL_MODEL_CONFIG"] = $codigo
                    # Prioridad baja y poll 0: la charla le gana el procesador, igual que el bash.
                    $llmVars["DAIMON_LLM_NICE"] = (Get-ScopedEnv "DAIMON_LLM_NICE" "10")
                    $llmVars["DAIMON_LLM_POLL"] = (Get-ScopedEnv "DAIMON_LLM_POLL" "0")
                }
                $ok = Start-Background "llm" $script:HostExe @(
                    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                    ('"' + $scriptLlama + '"')
                ) $repo $llmVars
            }
            "helper" {
                $scriptHelper = Join-Path $PSScriptRoot "start-helper.ps1"
                $ok = Start-Background "helper" $script:HostExe @(
                    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                    ('"' + $scriptHelper + '"')
                ) $repo @{ "DAIMON_HELPER_PORT" = [string]$port }
            }
            "nucleo" {
                $scriptVision = Join-Path $PSScriptRoot "start-nucleo.ps1"
                $ok = Start-Background "nucleo" $script:HostExe @(
                    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                    ('"' + $scriptVision + '"')
                ) $repo @{ "DAIMON_NUCLEO_PORT" = [string]$port }
            }
            "hostrs" {
                # El .env se aplica entero al host-rs (igual que `set -a && . .env`
                # del bash): es el dueño natural de esas claves.
                $vars = Get-EnvFileValues
                if (-not $vars.ContainsKey("DAIMON_SPORES_MANIFEST")) {
                    $vars["DAIMON_SPORES_MANIFEST"] = Join-Path $repo "services/host-rs/spores_manifest.json"
                }
                if (-not $vars.ContainsKey("DAIMON_ROOT") -and -not $env:DAIMON_ROOT) { $vars["DAIMON_ROOT"] = $repo }
                # La misma carpeta que el host: ahí vive la identidad del relevo (`relay/identity.json`).
                if (-not $vars.ContainsKey("DAIMON_DATA_DIR")) {
                    $datos = Resolve-DataDir
                    if ($datos) { $vars["DAIMON_DATA_DIR"] = $datos }
                }
                # host-rs lee su URL una vez: para seguir un cambio de modelo local
                # habla con la puerta cruda del host (`local` = el activo).
                if (-not $vars.ContainsKey("DAIMON_LLM_URL") -and -not $env:DAIMON_LLM_URL) {
                    $vars["DAIMON_LLM_URL"] = "http://127.0.0.1:" + (Get-PortOf "host") + "/v1/models"
                    $vars["DAIMON_LLM_MODEL"] = "local"
                }
                $exe = Join-Path $repo "services/host-rs/target/release/host-rs.exe"
                $ok = Start-Background "hostrs" $exe @() (Join-Path $repo "services/host-rs") $vars
            }
            "host" {
                $py = Join-Path $repo "services/host/.venv/Scripts/python.exe"
                # Antes de leer el `.env`: la mudanza le saca las rutas viejas que apuntaban adentro del clon.
                $datos = Get-PreparedDataDir $py
                if (-not $datos) {
                    Write-Host "  host-python NO arranca: no se pudieron preparar los datos (arriba dice por qué)"
                    $ok = $false
                    break
                }
                $vars = Get-EnvFileValues
                $vars["DAIMON_DATA_DIR"] = $datos
                $vars["DAIMON_HOST_RS_URL"] = "http://127.0.0.1:" + (Get-PortOf "hostrs")
                $vars["DAIMON_MONKEYGRAB_PIN"] = Get-RagPinPath
                # La visión local en su puerto (default :8005), igual que el bash.
                if (-not $vars.ContainsKey("DAIMON_VISION_BASE_URL") -and -not $env:DAIMON_VISION_BASE_URL) {
                    $vars["DAIMON_VISION_BASE_URL"] = "http://127.0.0.1:" + (Get-PortOf "nucleo")
                }
                # Sin DAIMON_LLM_BASE_URL el host degrada a un stub que repite el
                # prompt; en Windows no hay env_native.sh que lo traiga.
                if (-not $vars.ContainsKey("DAIMON_LLM_BASE_URL") -and -not $env:DAIMON_LLM_BASE_URL) {
                    $vars["DAIMON_LLM_BASE_URL"] = "http://127.0.0.1:" + (Get-PortOf "llm") + "/v1"
                }
                if (-not $vars.ContainsKey("DAIMON_SPORES_MANIFEST") -and -not $env:DAIMON_SPORES_MANIFEST) {
                    $vars["DAIMON_SPORES_MANIFEST"] = Join-Path $repo "services/host-rs/spores_manifest.json"
                }
                $vars["DAIMON_CTX"] = Resolve-ModelCtx
                # Lo que diga `.env` no cuenta: llama-server no lo lee.
                $vars["DAIMON_LLM_THINKING"] = Resolve-LlmThinking
                $vars["DAIMON_LLM_PROVIDER"] = Resolve-LlmProvider
                $vars["DAIMON_OLLAMA_URL"] = Get-OllamaUrl
                $ollamaModel = Resolve-OllamaModel
                if ($ollamaModel) { $vars["DAIMON_OLLAMA_MODEL"] = $ollamaModel }
                # Sin el núcleo, el host le pide al modelo elegido por su nombre (local-model.env), igual que el bash.
                if ($vars["DAIMON_LLM_PROVIDER"] -eq "llama-server") {
                    $alias = Get-LocalConfigValue "DAIMON_LLM_ALIAS"
                    if ($alias) { $vars["DAIMON_LLM_MODEL"] = $alias }
                }
                # Con el núcleo: el chat a Gemma E2B y las corridas de código a Mellum, igual que el bash.
                if (Test-NucleoOn) {
                    $vars["DAIMON_LLM_BASE_URL"] = "http://127.0.0.1:" + (Get-PortOf "nucleo") + "/v1"
                    $vars["DAIMON_LLM_MODEL"] = "daimon-charla"
                    $vars["DAIMON_LLM_PROVIDER"] = "llama-server"
                    $vars["DAIMON_LLM_THINKING"] = "0"
                    $vars["DAIMON_CTX"] = Resolve-CharlaCtx
                    if (-not $vars.ContainsKey("DAIMON_CODE_BASE_URL") -and -not $env:DAIMON_CODE_BASE_URL) {
                        $vars["DAIMON_CODE_BASE_URL"] = "http://127.0.0.1:" + (Get-PortOf "llm") + "/v1"
                    }
                    $vars["DAIMON_CODE_MODEL_CONFIG"] = Get-CodeModelConfig
                }
                $ok = Start-Background "host" $py @("-u", "-m", "daimon_host.server") (Join-Path $repo "services/host") $vars
            }
            "embed" {
                $p = Get-EmbedPaths
                $scriptEmbed = Join-Path $PSScriptRoot "start-embed.ps1"
                $ok = Start-Background "embed" $script:HostExe @(
                    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                    ('"' + $scriptEmbed + '"')
                ) $repo @{
                    "DAIMON_EMBED_PORT" = [string]$port
                    "DAIMON_EMBED_LLAMA_SERVER" = $p.Bin
                    "DAIMON_EMBED_MODEL_DIR" = $p.Dir
                }
            }
            "rag" {
                # MonkeyGrab (repo aparte) sirve el RAG de Proyectos. Genera con
                # el modelo de Daimon a través de la puerta cruda del host.
                # standard corre main de MonkeyGrab (DAIMON_MONKEYGRAB_ROOT);
                # lite, el checkout de su rama `rag-lite`. Sin ese checkout no
                # se cae al completo: main con 4 GB se queda sin VRAM.
                $perfil = Get-RagProfile
                $rootVar = "DAIMON_MONKEYGRAB_ROOT"
                if ($perfil -eq "lite") { $rootVar = "DAIMON_MONKEYGRAB_LITE_ROOT" }
                $mgroot = Get-EnvValue $rootVar
                $py = Join-Path $mgroot ".venv/Scripts/python.exe"
                $hostPyPort = Get-PortOf "host"
                $llmModel = Resolve-RagModel
                $vars = @{}
                # Alcance mínimo: el .env del host trae DAIMON_API_KEY y claves
                # cloud que MonkeyGrab no necesita. Sólo entran las claves que
                # lee el headless; el entorno explícito manda sobre el .env.
                $envVals = Get-EnvFileValues
                foreach ($clave in @($envVals.Keys)) {
                    $permitida = $false
                    if ($clave -match '^(MONKEYGRAB_|OLLAMA_|RAG_|USAR_|RERANKER_)') { $permitida = $true }
                    if ($clave -in @("EXPANDIR_CONTEXTO", "MAX_CONTEXTO_CHARS", "CONTEXTUAL_DOC_CHARS", "MODELO_DESC", "DOCS_FOLDER", "MINERU_DEVICE_MODE")) { $permitida = $true }
                    if ($permitida -and -not [Environment]::GetEnvironmentVariable($clave)) {
                        $vars[$clave] = $envVals[$clave]
                    }
                }
                if (-not $vars.ContainsKey("MONKEYGRAB_EMBEDDER_URL") -and -not $env:MONKEYGRAB_EMBEDDER_URL) {
                    $vars["MONKEYGRAB_EMBEDDER_URL"] = "http://127.0.0.1:" + (Get-PortOf "embed")
                }
                if ($perfil -eq "lite") {
                    # Perfil liviano: preset de MonkeyGrab + MinerU en CPU (en GPU
                    # revienta con CUDA OOM al indexar). No pisa un valor explícito.
                    if (-not $vars.ContainsKey("MONKEYGRAB_PROFILE") -and -not $env:MONKEYGRAB_PROFILE) {
                        $vars["MONKEYGRAB_PROFILE"] = "lite"
                    }
                    if (-not $vars.ContainsKey("MINERU_DEVICE_MODE") -and -not $env:MINERU_DEVICE_MODE) {
                        $vars["MINERU_DEVICE_MODE"] = "cpu"
                    }
                    # El reranker también: desde rag-lite 1ceae8b el preset lo prende y en
                    # la placa no entra al lado del modelo de Daimon (CUDA OOM al preguntar).
                    if (-not $vars.ContainsKey("RERANKER_DEVICE") -and -not $env:RERANKER_DEVICE) {
                        $vars["RERANKER_DEVICE"] = "cpu"
                    }
                }
                $vars["MONKEYGRAB_HEADLESS_PORT"] = [string]$port
                $vars["MONKEYGRAB_HEADLESS_TOKEN"] = Get-ScopedEnv "DAIMON_MONKEYGRAB_TOKEN" ""
                $vars["MONKEYGRAB_RAG_BACKEND"] = Get-ScopedEnv "MONKEYGRAB_RAG_BACKEND" "openai"
                $vars["MONKEYGRAB_CHAT_BACKEND"] = Get-ScopedEnv "MONKEYGRAB_CHAT_BACKEND" "openai"
                $vars["MONKEYGRAB_CONTEXTUAL_BACKEND"] = Get-ScopedEnv "MONKEYGRAB_CONTEXTUAL_BACKEND" "openai"
                $vars["MONKEYGRAB_RECOMP_BACKEND"] = Get-ScopedEnv "MONKEYGRAB_RECOMP_BACKEND" "openai"
                $vars["MONKEYGRAB_OPENAI_BASE_URL"] = Get-ScopedEnv "MONKEYGRAB_OPENAI_BASE_URL" ("http://127.0.0.1:" + $hostPyPort + "/v1/models")
                $vars["OLLAMA_RAG_MODEL"] = Get-ScopedEnv "OLLAMA_RAG_MODEL" $llmModel
                $vars["OLLAMA_CHAT_MODEL"] = Get-ScopedEnv "OLLAMA_CHAT_MODEL" $llmModel
                $vars["OLLAMA_CONTEXTUAL_MODEL"] = Get-ScopedEnv "OLLAMA_CONTEXTUAL_MODEL" $llmModel
                $vars["OLLAMA_RECOMP_MODEL"] = Get-ScopedEnv "OLLAMA_RECOMP_MODEL" $llmModel
                # Cinturón: aunque el .env o la sesión traigan secretos del
                # host, el headless no los ve. Lo que necesita ya está arriba.
                foreach ($secreto in @(
                    "DAIMON_API_KEY", "DAIMON_CLOUD_API_KEY", "OPENROUTER_API_KEY",
                    "OPENAI_API_KEY", "DASHSCOPE_API_KEY", "DEEPSEEK_API_KEY",
                    "ZHIPU_API_KEY", "ZAI_API_KEY", "XIAOMI_API_KEY", "MIMO_API_KEY"
                )) {
                    $vars[$secreto] = $null
                }
                $ok = Start-Background "rag" $py @("-m", "rag.headless") $mgroot $vars
            }
            "voice" {
                # En Windows la voz ya vive en scripts/.venv-voice (torch CPU o
                # CUDA según lo instalado). Los scripts de package.json usan
                # prefijos `VAR=1` de POSIX, que cmd.exe no entiende: por eso no
                # se ejecuta el script npm, se invoca el server directo.
                $py = Resolve-VoicePython
                $server = Join-Path $repo "scripts/local_voice_server.py"
                $vars = @{ DAIMON_VOICE_PORT = [string]$port }
                if ($PAQUETE) { $vars["DAIMON_TTS_DEVICE"] = "cpu" }
                $ok = Start-Background "voice" $py @(('"' + $server + '"')) (Join-Path $repo "scripts") $vars
            }
            "whisper" {
                # whisper.cpp en CPU. El shell manda WAV 16k mono con language=es
                # al /inference. -sns suprime los tokens de no-habla ("[MÚSICA]",
                # "[BLANK_AUDIO]") que se colaban al chat.
                $bin = Resolve-WhisperBin
                $modelo = Resolve-WhisperModel
                $idioma = $env:DAIMON_WHISPER_LANG
                if (-not $idioma) { $idioma = "es" }
                $hilos = $env:DAIMON_WHISPER_THREADS
                if (-not $hilos) { $hilos = "6" }
                $opciones = @(
                    "-m", ('"' + $modelo + '"'), "--host", "127.0.0.1",
                    "--port", [string]$port, "-l", $idioma, "-t", $hilos, "-sns"
                )
                # De portero y no de tijera, con los márgenes medidos en el bash.
                $detector = Resolve-WhisperVad
                if ($detector) {
                    $opciones += @("--vad", "-vm", ('"' + $detector + '"'), "-vp", "1500", "-vsd", "2000")
                } else {
                    Write-Host "  oído (Whisper): sin detector de voz — el ruido y la música pueden volverse palabras"
                }
                $ok = Start-Background "whisper" $bin $opciones (Split-Path -Parent $bin) @{}
            }
            "shell" {
                # `preview` NO compila: sirve apps/shell/dist tal cual. Sin build
                # previo se compila con el perfil workbench. Con build previo se
                # sirve el que hay y `status` no lo esconde.
                $dist = Join-Path $repo "apps/shell/dist/index.html"
                if (-not (Test-Path $dist)) {
                    Write-Host "    sin build: compilando el shell (la primera vez tarda)…"
                    $pnpm = Get-Command pnpm -ErrorAction SilentlyContinue
                    if (-not $pnpm) { $pnpm = Get-Command pnpm.cmd -ErrorAction SilentlyContinue }
                    if (-not $pnpm) {
                        Write-Host "    falta pnpm en el PATH: no puedo compilar el shell"
                        return 1
                    }
                    if (-not $env:VITE_DAIMON_PROFILE) { $env:VITE_DAIMON_PROFILE = "workbench" }
                    Push-Location $repo
                    try {
                        & $pnpm.Source --filter "@daimon/shell" build *> (Join-Path $run "shell.log")
                        $codigoBuild = $LASTEXITCODE
                    } finally {
                        Pop-Location
                    }
                    if ($codigoBuild -ne 0 -or -not (Test-Path $dist)) {
                        Write-Host "    el build falló (código $codigoBuild) — mirá: scripts/daimon.ps1 logs shell"
                        return 1
                    }
                } else {
                    $fecha = (Get-Item $dist).LastWriteTime.ToString("dd/MM HH:mm")
                    Write-Host "    build del $fecha (para rehacerlo: pnpm --filter @daimon/shell build)"
                }
                $vite = Join-Path $repo "apps/shell/node_modules/vite/bin/vite.js"
                $node = (Get-Command node).Source
                # vite preview busca `dist` y vite.config.ts desde el DIRECTORIO DE
                # TRABAJO: con la raíz del repo servía ./dist (que no existe), el
                # puerto abría igual y la app quedaba en 404 con status en verde.
                # El `pnpm --filter` del bash ya deja al proceso en el paquete.
                $ok = Start-Background "shell" $node @(
                    ('"' + $vite + '"'), "preview", "--host", "127.0.0.1", "--port", [string]$port
                ) (Join-Path $repo "apps/shell") @{}
            }
        }
    } catch {
        Write-Host "  ${label}: $($_.Exception.Message)"
        return 1
    }
    if ($ok) { return 0 }
    return 1
}

function Wait-For {
    param([string]$Svc)
    $port = Get-PortOf $Svc
    $label = Get-Label $Svc
    $secs = Get-WaitSecs $Svc
    $limite = (Get-Date).AddSeconds($secs)
    $proximo = (Get-Date).AddSeconds(8)
    $puedeListar = [bool](Get-Command Get-CimInstance -ErrorAction SilentlyContinue)
    while ((Get-Date) -lt $limite) {
        if (Test-Listening $port) {
            Write-Host "  ${label} arriba (:$port)"
            return $true
        }
        # Si ya no queda NINGÚN proceso suyo, no hay nada que esperar: el
        # binario o el modelo no están y el log lo dice. Aguantar el timeout
        # entero convierte un error legible en cinco minutos de pantalla muerta.
        if ($puedeListar -and (Get-Date) -ge $proximo) {
            $proximo = (Get-Date).AddSeconds(8)
            $pids = Get-ServicePids $Svc
            if ($null -ne $pids -and @($pids).Count -eq 0) {
                Write-Host "  ${label} no arrancó: $(Get-LogTail $Svc)"
                Write-Host "     (log completo: scripts/daimon.ps1 logs $Svc)"
                return $false
            }
        }
        Start-Sleep -Seconds 2
    }
    Write-Host "  ${label} NO levantó en ${secs}s — mirá: scripts/daimon.ps1 logs $Svc"
    return $false
}

# ---------------------------------------------------------------------------
# Subcomandos
# ---------------------------------------------------------------------------
function Invoke-SetupWorkbench {
    # Un clon recién bajado no tiene .env, y sin él los hosts arrancan sin
    # DAIMON_API_KEY: todo contesta 401 y el stack lo disfraza de "caído". Lo
    # genera su dueño, que es setup-workbench.py, no este script.
    $scriptSetup = Join-Path $PSScriptRoot "setup-workbench.py"
    $candidatos = @()
    $ultimoError = ""
    if ($env:DAIMON_PYTHON) { $candidatos += @{ Exe = $env:DAIMON_PYTHON; Previos = @() } }
    $venv = Join-Path $repo "services/host/.venv/Scripts/python.exe"
    if (Test-Path $venv) { $candidatos += @{ Exe = $venv; Previos = @() } }
    # `py` antes que `python`: en Windows el alias `python` sin instalación real
    # abre la Microsoft Store y se queda esperando.
    $py = Get-Command py -ErrorAction SilentlyContinue
    if ($py) { $candidatos += @{ Exe = $py.Source; Previos = @("-3") } }
    $python = Get-Command python -ErrorAction SilentlyContinue
    if ($python) { $candidatos += @{ Exe = $python.Source; Previos = @() } }
    foreach ($candidato in $candidatos) {
        try {
            $argumentos = @()
            $argumentos += $candidato.Previos
            $argumentos += @($scriptSetup, "--no-prompt")
            & $candidato.Exe @argumentos
            if ($LASTEXITCODE -eq 0) { return $true }
        } catch {
            # Se prueba el siguiente intérprete; si no queda ninguno, el error
            # se reporta abajo en vez de desaparecer.
            $ultimoError = $_.Exception.Message
        }
    }
    if ($ultimoError) {
        Write-Host "  último error al invocar Python: $ultimoError"
    }
    return $false
}

function Invoke-Up {
    Write-Host "Levantando Daimon…"
    if (-not (Test-Path $envFile)) {
        Write-Host "  primer arranque: generando services/host/.env…"
        if (-not (Invoke-SetupWorkbench)) {
            Write-Host "  no se pudo generar el .env; el stack no arrancaría sano"
            return 1
        }
    }
    # Sólo se espera a lo que se intentó arrancar: Start-One devuelve 2 cuando
    # se saltea un servicio a propósito, y esperar su puerto imprimía un "no
    # arrancó" vacío por algo que nadie había arrancado.
    $pendientes = @()
    foreach ($svc in (Get-Services)) {
        if ((Start-One $svc) -eq 0) { $pendientes += $svc }
    }
    Write-Host ""
    foreach ($svc in $pendientes) {
        Wait-For $svc | Out-Null
    }
    Write-Host ""
    return (Invoke-Status)
}

# La línea de comando del proceso, si se puede leer. $null = no se pudo mirar.
function Get-CommandLineOf {
    param([int]$ProcessId)
    if (-not (Get-Command Get-CimInstance -ErrorAction SilentlyContinue)) { return $null }
    try {
        $proceso = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction Stop
        if ($proceso) { return [string]$proceso.CommandLine }
    } catch {
        # Sin acceso a la línea de comando no se puede afirmar que sea nuestro.
    }
    return $null
}

# Si el dueño del puerto es de verdad el servicio de Daimon. El bash mata por
# patrón anclado; acá se mata por PUERTO, así que antes del taskkill /T hay que
# confirmar que el proceso de ese puerto es NUESTRO: con el puerto ocupado por
# otra app (o por otro llama-server), el /T se llevaba todo su árbol.
function Test-OwnService {
    param([string]$Svc, [int]$ProcessId)
    $patron = Get-PatternOf $Svc
    if (-not $patron) { return $false }
    $linea = Get-CommandLineOf $ProcessId
    if (-not $linea) { return $false }
    return (Test-ServiceCommand $Svc $linea (Get-PortOf $Svc))
}

function Invoke-Taskkill {
    param([int]$Proceso)
    $ErrorActionPreference = "Continue"  # se queja por la salida de errores si un hijo ya se había ido
    & taskkill /T /F /PID $Proceso 2>&1 | ForEach-Object { Write-Host ("    " + $_) }
}

function Invoke-Down {
    Write-Host "Parando Daimon…"
    # Ollama no se para (no es de Daimon), pero lo que cargó el chat sale de memoria.
    if ((Get-Services) -contains "llm" -and (Resolve-LlmProvider) -eq "ollama") { Invoke-OllamaUnloadAll }
    foreach ($svc in (Get-Services)) {
        $port = Get-PortOf $svc
        $dueno = Get-OwnerPid $port
        # Nunca el PID 0/4 (System/Idle) ni este mismo proceso: taskkill /T los
        # arrastraría con todo lo que cuelga de ellos. Y nunca un proceso ajeno
        # al servicio: un puerto ocupado por otra app no es de Daimon.
        if ($null -ne $dueno -and $dueno -gt 4 -and $dueno -ne $PID) {
            if (-not (Test-OwnService $svc $dueno)) {
                Write-Host "  $(Get-Label $svc): el PID $dueno de :$port no es de Daimon (o no se pudo verificar); no lo toco"
                continue
            }
            try {
                Invoke-Taskkill $dueno
                if ($LASTEXITCODE -eq 0) {
                    Write-Host "  $(Get-Label $svc) parado (PID $dueno)"
                } else {
                    Write-Host "  $(Get-Label $svc): taskkill devolvió $LASTEXITCODE para el PID $dueno"
                }
            } catch {
                Write-Host "  $(Get-Label $svc): no pude matar el PID $dueno — $($_.Exception.Message)"
            }
        } else {
            Write-Host "  $(Get-Label $svc) no estaba corriendo"
        }
    }
    Start-Sleep -Seconds 3
    foreach ($svc in (Get-Services)) {
        $port = Get-PortOf $svc
        if (Test-Listening $port) {
            $dueno = Get-OwnerPid $port
            Write-Host "  AVISO: $(Get-Label $svc) sigue escuchando en :$port (PID $dueno)"
        }
    }
    return 0
}

# El primer archivo de código de host-rs más nuevo que su binario, o nada. Copia
# de hostrs_stale_source() de scripts/daimon: `up` no recompila, y con el binario
# viejo arranca el viejo sin que nada lo diga.
function Get-HostRsStaleSource {
    $dir = Join-Path $repo "services/host-rs"
    $bin = Join-Path $dir "target/release/host-rs.exe"
    # Sin binario no hay con qué comparar: ese caso lo avisa el arranque.
    if (-not (Test-Path $bin)) { return $null }
    $hecho = (Get-Item $bin).LastWriteTimeUtc
    $target = (Join-Path $dir "target") + [IO.Path]::DirectorySeparatorChar
    $nuevo = Get-ChildItem -Path $dir -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object {
            ($_.Extension -eq ".rs" -or $_.Name -eq "Cargo.toml" -or $_.Name -eq "Cargo.lock") -and
            -not $_.FullName.StartsWith($target) -and
            $_.LastWriteTimeUtc -gt $hecho
        } | Select-Object -First 1
    if ($nuevo) { return $nuevo.FullName.Substring($repo.Length + 1).Replace("\", "/") }
    return $null
}

function Invoke-Status {
    Write-Host "Estado:"
    $algunoCaido = 0
    $shellAjeno = $false
    foreach ($svc in (Get-Services)) {
        $port = Get-PortOf $svc
        $label = Get-Label $svc
        if ($svc -eq "llm" -and (Resolve-LlmProvider) -eq "ollama") {
            try {
                Invoke-RestMethod -TimeoutSec 3 -Uri ((Get-OllamaUrl) + "/api/version") | Out-Null
                Write-Host ("  [ok] {0,-34} :{1,-5} externo, en memoria: {2}" -f "Ollama", (Get-OllamaPort), ((Get-OllamaLoaded) -join " "))
            } catch {
                Write-Host ("  [--] {0,-34} :{1,-5} no responde" -f "Ollama", (Get-OllamaPort))
                $algunoCaido = 1
            }
            continue
        }
        if (Test-Listening $port) {
            $dueno = Get-OwnerPid $port
            # Mismo criterio que Start-One: ajeno sólo con la línea de comando
            # leída que no matchea el patrón.
            $linea = $null
            if ($dueno) { $linea = Get-CommandLineOf $dueno }
            if ($dueno -and $linea -and -not (Test-OwnService $svc $dueno)) {
                Write-Host ("  [--] {0,-34} :{1,-5} lo ocupa un proceso ajeno (PID {2}) — NO es Daimon" -f $label, $port, $dueno)
                if ($svc -eq "shell") { $shellAjeno = $true }
                $algunoCaido = 1
            } elseif ($dueno) {
                Write-Host ("  [ok] {0,-34} :{1,-5} PID {2}" -f $label, $port, $dueno)
            } else {
                Write-Host ("  [ok] {0,-34} :{1,-5}" -f $label, $port)
            }
        } else {
            $problema = Get-ServiceProblem $svc
            if (-not $problema -and $svc -eq "shell") {
                $dist = Join-Path $repo "apps/shell/dist/index.html"
                if (-not (Test-Path $dist)) { $problema = "sin build todavía (up lo compila)" }
            }
            if ($problema) {
                Write-Host ("  [--] {0,-34} :{1,-5} caído — {2}" -f $label, $port, $problema)
            } else {
                Write-Host ("  [--] {0,-34} :{1,-5} caído" -f $label, $port)
            }
            $algunoCaido = 1
        }
    }

    $viejo = Get-HostRsStaleSource
    if ($viejo) {
        Write-Host ""
        Write-Host "  [!!] host-rs: el binario es más viejo que su código ($viejo)."
        Write-Host "       Recompilalo con: cargo build --release -j 2 (en services/host-rs), y después: scripts/daimon.ps1 restart"
    }

    $pythonPort = Get-PortOf "host"
    if (Test-Listening $pythonPort) {
        Write-Host ""
        # /health sólo repite el último sondeo de misMEM: sin el probe_now, un
        # misMEM recién arrancado sale "no responde" sin haber sido consultado.
        try {
            Invoke-WebRequest -UseBasicParsing -TimeoutSec 8 `
                -Uri ("http://127.0.0.1:$pythonPort/v1/memory/status?probe_now=true") | Out-Null
        } catch {
            Write-Host "  host-python: el probe de misMEM no respondió — $($_.Exception.Message)"
        }
        try {
            $respuesta = Invoke-WebRequest -UseBasicParsing -TimeoutSec 8 `
                -Uri ("http://127.0.0.1:$pythonPort/health")
            $datos = $respuesta.Content | ConvertFrom-Json
            if ($datos.local_backend_status) {
                Write-Host ("  modelo : " + $datos.local_backend_status)
            }
            if ($datos.cloud_model) {
                Write-Host ("  nube   : " + $datos.cloud_model)
            } else {
                Write-Host "  nube   : sin configurar"
            }
            $memoria = $false
            if ($datos.memory) { $memoria = [bool]$datos.memory.reachable }
            if ($memoria) {
                Write-Host "  misMEM : conectada"
            } else {
                Write-Host "  misMEM : no responde"
            }
        } catch {
            Write-Host "  host-python: /health no respondió — $($_.Exception.Message)"
        }
    }

    $perfil = Get-RagProfile
    Write-Host ("  perfil RAG: " + $perfil + " (" + $script:RagProfileReason + ")")
    Write-Host ("  datos: " + (Resolve-DataDir))
    Write-Host ("  script de voz: " + (Resolve-VoiceScript))
    $modeloLocal = Resolve-LlmProvider
    if ($modeloLocal -eq "ollama") { $modeloLocal = "ollama (" + (Resolve-OllamaModel) + ")" }
    if (Test-NucleoOn) {
        # Lo que de verdad recibe el host con el núcleo, igual que el bash.
        Write-Host ("  modelo local: núcleo (charla daimon-charla en :" + (Get-PortOf "nucleo") + ", sin pensar)")
        Write-Host ("  ventana de la charla: " + (Resolve-CharlaCtx))
        Write-Host ("  modelo de código: fijo en :" + (Get-PortOf "llm") + " (" + (Get-CodeModelConfig) + ")")
    } else {
        Write-Host ("  modelo local: " + $modeloLocal)
        Write-Host ("  ventana del modelo: " + (Resolve-ModelCtx))
        Write-Host ("  pensamiento del modelo: " + (Resolve-LlmThinking))
    }
    Write-Host ("  modelo de oído: " + (Resolve-WhisperModel))
    # Con el shell en manos de un proceso ajeno, la URL señalaría la web de
    # otro proyecto: no imprimirla.
    if (-not $shellAjeno -and -not $PAQUETE -and (Test-Listening (Get-PortOf "shell"))) {
        Write-Host ""
        Write-Host ("  la app: http://127.0.0.1:" + (Get-PortOf "shell") + "/")
    }
    return $algunoCaido
}

# Auditoría: qué procesos considera SUYOS `down`. En Windows se mata por el
# dueño del puerto (taskkill /T /F), no por patrón, así que esto lista exactamente
# los PID que `down` tocaría y avisa si alguno fuera del sistema.
function Invoke-Pids {
    $peligro = 0
    foreach ($svc in (Get-Services)) {
        $dueno = Get-OwnerPid (Get-PortOf $svc)
        $texto = "—"
        if ($dueno) { $texto = [string]$dueno }
        Write-Host ("  {0,-34} {1}" -f (Get-Label $svc), $texto)
        if ($null -ne $dueno -and ($dueno -le 4 -or $dueno -eq $PID)) {
            Write-Host "     PELIGRO: $dueno no es un servicio de Daimon"
            $peligro = 1
        } elseif ($null -ne $dueno -and -not (Test-OwnService $svc $dueno)) {
            # `down` ya no lo tocaría; que se vea igual, para saber que el puerto está ajeno.
            Write-Host "     AJENO: $dueno no parece de Daimon; down no lo tocaría"
        }
    }
    Write-Host ""
    if ($peligro -eq 0) {
        Write-Host "  seguro: los PID son los dueños de los puertos de Daimon"
    } else {
        Write-Host "  INSEGURO"
    }
    return $peligro
}

# Para UN servicio y espera a que suelte el puerto. 0 = quedó parado (o no corría), 1 = no se pudo.
# Nunca un proceso ajeno: un puerto ocupado por otra app no es de Daimon.
function Stop-OneService {
    param([string]$Svc, [int]$Segundos)
    $port = Get-PortOf $Svc
    $label = Get-Label $Svc
    $dueno = Get-OwnerPid $port
    if ($null -eq $dueno -or $dueno -le 4 -or $dueno -eq $PID) {
        Write-Host "  ${label} no estaba corriendo"
        return 0
    }
    if (-not (Test-OwnService $Svc $dueno)) {
        Write-Host "  ${label}: el PID $dueno de :$port no es de Daimon; no lo toco"
        return 1
    }
    try {
        Invoke-Taskkill $dueno
    } catch {
        Write-Host "  ${label}: no pude matar el PID $dueno — $($_.Exception.Message)"
    }
    $limite = (Get-Date).AddSeconds($Segundos)
    while ((Test-Listening $port) -and ((Get-Date) -lt $limite)) { Start-Sleep -Milliseconds 500 }
    if (Test-Listening $port) {
        Write-Host "  ${label} sigue en :$port a los $Segundos s (PID $dueno)"
        return 1
    }
    Write-Host "  ${label} parado (PID $dueno)"
    return 0
}

# Para el modelo de código o el núcleo sin tocar el resto, igual que el bash.
function Invoke-StopOne {
    param([string]$Svc)
    if ($Svc -ne "llm" -and $Svc -ne "nucleo") {
        [Console]::Error.WriteLine("stop-one sólo sabe parar: llm o nucleo")
        return 2
    }
    return (Stop-OneService $Svc 30)
}

# Reinicia UN servicio: whisper (lo usa el host cuando en Cerebro → Modelos se elige otro oído), llm
# o nucleo. Un host no: tiraría el chat. En el bash, un código apagado por el traje no se levanta; el
# traje no corre en Windows, así que acá ese caso no existe.
function Invoke-RestartOne {
    param([string]$Svc)
    if ($Svc -ne "whisper" -and $Svc -ne "llm" -and $Svc -ne "nucleo") {
        [Console]::Error.WriteLine("restart-one sólo sabe reiniciar: whisper, llm o nucleo")
        return 2
    }
    $segundos = 30
    if ($Svc -eq "whisper") { $segundos = 15 }
    if ((Stop-OneService $Svc $segundos) -ne 0) { return 1 }
    if ((Start-One $Svc) -ne 0) { return 1 }
    if (Wait-For $Svc) { return 0 }
    return 1
}

function Invoke-Logs {
    param([string]$Svc)
    $archivos = @()
    if ($Svc) {
        foreach ($candidato in @((Join-Path $run "$Svc.log"), (Join-Path $run "$Svc.err.log"))) {
            if (Test-Path $candidato) { $archivos += $candidato }
        }
        if ($archivos.Count -eq 0) {
            [Console]::Error.WriteLine("no hay logs para '$Svc' en $run")
            return 1
        }
    } else {
        $archivos = @(Get-ChildItem -Path (Join-Path $run "*.log") -ErrorAction SilentlyContinue |
            Sort-Object Name | ForEach-Object { $_.FullName })
        if ($archivos.Count -eq 0) {
            [Console]::Error.WriteLine("no hay logs en $run")
            return 1
        }
    }
    # Get-Content -Wait no sigue varios archivos de forma fiable en 5.1: un job
    # por archivo y se recogen en un bucle hasta Ctrl+C.
    $trabajos = @()
    foreach ($archivo in $archivos) {
        $trabajos += Start-Job -ScriptBlock {
            param($ruta)
            Get-Content -Path $ruta -Encoding UTF8 -Wait -Tail 40
        } -ArgumentList $archivo
    }
    try {
        while ($true) {
            foreach ($trabajo in $trabajos) { Receive-Job -Job $trabajo }
            Start-Sleep -Milliseconds 500
        }
    } finally {
        foreach ($trabajo in $trabajos) {
            Stop-Job -Job $trabajo -ErrorAction SilentlyContinue
            Remove-Job -Job $trabajo -Force -ErrorAction SilentlyContinue
        }
    }
}

# Prepara el entorno que el host hereda: secretos locales, GitHub client id,
# helper de mismem y spores. Antes vivia repartido entre start-daimon-prod.ps1
# y las variables del perfil del usuario; ahora es un paso del orquestador y
# solo corre en up/restart para no ralentizar status, logs o pids.
function Initialize-StartEnvironment {
    if ($PAQUETE) { return }
    $secrets = Join-Path $PSScriptRoot ".daimon-secrets.ps1"
    if (Test-Path $secrets) {
        . $secrets
    }

    if (-not $env:DAIMON_GITHUB_CLIENT_ID) {
        try {
            $gh = Get-ItemPropertyValue -Path "HKCU:\Environment" -Name "DAIMON_GITHUB_CLIENT_ID" -ErrorAction Stop
            if ($gh) { $env:DAIMON_GITHUB_CLIENT_ID = [string]$gh }
        } catch {
            # Sin client id, el flujo OAuth de GitHub queda deshabilitado.
        }
    }

    if (-not $env:DAIMON_MISMEM_AUTH) {
        $repo = Split-Path -Parent $PSScriptRoot
        $python = Join-Path $repo "services/host/.venv/Scripts/python.exe"
        if (-not (Test-Path $python)) { $python = "python" }
        $mismemScript = Join-Path $PSScriptRoot "mismem_env.py"
        if (Test-Path $mismemScript) {
            $lineas = @()
            try { $lineas = @(Get-ProgramOutput $python @($mismemScript)) } catch { $lineas = @() }
            if ($lineas.Count -ge 2 -and $lineas[1]) {
                $env:DAIMON_MISMEM_URL = [string]$lineas[0]
                $env:DAIMON_MISMEM_AUTH = [string]$lineas[1]
            } else {
                Write-Host "AVISO: el host arranca SIN memoria persistente (mismem no disponible)" -ForegroundColor Yellow
            }
        }
    }

    if (-not $env:DAIMON_PARASITCORTEX_ROOT) {
        $cortex = Join-Path $HOME "Documents/ParasitCortex"
        if (Test-Path $cortex) { $env:DAIMON_PARASITCORTEX_ROOT = $cortex }
    }

    $spores = Join-Path $HOME ".local/share/daimon/models/spores-instruct"
    if ((Test-Path $spores) -and -not $env:DAIMON_SPORE_EXPERT) {
        $env:DAIMON_SPORE_EXPERT = "1"
        $env:DAIMON_SPORE_EXPERT_DIR = $spores
        Write-Host "[spores] experto local disponible: $spores" -ForegroundColor Cyan
    }
}

# ---------------------------------------------------------------------------
# Despacho
# ---------------------------------------------------------------------------
$cmd = "up"
if ($args.Count -ge 1 -and $args[0]) { $cmd = [string]$args[0] }

$codigo = 0
try {
    switch ($cmd) {
        "up" { Initialize-StartEnvironment; $codigo = Invoke-Up }
        "pids" { $codigo = Invoke-Pids }
        "down" { $codigo = Invoke-Down }
        "restart" {
            Initialize-StartEnvironment
            $codigo = Invoke-Down
            Start-Sleep -Seconds 3
            $codigo = Invoke-Up
        }
        "restart-one" {
            if ($args.Count -ge 2) {
                $codigo = Invoke-RestartOne ([string]$args[1])
            } else {
                $codigo = Invoke-RestartOne ""
            }
        }
        "stop-one" {
            if ($args.Count -ge 2) {
                $codigo = Invoke-StopOne ([string]$args[1])
            } else {
                $codigo = Invoke-StopOne ""
            }
        }
        "status" { $codigo = Invoke-Status }
        "logs" {
            if ($args.Count -ge 2) {
                $codigo = Invoke-Logs ([string]$args[1])
            } else {
                $codigo = Invoke-Logs ""
            }
        }
        default {
            [Console]::Error.WriteLine("uso: daimon.ps1 {up|down|restart|restart-one whisper|llm|nucleo|stop-one llm|nucleo|status|pids|logs [llm|embed|helper|nucleo|hostrs|host|rag|voice|whisper|shell]}")
            [Console]::Error.WriteLine("     DAIMON_SERVICES=a,b limita el arranque a esos servicios (p.ej. DAIMON_SERVICES=llm,hostrs,host,shell)")
            $codigo = 2
        }
    }
} catch {
    Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
    $codigo = 1
}
exit $codigo
