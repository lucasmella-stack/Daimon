# Lo que comparten las pruebas de los instaladores (probar.ps1 y probar-wsl.ps1).
$repo = (Resolve-Path (Join-Path $PSScriptRoot "../../..")).Path
$prueba = (New-Item -ItemType Directory -Force (Join-Path $repo "prueba")).FullName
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
function Foto([string]$Nombre) {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $marco = [Windows.Forms.Screen]::PrimaryScreen.Bounds
    $foto = [Drawing.Bitmap]::new($marco.Width, $marco.Height)
    [Drawing.Graphics]::FromImage($foto).CopyFromScreen($marco.Location, [Drawing.Point]::Empty, $marco.Size)
    $foto.Save("$prueba\$Nombre.png")
}
function Mirar-Virus([string]$Archivo) {
    Paso "el antivirus de Windows"
    & "$env:ProgramFiles\Windows Defender\MpCmdRun.exe" -Scan -ScanType 3 -File $Archivo -DisableRemediation | Out-Host
    "salida $LASTEXITCODE (0: limpio)"
}
