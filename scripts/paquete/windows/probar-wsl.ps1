# Prueba el instalador de Daimon para WSL en un Windows descartable: probar-wsl.ps1 <instalador> <caso>
#   nueva     un Windows sin WSL
#   pelada    con WSL y sin ningún Linux adentro
#   conocida  con un Ubuntu que la persona ya usa: su cuenta y su configuración tienen que quedar como estaban
# Lo instala, lo usa (ensayo.py, adentro de Ubuntu), lo pone de nuevo con la app abierta y lo saca. Usa el Daimon
# publicado; con un .deb nuevo y otro anterior, instala el anterior y pasa al nuevo con el botón de actualizar.
param(
    [Parameter(Mandatory)][string]$Instalador,
    [Parameter(Mandatory)][ValidateSet("nueva", "pelada", "conocida")][string]$Caso,
    [string]$Nuevo,
    [string]$Anterior
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
. (Join-Path $PSScriptRoot "probar-comun.ps1")
$Instalador = (Resolve-Path $Instalador).Path
$env:WSL_UTF8 = "1"
$env:DAIMON_SIN_PREGUNTAS = "1"
# Desde Linux, D:\a\x.deb es /mnt/d/a/x.deb.
function En-Linux([string]$Ruta) {
    $entera = (Resolve-Path $Ruta).Path
    "/mnt/$($entera.Substring(0, 1).ToLower())$($entera.Substring(2).Replace('\', '/'))"
}
if ($Anterior) { $env:DAIMON_ORIGEN = En-Linux $Anterior }
$P = "$env:LOCALAPPDATA\daimon-wsl"
$accesos = "Desktop", "Programs" | ForEach-Object { Join-Path ([Environment]::GetFolderPath($_)) "Daimon (WSL).lnk" }

function Adentro([string]$Orden, [string]$Quien = $usuario) {
    & wsl.exe -d $distro -u $Quien --cd "~" --exec bash -c $Orden
}
function Instalar([string]$Titulo) {
    $salida = Correr $Instalador "/SILENT /SUPPRESSMSGBOXES /NORESTART"
    Ver "instalador" ($salida -like "0 *") $salida
    # El instalador termina enseguida: lo demás lo hace wsl.ps1 en su ventana.
    $reloj = [Diagnostics.Stopwatch]::StartNew()
    do { Start-Sleep 3 } while ($reloj.Elapsed.TotalMinutes -lt 20 -and
        (Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" | Where-Object CommandLine -like "*daimon-wsl\wsl.ps1*"))
    $registro = Get-Content "$P\instalar.log" -Raw -Encoding utf8
    Copy-Item "$P\instalar.log" "$prueba\$Titulo.log"
    Ver "dejó Daimon andando" ($registro -match "Daimon se está abriendo|Daimon is opening") ("{0:N0} s" -f $reloj.Elapsed.TotalSeconds)
    if ($script:fallas) { $registro; exit 1 }
}
function Ensayar([string[]]$Pasos) {
    $guion = (& wsl.exe -d $distro --exec wslpath "$repo\scripts\paquete\ensayo.py").Trim()
    # La primera vez la ventana se abre antes de que esté su Python: lo prepara ella.
    $python = "p=~/.local/share/daimon-app/programa; y=`$p/services/host/.venv/bin/python; for i in {1..90}; do test -x `$y && break; sleep 2; done"
    Adentro "$python; `$y -X utf8 $guion `$p $Pasos" 2>&1 | Out-Host
    if ($LASTEXITCODE) { $script:fallas++; Registros }
}
function Registros {
    Adentro "free -m; cd ~/.local/share/daimon-app/programa/.daimon-runtime/run && cp *.log *.json $(En-Linux $prueba)/; tail -n 15 host.log usar-modelo.log" 2>&1 | Out-Host
}

Paso "el Windows de partida: $Caso"
if ($Caso -eq "nueva") {
    & wsl.exe --uninstall
    Ver "sin WSL" (-not (Test-Path "$env:ProgramFiles\WSL\wsl.exe"))
} else {
    & wsl.exe --version
}
if ($Caso -eq "conocida") {
    & wsl.exe --install -d Ubuntu-24.04 --no-launch --web-download | Out-Null
    $distro = "Ubuntu-24.04"
    $usuario = "pepa"
    $suyo = "[boot]", "systemd=true", "", "[user]", "default=pepa", "", "[network]", "hostname=mi-linux" -join "\n"
    Adentro "useradd -m -s /bin/bash -G sudo pepa; printf '$suyo\n' > /etc/wsl.conf; echo mia > /home/pepa/nota.txt; chown pepa: /home/pepa/nota.txt" "root"
    & wsl.exe --terminate $distro | Out-Null
    $huellas = "sha256sum /etc/wsl.conf ~/nota.txt ~/.bashrc ~/.profile; whoami; hostname"
    $antes = (Adentro $huellas) -join "`n"
}
& wsl.exe --list --verbose

Paso "instalar"
Instalar "instalar"
$distro = Get-Content "$P\ubuntu.txt"
$destinos = $accesos | ForEach-Object { (New-Object -ComObject WScript.Shell).CreateShortcut($_) | ForEach-Object { "$($_.TargetPath) $($_.Arguments)" } }
Ver "los accesos del escritorio y del menú Inicio" (@($destinos | Where-Object { $_ -match "wslg\.exe -d $distro -u \S+ .*daimon$" }).Count -eq 2) $destinos[0]
$usuario = [regex]::Match($destinos[0], "-u (\S+)").Groups[1].Value
Ver "no corre como administrador" ($usuario -and $usuario -ne "root") $usuario
Ver "es la cuenta con la que abre ese Ubuntu" (((& wsl.exe -d $distro --exec whoami) -join "") -eq $usuario)
if ($Caso -eq "conocida") {
    $ahora = (Adentro $huellas) -join "`n"
    Ver "su Ubuntu quedó como estaba" ($ahora -eq $antes) $(if ($ahora -ne $antes) { "$antes`n--- ahora`n$ahora" })
}
Adentro "daimon --version; . /etc/os-release; echo `$PRETTY_NAME; grep MemTotal /proc/meminfo; nproc"

Paso "usarlo"
Ensayar "abre"
Start-Sleep 10
Foto "abierto-$Caso"
Get-Process msrdc, wslg -ErrorAction Ignore | Select-Object ProcessName, Id, MainWindowTitle | Format-Table | Out-Host
if ($script:fallas) { exit 1 }
if ($Nuevo) {
    # Con el Python de Ubuntu: al actualizar, el de la app se reemplaza.
    $guion = (& wsl.exe -d $distro --exec wslpath "$repo\scripts\paquete\ensayo.py").Trim()
    $env:DAIMON_ORIGEN = En-Linux $Nuevo
    Adentro "ENSAYO_PAQUETE='$env:DAIMON_ORIGEN' python3 $guion ~/.local/share/daimon-app/programa boton" 2>&1 | Out-Host
    if ($LASTEXITCODE) { $script:fallas++; Registros }
    Ensayar "abre"
    Start-Sleep 5
    Foto "actualizado-$Caso"
    Adentro "daimon --version"
}
if ($Caso -eq "pelada") { Ensayar @() } else { Ensayar "servicios", "voz", "nube", "codigo" }

Paso "ponerlo de nuevo, con la app abierta"
Instalar "de-nuevo"
Ensayar "abre", "servicios", "voz"
Ver "un solo Ubuntu" (@(& wsl.exe --list --quiet | Where-Object { $_.Trim() }).Count -eq 1)

Paso "sacarlo"
$salida = Correr "$P\unins000.exe" "/SILENT /SUPPRESSMSGBOXES /NORESTART"
Ver "desinstalador" ($salida -like "0 *") $salida
Ver "Daimon no está en Ubuntu" ((Adentro "command -v daimon || echo no") -eq "no")
Ver "lo de la persona queda" ((Adentro "test -d ~/.local/share/daimon-app/datos && echo si") -eq "si")
Ver "sin accesos" (-not (Test-Path $accesos[0]) -and -not (Test-Path $accesos[1]))
"queda: $((Get-ChildItem $P -ErrorAction Ignore).Name -join ', ')"

Mirar-Virus $Instalador
Paso "fallas: $script:fallas"
exit [int]($script:fallas -gt 0)
