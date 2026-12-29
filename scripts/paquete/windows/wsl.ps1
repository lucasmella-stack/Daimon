# Daimon en Windows, adentro de WSL (el Linux que trae Windows): lo prepara todo y lo abre.
#
# Lo corre el instalador (wsl.iss) en una ventana a la vista. Se puede correr de nuevo: usa lo que ya está y
# actualiza Daimon. Un Ubuntu 24.04 o más nuevo que la persona ya tenga se usa como está; si no hay, pone uno.
#   -Activar  la parte que pide permiso de administrador: instalar o actualizar WSL
#   -Sacar    saca Daimon de Ubuntu; Ubuntu y lo de la persona quedan
# Para probarlo sin nadie adelante: DAIMON_SIN_PREGUNTAS=1, y DAIMON_ORIGEN con otra dirección o un .deb.
param([switch]$Activar, [switch]$Sacar)

$ErrorActionPreference = "Stop"
$env:WSL_UTF8 = "1"
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { Write-Verbose "sin consola" }

# Para PowerShell `$UBUNTU` y `$ubuntu` son la misma variable: estos nombres no se repiten abajo.
$UBUNTU_NUEVO = "Ubuntu-24.04"
$PUBLICADO = "https://github.com/lucasmella-stack/Daimon/releases/latest/download"
$AYUDA = "https://github.com/lucasmella-stack/Daimon/issues"
$WSL_MINIMO = [version]"2.4.4"  # desde ésta `--no-launch` deja el Ubuntu listo para usar
$GIGAS = 6
$aca = $PSScriptRoot
$espanol = (Get-UICulture).TwoLetterISOLanguageName -eq "es"
$preguntar = -not $env:DAIMON_SIN_PREGUNTAS

function Decir([string]$Es, [string]$En) { if ($espanol) { $Es } else { $En } }
function Paso([string]$Es, [string]$En) { Write-Host "`n  $(Decir $Es $En)" -ForegroundColor White }

# Lo que contesta wsl.exe y con qué código. El viejo no conoce WSL_UTF8 y mete un cero entre letra y letra.
function Preguntar-Wsl([string[]]$Con) {
    $ErrorActionPreference = "Continue"
    $texto = (& wsl.exe @Con 2>$null | Out-String) -replace "`0", ""
    [pscustomobject]@{ Codigo = $LASTEXITCODE; Texto = $texto.Trim() }
}

function Get-VersionWsl {
    if (-not (Get-Command wsl.exe -ErrorAction Ignore)) { return $null }
    $dice = Preguntar-Wsl "--version"
    if ($dice.Codigo -eq 0 -and $dice.Texto -match "\d+\.\d+\.\d+") { [version]$Matches[0] }
}

# Los Ubuntu donde Daimon anda: 24.04 o más nuevo, de 64 bits y con ventanas (WSL 2). Primero el que ya lo tiene.
function Get-Ubuntus {
    $lista = Preguntar-Wsl "--list", "--quiet"
    if ($lista.Codigo -ne 0) { return }
    $como_es = '. /etc/os-release; echo $ID $VERSION_ID $(uname -m) $(id -un) $([ -d /mnt/wslg ] && echo ventanas) $(dpkg -s daimon > /dev/null 2>&1 && echo daimon)'
    $sirven = foreach ($nombre in ($lista.Texto -split "\r?\n" | ForEach-Object { $_.Trim() })) {
        if (-not $nombre -or $nombre -like "docker-desktop*") { continue }
        if ((Preguntar-Wsl "-d", $nombre, "--exec", "sh", "-c", $como_es).Texto -match "^ubuntu (\d+\.\d+) x86_64 (\S+) ventanas( daimon)?$") {
            if ([version]$Matches[1] -ge [version]"24.04") {
                [pscustomobject]@{ Nombre = $nombre; Usuario = $Matches[2]; Tiene = [bool]$Matches[3] }
            }
        }
    }
    $sirven | Sort-Object { -not $_.Tiene }
}

# El nombre de la persona en Windows, como lo acepta Linux: «María José» → «mariajose».
function Get-NombreLinux {
    $letras = $env:USERNAME.Normalize([Text.NormalizationForm]::FormD).ToLowerInvariant() -replace "[^a-z0-9]", ""
    if ($letras -match "^[a-z][a-z0-9]{0,30}$") { $letras } else { "daimon" }
}

function Get-Wslg {
    "$env:ProgramFiles\WSL\wslg.exe", "$env:SystemRoot\System32\wslg.exe" | Where-Object { Test-Path $_ } | Select-Object -First 1
}

function Poner-Accesos([string]$Distro, [string]$Usuario) {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($carpeta in "Desktop", "Programs") {
        $acceso = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath($carpeta)) "Daimon (WSL).lnk"))
        $acceso.TargetPath = Get-Wslg
        $acceso.Arguments = "-d $Distro -u $Usuario --cd ~ -- daimon"
        $acceso.IconLocation = "$aca\daimon.ico"
        $acceso.Save()
    }
}

function Seguir-Despues {
    # Al volver a entrar a Windows, sigue solo desde acá.
    $clave = "HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce"
    if (-not (Test-Path $clave)) { New-Item $clave | Out-Null }
    Set-ItemProperty $clave "DaimonWSL" "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$aca\wsl.ps1`""
    Paso "Hay que reiniciar Windows para terminar de poner WSL. Al volver, sigo solo." "Windows has to restart to finish setting up WSL. I'll carry on by myself when it's back."
    if ($preguntar -and (Read-Host "  $(Decir 'Guardá lo que tengas abierto. ¿Reinicio ahora? (s/n)' 'Save your work. Restart now? (y/n)')") -match "^[sy]") {
        Restart-Computer
    }
    exit 3010
}

# --- Lo que pide permiso de administrador, en su propia ventana.
if ($Activar) {
    # De GitHub y, si ese wsl.exe es viejo y no conoce la opción, de la tienda.
    foreach ($orden in "--install --no-distribution --web-download", "--install --no-distribution", "--update --web-download", "--update") {
        $version = Get-VersionWsl
        if ($version -ge $WSL_MINIMO -or ($version -and $orden -like "--install*")) { continue }
        & wsl.exe $orden.Split(" ")
    }
    $plataforma = Get-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform
    if ($plataforma.State -notin "Enabled", "EnablePending") {
        $plataforma = Enable-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform -All -NoRestart
        exit $(if ($plataforma.RestartNeeded) { 3010 } else { 0 })
    }
    exit $(if ($plataforma.State -eq "EnablePending") { 3010 } else { 0 })
}

$guardado = Join-Path $aca "ubuntu.txt"
if ($Sacar) {
    if (Test-Path $guardado) { & wsl.exe -d (Get-Content $guardado) -u root --cd / --exec apt-get remove -y daimon | Out-Null }
    exit 0
}

function Instalar {
    Paso "1 de 3 · El Linux de Windows (WSL)" "1 of 3 · Windows' own Linux (WSL)"
    $equipo = Get-CimInstance Win32_ComputerSystem
    if (-not $equipo.HypervisorPresent -and -not (@(Get-CimInstance Win32_Processor)[0].VirtualizationFirmwareEnabled)) {
        throw (Decir "Esta PC tiene apagada la virtualización, y WSL la necesita: se prende en la BIOS. El otro Daimon para Windows no la usa: bajalo de daimon.soy." `
                "Virtualization is off on this PC and WSL needs it: you turn it on in the BIOS. The other Daimon for Windows doesn't use it: get it at daimon.soy.")
    }
    $libres = [math]::Floor((Get-PSDrive ($env:SystemDrive.TrimEnd(":"))).Free / 1GB)
    if ($libres -lt $GIGAS) {
        throw (Decir "Hacen falta $GIGAS GB libres en $env:SystemDrive y hay $libres." "It needs $GIGAS GB free on $env:SystemDrive and there are $libres.")
    }

    $version = Get-VersionWsl
    if (-not $version -or $version -lt $WSL_MINIMO) {
        $abiertos = if ($version) { (Preguntar-Wsl "--list", "--running", "--quiet").Texto }
        if ($abiertos -and $preguntar) {
            Read-Host "  $(Decir 'Voy a actualizar WSL, y eso cierra lo que tengas abierto en Linux. Enter para seguir' 'Updating WSL closes whatever you have open in Linux. Press Enter to continue')" | Out-Null
        }
        Write-Host "  $(Decir 'Windows te va a pedir permiso…' 'Windows will ask for your permission…')"
        try {
            $permiso = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$aca\wsl.ps1`"", "-Activar"
        } catch {
            throw (Decir "Sin ese permiso no se puede poner WSL. El otro Daimon para Windows no lo necesita: bajalo de daimon.soy." `
                    "WSL can't be set up without that permission. The other Daimon for Windows doesn't need it: get it at daimon.soy.")
        }
        if ($permiso.ExitCode -eq 3010) { Seguir-Despues }
        $version = Get-VersionWsl
        if (-not $version) { throw (Decir "WSL no se pudo instalar (código $($permiso.ExitCode))." "WSL could not be installed (code $($permiso.ExitCode)).") }
    }
    Write-Host "  WSL $version"

    Paso "2 de 3 · Ubuntu" "2 of 3 · Ubuntu"
    $ubuntu = Get-Ubuntus | Select-Object -First 1
    if (-not $ubuntu) {
        Write-Host "  $(Decir 'Bajándolo: son unos 400 MB…' 'Downloading it: about 400 MB…')"
        & wsl.exe --install -d $UBUNTU_NUEVO --no-launch --web-download
        $ubuntu = Get-Ubuntus | Select-Object -First 1
        if (-not $ubuntu) {
            $prueba = Preguntar-Wsl "-d", $UBUNTU_NUEVO, "--exec", "true"
            throw (Decir "Ubuntu no arrancó: $($prueba.Texto)" "Ubuntu did not start: $($prueba.Texto)")
        }
    }
    $usuario = $ubuntu.Usuario
    if ($usuario -eq "root") {
        # Daimon no corre como administrador: con la persona que ya esté en ese Ubuntu o, si no hay, con una nueva.
        $usuario = (Preguntar-Wsl "-d", $ubuntu.Nombre, "--exec", "awk", "-F:", '$3 >= 1000 && $3 < 60000 { print $1; exit }', "/etc/passwd").Texto
        if (-not $usuario) {
            $usuario = Get-NombreLinux
            # «mail» o «games» ya son de Ubuntu.
            if ((Preguntar-Wsl "-d", $ubuntu.Nombre, "--exec", "id", $usuario).Codigo -eq 0) { $usuario = "daimon" }
        }
    }
    Write-Host "  $($ubuntu.Nombre) · $usuario"
    Set-Content $guardado $ubuntu.Nombre -Encoding ascii

    Paso "3 de 3 · Daimon" "3 of 3 · Daimon"
    $guion = Join-Path $env:TEMP "daimon-wsl.sh"
    [IO.File]::WriteAllText($guion, ([IO.File]::ReadAllText("$aca\wsl.sh") -replace "`r", ""))
    $origen = if ($env:DAIMON_ORIGEN) { $env:DAIMON_ORIGEN } else { $PUBLICADO }
    $adentro = Start-Process wsl.exe -NoNewWindow -PassThru -RedirectStandardInput $guion -ArgumentList `
        "-d", $ubuntu.Nombre, "-u", "root", "--cd", "/", "--exec", "bash", "-s", "--", $usuario, $origen, $(if ($espanol) { "es" } else { "en" })
    $null = $adentro.Handle
    $adentro.WaitForExit()
    Remove-Item $guion
    if ($adentro.ExitCode -eq 10) {
        # Es un Ubuntu recién hecho: así toma su configuración.
        & wsl.exe --terminate $ubuntu.Nombre | Out-Null
    } elseif ($adentro.ExitCode -ne 0) {
        # Lo que se escribe allá no pasa por este registro: el motivo queda en un archivo.
        $motivo = (Preguntar-Wsl "-d", $ubuntu.Nombre, "-u", "root", "--exec", "cat", "/var/tmp/daimon-wsl.txt").Texto
        throw (Decir "Daimon no se pudo instalar adentro de Ubuntu.`n$motivo" "Daimon could not be installed inside Ubuntu.`n$motivo")
    }

    Poner-Accesos $ubuntu.Nombre $usuario
    Start-Process (Get-Wslg) "-d $($ubuntu.Nombre) -u $usuario --cd ~ -- daimon reabrir"
    Paso "Listo: Daimon se está abriendo. Lo tenés en el escritorio y en el menú Inicio." "Done: Daimon is opening. You'll find it on the desktop and in the Start menu."
}

try { $Host.UI.RawUI.WindowTitle = "Daimon" } catch { Write-Verbose "sin ventana" }
$registro = Join-Path $aca "instalar.log"
Start-Transcript $registro -Force | Out-Null
try {
    Instalar
    if ($preguntar) { Start-Sleep 8 }
} catch {
    Write-Host "`n  $($_.Exception.Message)" -ForegroundColor Yellow
    Write-Host "  $(Decir 'El registro quedó en' 'The log is at') $registro`n  $AYUDA"
    if ($preguntar) { Read-Host "`n  $(Decir 'Enter para cerrar' 'Press Enter to close')" | Out-Null }
    exit 1
} finally {
    Stop-Transcript | Out-Null
}
