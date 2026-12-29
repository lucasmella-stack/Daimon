# Apaga el Daimon instalado: apagar.ps1 <carpeta del programa>. Lo corre el instalador antes de reemplazar o
# sacar los archivos, que Windows no deja tocar mientras alguien los usa.
param([Parameter(Mandatory)][string]$Programa)

$ErrorActionPreference = "SilentlyContinue"
# Sólo los que usa: buscar los demás tarda (ver daimon.ps1).
Import-Module Microsoft.PowerShell.Management, Microsoft.PowerShell.Utility, CimCmdlets
$PSModuleAutoLoadingPreference = "None"
$Programa = $Programa.TrimEnd("\")
$lanzador = Join-Path $Programa "scripts\daimon.ps1"
if (Test-Path $lanzador) {
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $lanzador down
}
# La ventana (cerrarla con la X solo la esconde) y lo que haya quedado de esta carpeta. El desinstalador vive
# en ella y sigue corriendo.
function Get-Quedan {
    @(Get-CimInstance Win32_Process | Where-Object {
        $_.ExecutablePath -and $_.ProcessId -ne $PID -and $_.Name -notlike "unins*" -and
        $_.ExecutablePath.StartsWith("$Programa\", [StringComparison]::OrdinalIgnoreCase)
    })
}
for ($i = 0; $i -lt 20; $i++) {
    $quedan = Get-Quedan
    if (-not $quedan) { break }
    $quedan | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
    Start-Sleep -Milliseconds 300
}
