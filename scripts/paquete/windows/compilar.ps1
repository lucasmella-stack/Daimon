# Compila Daimon para Windows, por partes: compilar.ps1 {ventana|motor|oido|programa|instalador}
#
# Corre en GitHub (.github/workflows/windows.yml): las tres primeras a la vez, cada una en su máquina;
# `programa` las junta con Python, git y lo del repo en `arbol`, que es tal cual lo que queda instalado, e
# `instalador` lo deja en `salida`. Necesita PowerShell 7.
param([Parameter(Mandatory)][ValidateSet("ventana", "motor", "oido", "programa", "instalador")][string]$Parte)

$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $true
$repo = (Resolve-Path (Join-Path $PSScriptRoot "../../..")).Path
Set-Location $repo
New-Item -ItemType Directory -Force piezas | Out-Null

$fijado = @{}
foreach ($linea in Get-Content (Join-Path $PSScriptRoot "../fijado.env")) {
    if ($linea -match '^(\w+)="?(.*?)"?$') { $fijado[$matches[1]] = $matches[2] }
}
# El git que va adentro, para quien no tiene uno: el que publica Git for Windows para llevar en otro programa.
$GIT = "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip"
$GIT_SHA256 = "e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28"
# Windows no abre una ruta de más de 260, y a esta base se le suma un nombre de usuario de hasta 20.
$LARGO = 260 - "C:\Users\12345678901234567890\AppData\Local\daimon-app\programa\".Length - 1

function Paso([string]$Que) { Write-Host "==> [$(Get-Date -Format HH:mm:ss)] $Que" }

# Las bibliotecas de Visual C++: un Windows recién instalado no las trae, y Microsoft deja llevarlas al lado.
function Traer-VisualC([string]$Destino) {
    $vs = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -property installationPath
    Get-ChildItem "$vs\VC\Redist\MSVC\*\x64\Microsoft.VC*.CRT\*.dll", "$vs\VC\Redist\MSVC\*\x64\Microsoft.VC*.OpenMP\*.dll" |
        Copy-Item -Destination $Destino
}

# Que un programa lea las rutas en UTF-8, que es como se las pasan. Con la página de códigos del país, en la
# carpeta de «María José» el oído se caía y la voz no encontraba sus datos.
function Poner-Utf8([string]$Exe) {
    $mt = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\mt.exe" | Select-Object -Last 1
    & $mt -nologo -manifest (Join-Path $PSScriptRoot "utf8.manifest") "-updateresource:$Exe;#1"
}

function Compilar-Ventana {
    $fijado.GetEnumerator() | Where-Object Key -like "VITE_*" | ForEach-Object { Set-Item "env:$($_.Key)" $_.Value }
    npm install -g pnpm@10 --silent
    pnpm install --frozen-lockfile --filter '@daimon/desktop...' --filter '@daimon/shell...' | Select-Object -Last 3
    $identidad = Join-Path ([IO.Path]::GetTempPath()) "identidad.json"
    @{ identifier = $fijado.IDENTIDAD } | ConvertTo-Json | Set-Content $identidad
    Push-Location apps/desktop
    pnpm tauri build --no-bundle --config $identidad
    Pop-Location
    Copy-Item apps/desktop/src-tauri/target/release/daimon-desktop.exe piezas/Daimon.exe
}

function Compilar-Motor {
    cargo build --release --locked --manifest-path services/host-rs/Cargo.toml --bin host-rs
    Copy-Item services/host-rs/target/release/host-rs.exe piezas
}

function Compilar-Oido {
    git init -q whisper
    git -C whisper fetch -q --depth 1 https://github.com/ggml-org/whisper.cpp $fijado.WHISPER_COMMIT
    git -C whisper checkout -q FETCH_HEAD
    cmake -S whisper -B whisper/build $fijado.WHISPER_OPCIONES.Split(" ") | Select-Object -Last 3
    cmake --build whisper/build --config Release -j 4 --target whisper-server | Select-Object -Last 3
    $oido = New-Item -ItemType Directory -Force piezas/oido
    Copy-Item whisper/build/bin/Release/whisper-server.exe, whisper/build/bin/Release/*.dll $oido
    # `whisper-server` no nombra las variantes de cada procesador: se compilan aparte y las busca al lado.
    if (-not (Get-ChildItem $oido -Filter "ggml-cpu-*.dll")) {
        cmake --build whisper/build --config Release -j 4 | Select-Object -Last 3
        Copy-Item whisper/build/bin/Release/ggml-cpu-*.dll $oido
    }
    Copy-Item (Join-Path whisper $fijado.DETECTOR) (Join-Path $oido "detector.bin")
    Traer-VisualC $oido
    Poner-Utf8 (Join-Path $oido "whisper-server.exe")
    Get-ChildItem $oido | Format-Table Name, Length
}

function Armar-Programa {
    $arbol = Join-Path $repo "arbol"
    $version = (Get-Content apps/desktop/src-tauri/tauri.conf.json -Raw | ConvertFrom-Json).version
    New-Item -ItemType Directory -Force $arbol, $arbol/services/host/.venv, $arbol/services/host-rs/target/release, $arbol/tools/whisper | Out-Null
    foreach ($parte in $fijado.PARTES.Split(" ")) {
        New-Item -ItemType Directory -Force (Split-Path (Join-Path $arbol $parte)) | Out-Null
        Copy-Item -Recurse $parte (Join-Path $arbol $parte)
    }
    Remove-Item -Recurse $arbol/scripts/paquete
    Copy-Item scripts/paquete/windows/apagar.ps1 $arbol/scripts
    Copy-Item piezas/Daimon.exe $arbol
    Copy-Item piezas/host-rs.exe $arbol/services/host-rs/target/release
    Copy-Item -Recurse piezas/oido $arbol/tools/whisper/Release

    Paso "Python"
    $python = Join-Path $arbol "services/host/.venv/Scripts"
    if (-not (Get-Command uv -ErrorAction Ignore)) {
        Invoke-RestMethod https://astral.sh/uv/install.ps1 | Invoke-Expression
        $env:PATH = "$HOME\.local\bin;$env:PATH"
    }
    uv python install -q $fijado.PYTHON
    Copy-Item -Recurse (Split-Path (uv python find --managed-python $fijado.PYTHON)) $python
    Remove-Item $python/Lib/EXTERNALLY-MANAGED -ErrorAction Ignore
    $requisitos = Join-Path $repo "piezas/requisitos.txt"
    uv export -q --project services/host --frozen --extra workbench --no-dev --no-emit-project --no-hashes -o $requisitos
    Add-Content $requisitos $fijado.PIPER
    uv pip install -q --python $python/python.exe -r $requisitos
    # Lo que un programa instalado no usa: pruebas, ventanas de Tk, instaladores y cabeceras.
    "include", "libs", "tcl", "Scripts", "Lib/test", "Lib/idlelib", "Lib/tkinter", "Lib/turtledemo", "Lib/ensurepip", "Lib/site-packages/pip" |
        ForEach-Object { Remove-Item -Recurse -Force (Join-Path $python $_) -ErrorAction Ignore }
    Get-ChildItem $python/DLLs -Include "_tkinter.pyd", "tcl*.dll", "tk*.dll" -Recurse | Remove-Item
    Get-ChildItem $python/Lib/site-packages -Directory -Recurse -Filter tests | Sort-Object { $_.FullName.Length } -Descending | Remove-Item -Recurse -Force
    Traer-VisualC $python
    Poner-Utf8 (Join-Path $python "python.exe")

    Paso "git"
    $zip = Join-Path $repo "piezas/git.zip"
    Invoke-WebRequest $GIT -OutFile $zip
    if ((Get-FileHash $zip).Hash -ne $GIT_SHA256) { throw "el git bajado no es el esperado" }
    Expand-Archive $zip $arbol/git

    Paso "que ande"
    # Compilado de antemano: el primer arranque no espera a Python. `unchecked-hash`: no depende de las fechas.
    & $python/python.exe -m compileall -q -j 0 --invalidation-mode unchecked-hash $python/Lib $arbol/services/host/daimon_host | Select-Object -Last 3
    $env:PYTHONDONTWRITEBYTECODE = "1"
    $env:DAIMON_DATA_DIR = Join-Path $repo "piezas/datos"
    $env:DAIMON_CONFIG_DIR = Join-Path $repo "piezas/config"
    # Por una ruta con acentos, como la de la carpeta de mucha gente.
    $acentos = New-Item -ItemType Junction (Join-Path $repo "piezas/María José") -Target $arbol
    Push-Location $acentos/services/host
    & $acentos/services/host/.venv/Scripts/python.exe -X utf8 $repo/scripts/paquete/comprobar.py $acentos/voice-packs
    Pop-Location
    & $arbol/git/cmd/git.exe --version
    Set-Content (Join-Path $arbol "VERSION") "$version $(git rev-parse --short HEAD)`n" -NoNewline
    Set-Content (Join-Path $arbol "PAQUETE") "" -NoNewline
    $larga = Get-ChildItem $arbol -Recurse -File | ForEach-Object { $_.FullName.Substring($arbol.Length + 1) } | Sort-Object Length | Select-Object -Last 1
    Write-Host "la ruta más larga: $($larga.Length) de $LARGO · $larga"
    if ($larga.Length -gt $LARGO) { throw "hay una ruta que Windows no va a poder abrir" }
    Get-ChildItem $arbol -Directory | ForEach-Object {
        "{0,8:N1} MB  {1}" -f ((Get-ChildItem $_ -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), $_.Name
    }
}

function Armar-Instalador {
    # El que pone WebView2 (la ventana de Daimon) en un Windows que no lo tenga: lo baja y lo firma Microsoft.
    $webview = Join-Path $repo "piezas/webview2.exe"
    Invoke-WebRequest "https://go.microsoft.com/fwlink/p/?LinkId=2124703" -OutFile $webview
    $firma = Get-AuthenticodeSignature $webview
    if ($firma.Status -ne "Valid" -or $firma.SignerCertificate.Subject -notmatch "O=Microsoft Corporation") {
        throw "el instalador de WebView2 no viene firmado por Microsoft: $($firma.Status)"
    }
    $version = (Get-Content arbol/VERSION).Split(" ")[0]
    $iscc = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
    & $iscc /Qp "/DVersion=$version" "/DArbol=$repo\arbol" "/DWebView2=$webview" "/O$repo\salida" scripts/paquete/windows/daimon.iss
    & $iscc /Qp "/DVersion=$version" "/O$repo\salida" scripts/paquete/windows/wsl.iss
    Get-ChildItem salida | ForEach-Object { "{0,8:N1} MB  {1}  {2}" -f ($_.Length / 1MB), $_.Name, (Get-FileHash $_).Hash.ToLower() }
}

Paso $Parte
switch ($Parte) {
    "ventana" { Compilar-Ventana }
    "motor" { Compilar-Motor }
    "oido" { Compilar-Oido }
    "programa" { Armar-Programa }
    "instalador" { Armar-Instalador }
}
Paso "listo"
