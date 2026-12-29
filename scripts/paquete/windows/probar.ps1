# Prueba el instalador en un Windows descartable: probar.ps1 <instalador> [nombre de usuario nuevo]
#
# Como alguien que nunca tuvo nada de esto: sin Python, git ni las bibliotecas de Visual C++. Lo instala, lo usa
# (ensayo.py), lo cierra y lo abre, lo actualiza y lo saca. Con un nombre crea esa persona, que no es
# administradora, y lo hace todo como ella. Deja las capturas y los registros en `prueba`.
param([Parameter(Mandatory)][string]$Instalador, [string]$Usuario)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
. (Join-Path $PSScriptRoot "probar-comun.ps1")
$Instalador = (Resolve-Path $Instalador).Path
$esAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole("Administrators")

$modulos = "$env:ProgramFiles\WindowsPowerShell\Modules"
$losDeWindows = "$modulos;$env:SystemRoot\system32\WindowsPowerShell\v1.0\Modules"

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
    # Y los módulos de PowerShell que trae Windows: esta máquina tiene cientos más.
    Rename-Item $modulos "Modules.guardados"
    New-Item -ItemType Directory $modulos | Out-Null
    foreach ($modulo in "Microsoft.PowerShell.Operation.Validation", "PackageManagement", "Pester", "PowerShellGet", "PSReadline") {
        Copy-Item "$modulos.guardados\$modulo" $modulos -Recurse -ErrorAction Ignore
    }
    [Environment]::SetEnvironmentVariable("PSModulePath", $losDeWindows, "Machine")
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
$env:PSModulePath = $losDeWindows
# Para poder escribir en la ventana desde ensayo.py.
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"

$P = "$env:LOCALAPPDATA\daimon-app\programa"
$python = "$P\services\host\.venv\Scripts\python.exe"

function Ensayar([string]$Titulo, [string[]]$Pasos, [string]$Con = $python) {
    $env:ENSAYO_CAPTURA = "$prueba\ventana-$Titulo.png"
    & $Con -X utf8 "$repo\scripts\paquete\ensayo.py" $P @Pasos 2>&1 | Out-Host
    if ($LASTEXITCODE) { $script:fallas++ }
}
function Get-Vivos { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$P\*" }) }
# Lo que guardó la persona. Las bases abiertas tienen además archivos de paso, que se van al cerrarlas.
function Get-Datos { @((Get-ChildItem "$env:LOCALAPPDATA\daimon-app\datos" -Recurse -File).FullName -notmatch '-(wal|shm|journal)$') }
function Guardar-Registros([string]$Nombre) {
    $destino = New-Item -ItemType Directory -Force "$prueba\registros-$Nombre"
    Copy-Item "$P\.daimon-runtime\run\*.log" $destino -ErrorAction Ignore
}

Paso "instalar, como $env:USERNAME en $casa (administradora: $esAdmin)"
$salida = Correr $Instalador "/SILENT /SUPPRESSMSGBOXES /NORESTART /LOG=`"$prueba\instalar.txt`""
Ver "instalador" ($salida -like "0 *") $salida
if (-not (Test-Path $python)) { "no está $python"; Get-Content "$prueba\instalar.txt" -Tail 30; exit 1 }
# El instalador ya la está abriendo, y quien no espera le hace clic también al ícono.
Start-Process "$P\Daimon.exe"
$reloj = [Diagnostics.Stopwatch]::StartNew()
while (-not (Get-Process Daimon -ErrorAction Ignore | Where-Object MainWindowHandle) -and $reloj.Elapsed.TotalSeconds -lt 180) { Start-Sleep -Milliseconds 300 }
Ver "aparece la ventana" ($reloj.Elapsed.TotalSeconds -lt 180) ("a los {0:N0} s de instalado" -f $reloj.Elapsed.TotalSeconds)
Start-Sleep 2
Foto "abriendo"
Ensayar "recien-instalado" "abre"
Start-Sleep 5
Foto "recien-instalado"
Ver "una sola ventana" (@(Get-Process Daimon -ErrorAction Ignore).Count -eq 1)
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
# Con uno solo hacia la red, Windows le muestra a la persona el cartel del firewall.
$suyos = @((Get-Vivos).ProcessId)
$afuera = @(netstat.exe -ano | Where-Object { $_ -match "^\s*TCP\s+(\S+)\s+\S+\s+LISTENING\s+(\d+)" -and [int]$matches[2] -in $suyos } |
        ForEach-Object { ($_.Trim() -split "\s+")[1] })
Ver "nada escucha fuera de esta PC" ($afuera -and -not ($afuera -notmatch "^(127\.|\[::1\])")) ($afuera -join ", ")
$env_antes = Get-FileHash "$P\services\host\.env"
$datos = Get-Datos

Paso "apagarlo y volver a abrirlo, sin preparar y con dos clics seguidos"
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$P\scripts\apagar.ps1" $P | Out-Host
Ver "no queda nada prendido" (-not (Get-Vivos)) ((Get-Vivos).Name -join ", ")
Remove-Item "$P\.daimon-runtime\VERSION"
1..2 | ForEach-Object { Start-Process "$P\Daimon.exe" }
Ensayar "reabierto" "abre", "servicios", "voz"
Ver "una sola ventana" (@(Get-Process Daimon -ErrorAction Ignore).Count -eq 1)

Paso "actualizarlo con su botón"
# Con otro Python: el de la app se reemplaza, y antes el instalador corta a quien lo esté usando.
$aparte = "$env:TEMP\python-aparte"
robocopy (Split-Path $python) $aparte /E /XD site-packages /NFL /NDL /NJH /NJS /NP | Out-Null
$env:ENSAYO_PAQUETE = $Instalador
$ventana_antes = (Get-Process Daimon).Id
Ensayar "boton" "boton" "$aparte\python.exe"
Ensayar "actualizado" "abre", "servicios", "voz"
$ventana_ahora = @(Get-Process Daimon -ErrorAction Ignore).Id
Ver "una sola ventana, y es otra" ($ventana_ahora.Count -eq 1 -and $ventana_ahora[0] -ne $ventana_antes) "$ventana_antes → $ventana_ahora"
Foto "actualizado"
Ver "las claves y los puertos siguen" ((Get-FileHash "$P\services\host\.env").Hash -eq $env_antes.Hash)
$faltan = @($datos | Where-Object { -not (Test-Path -LiteralPath $_) })
Ver "sus datos siguen" ($datos -and -not $faltan) "$($datos.Count) archivos; faltan: $($faltan -join ', ')"
Guardar-Registros "actualizado"

Paso "sacarlo"
$salida = Correr "$P\unins000.exe" "/SILENT /SUPPRESSMSGBOXES /NORESTART /LOG=`"$prueba\sacar.txt`""
Ver "desinstalador" ($salida -like "0 *") $salida
Ver "no queda nada prendido" (-not (Get-Vivos)) ((Get-Vivos).Name -join ", ")
Ver "el programa ya no está" (-not (Test-Path "$P\Daimon.exe") -and -not (Test-Path $python))
Ver "sus datos quedan" (Test-Path "$env:LOCALAPPDATA\daimon-app\datos")
"queda: $((Get-ChildItem $P -ErrorAction Ignore).Name -join ', ')"
"accesos directos: $((Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs", ([Environment]::GetFolderPath('Desktop')) -Filter "Daimon*").Name -join ', ')"

if ($esAdmin) { Mirar-Virus $Instalador }

Paso "fallas: $script:fallas"
exit [int]($script:fallas -gt 0)
