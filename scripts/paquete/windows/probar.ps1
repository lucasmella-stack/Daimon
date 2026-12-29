# Prueba el instalador en un Windows descartable: probar.ps1 <instalador> [nombre de usuario nuevo]
#
# Como alguien que nunca tuvo nada de esto: sin Python, git ni las bibliotecas de Visual C++. Lo instala, lo usa
# (ensayo.py), lo cierra y lo abre, lo actualiza y lo saca. Con un nombre crea esa persona, que no es
# administradora, y lo hace todo como ella. Deja las capturas y los registros en `prueba`.
param([Parameter(Mandatory)][string]$Instalador, [string]$Usuario)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$repo = (Resolve-Path (Join-Path $PSScriptRoot "../../..")).Path
$prueba = (New-Item -ItemType Directory -Force (Join-Path $repo "prueba")).FullName
$Instalador = (Resolve-Path $Instalador).Path
$esAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole("Administrators")

if ($esAdmin) {
    # Las que instala Visual C++ y un Windows nuevo no trae: si Daimon las necesita, tiene que llevarlas él.
    foreach ($nombre in "vcruntime140", "vcruntime140_1", "msvcp140", "msvcp140_1", "msvcp140_2", "concrt140", "vcomp140") {
        $dll = "$env:SystemRoot\System32\$nombre.dll"
        if (Test-Path $dll) {
            takeown /f $dll /a | Out-Null
            icacls $dll /grant "*S-1-5-32-544:F" | Out-Null
            Move-Item $dll "$dll.guardada" -Force
        }
    }
    "sin Visual C++: quedan $(@(Get-ChildItem "$env:SystemRoot\System32\*140*.dll" | Where-Object Name -notlike '*clr0400*').Name -join ', ')"
}

if ($Usuario) {
    $clave = ConvertTo-SecureString "aA1!$([guid]::NewGuid().ToString('N'))" -AsPlainText -Force
    New-LocalUser $Usuario -Password $clave | Out-Null
    Add-LocalGroupMember Users $Usuario -ErrorAction Ignore
    icacls $repo /grant "${Usuario}:(OI)(CI)M" /T /C /Q | Out-Null
    $como = [pscredential]::new($Usuario, $clave)
    $pwsh = (Get-Process -Id $PID).Path
    $hijo = Start-Process $pwsh -Credential $como -LoadUserProfile -WorkingDirectory $repo -PassThru `
        -ArgumentList "-NoProfile", "-File", "`"$PSCommandPath`"", "`"$Instalador`"" `
        -RedirectStandardOutput "$prueba\salida.txt" -RedirectStandardError "$prueba\errores.txt"
    $null = $hijo.Handle
    $hijo.WaitForExit()
    Get-Content "$prueba\salida.txt", "$prueba\errores.txt" -Encoding utf8
    exit $hijo.ExitCode
}

# El entorno de una persona: lo que trae Windows, sin lo que esta máquina tiene puesto para compilar.
$propias = "^(SystemRoot|SystemDrive|windir|ComSpec|PATHEXT|OS|ProgramData|ALLUSERSPROFILE|PUBLIC|COMPUTERNAME|SESSIONNAME|NUMBER_OF_PROCESSORS|PROCESSOR_\w+|(Common)?Program(Files|W6432).*)$"
Get-ChildItem Env: | Where-Object Name -notmatch $propias | ForEach-Object { Remove-Item "Env:$($_.Name)" }
$casa = [Environment]::GetFolderPath("UserProfile")
$env:USERNAME = [Environment]::UserName
$env:USERPROFILE = $casa
$env:HOMEDRIVE = Split-Path -Qualifier $casa
$env:HOMEPATH = Split-Path -NoQualifier $casa
$env:LOCALAPPDATA = "$casa\AppData\Local"
$env:APPDATA = "$casa\AppData\Roaming"
$env:TEMP = $env:TMP = (New-Item -ItemType Directory -Force "$env:LOCALAPPDATA\Temp").FullName
$env:PATH = "$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\Wbem;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
# Para poder escribir en la ventana desde ensayo.py.
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"

$P = "$env:LOCALAPPDATA\daimon-app\programa"
$python = "$P\services\host\.venv\Scripts\python.exe"
$script:fallas = 0

function Paso([string]$Que) { Write-Host "`n==> [$(Get-Date -Format HH:mm:ss)] $Que" }
function Ver([string]$Que, [bool]$Bien, [string]$Detalle = "") {
    if (-not $Bien) { $script:fallas++ }
    Write-Host ("{0,-6} {1}  {2}" -f $(if ($Bien) { "bien" } else { "FALLA" }), $Que, $Detalle)
}
function Correr([string]$Exe, [string]$Con) {
    # Sin `-Wait`: ese espera también a lo que el instalador deja abierto, o sea a Daimon.
    $reloj = [Diagnostics.Stopwatch]::StartNew()
    $proceso = Start-Process $Exe $Con -PassThru
    $null = $proceso.Handle
    if (-not $proceso.WaitForExit(600000)) { throw "$Exe no termina" }
    "{0} en {1:N0} s" -f $proceso.ExitCode, $reloj.Elapsed.TotalSeconds
}
function Ensayar([string]$Titulo, [string[]]$Pasos) {
    $env:ENSAYO_CAPTURA = "$prueba\ventana-$Titulo.png"
    & $python -X utf8 "$repo\scripts\paquete\ensayo.py" $P @Pasos 2>&1 | Out-Host
    if ($LASTEXITCODE) { $script:fallas++ }
}
function Foto([string]$Nombre) {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $marco = [Windows.Forms.Screen]::PrimaryScreen.Bounds
    $foto = [Drawing.Bitmap]::new($marco.Width, $marco.Height)
    [Drawing.Graphics]::FromImage($foto).CopyFromScreen($marco.Location, [Drawing.Point]::Empty, $marco.Size)
    $foto.Save("$prueba\$Nombre.png")
}
function Get-Vivos { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$P\*" }) }
function Guardar-Registros([string]$Nombre) {
    $destino = New-Item -ItemType Directory -Force "$prueba\registros-$Nombre"
    Copy-Item "$P\.daimon-runtime\run\*.log" $destino -ErrorAction Ignore
}

Paso "instalar, como $env:USERNAME en $casa (administradora: $esAdmin)"
$salida = Correr $Instalador "/SILENT /SUPPRESSMSGBOXES /NORESTART /LOG=`"$prueba\instalar.txt`""
Ver "instalador" ($salida -like "0 *") $salida
if (-not (Test-Path $python)) { "no está $python"; Get-Content "$prueba\instalar.txt" -Tail 30; exit 1 }
Ensayar "recien-instalado" "abre"
Start-Sleep 5
Foto "recien-instalado"
if ($script:fallas) {
    # Lo demás fallaría por lo mismo, de a tres minutos por paso.
    Guardar-Registros "no-abrio"
    Get-ChildItem "$prueba\registros-no-abrio" | Where-Object Length | ForEach-Object { "`n--- $($_.Name)"; Get-Content $_ -Tail 40 -Encoding utf8 }
    exit 1
}

Paso "usarlo"
Ensayar "en-uso" @()
Foto "en-uso"
Guardar-Registros "uso"
$env_antes = Get-FileHash "$P\services\host\.env"
$charlas = (Get-ChildItem "$env:LOCALAPPDATA\daimon-app\datos" -Recurse -File).Count

Paso "apagarlo y volver a abrirlo"
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$P\scripts\apagar.ps1" $P | Out-Host
Ver "no queda nada prendido" (-not (Get-Vivos)) ((Get-Vivos).Name -join ", ")
Start-Process "$P\Daimon.exe"
Ensayar "reabierto" "abre", "servicios", "voz"

Paso "actualizarlo con la app abierta"
$salida = Correr $Instalador "/SILENT /SUPPRESSMSGBOXES /NORESTART /LOG=`"$prueba\actualizar.txt`""
Ver "instalador" ($salida -like "0 *") $salida
Ensayar "actualizado" "abre", "servicios", "voz"
Ver "las claves y los puertos siguen" ((Get-FileHash "$P\services\host\.env").Hash -eq $env_antes.Hash)
Ver "sus datos siguen" ((Get-ChildItem "$env:LOCALAPPDATA\daimon-app\datos" -Recurse -File).Count -ge $charlas) "$charlas archivos"
Guardar-Registros "actualizado"

Paso "sacarlo"
$salida = Correr "$P\unins000.exe" "/SILENT /SUPPRESSMSGBOXES /NORESTART /LOG=`"$prueba\sacar.txt`""
Ver "desinstalador" ($salida -like "0 *") $salida
Ver "no queda nada prendido" (-not (Get-Vivos)) ((Get-Vivos).Name -join ", ")
Ver "el programa ya no está" (-not (Test-Path "$P\Daimon.exe") -and -not (Test-Path $python))
Ver "sus datos quedan" (Test-Path "$env:LOCALAPPDATA\daimon-app\datos")
"queda: $((Get-ChildItem $P -ErrorAction Ignore).Name -join ', ')"
"accesos directos: $((Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs", ([Environment]::GetFolderPath('Desktop')) -Filter "Daimon*").Name -join ', ')"

if ($esAdmin) {
    Paso "el antivirus de Windows"
    & "$env:ProgramFiles\Windows Defender\MpCmdRun.exe" -Scan -ScanType 3 -File $Instalador -DisableRemediation | Out-Host
    "salida $LASTEXITCODE (0: limpio)"
}

Paso "fallas: $script:fallas"
exit [int]($script:fallas -gt 0)
