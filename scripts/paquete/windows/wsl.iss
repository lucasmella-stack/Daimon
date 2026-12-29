; El instalador de Daimon para WSL (el Linux de Windows): un clic y sigue wsl.ps1, en una ventana a la vista.
;   iscc /DVersion=<versión> wsl.iss
;
; Pesa poco: baja Ubuntu, si hace falta, y la última versión de Daimon. Al sacarlo queda Ubuntu con lo de la persona.

[Setup]
AppId=soy.daimon.app.wsl
AppName=Daimon (WSL)
AppVersion={#Version}
AppPublisher=Lucas Mella
AppPublisherURL=https://daimon.soy
AppSupportURL=https://github.com/lucasmella-stack/Daimon/issues
DefaultDirName={localappdata}\daimon-wsl
PrivilegesRequired=lowest
; El Linux de Windows en ARM es ARM, y Daimon para Linux todavía no.
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.19044
DisableWelcomePage=yes
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableFinishedPage=yes
ShowLanguageDialog=no
WizardStyle=modern
SetupIconFile=..\..\..\apps\desktop\src-tauri\icons\icon.ico
UninstallDisplayIcon={app}\daimon.ico
UninstallDisplayName=Daimon (WSL)
OutputBaseFilename=daimon-windows-wsl
Compression=lzma2/max
SolidCompression=yes

[Languages]
Name: "es"; MessagesFile: "compiler:Languages\Spanish.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "wsl.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "wsl.sh"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\..\apps\desktop\src-tauri\icons\icon.ico"; DestDir: "{app}"; DestName: "daimon.ico"; Flags: ignoreversion

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\wsl.ps1"""; Flags: nowait

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ""{app}\wsl.ps1"" -Sacar"; Flags: runhidden; RunOnceId: "sacar"

[UninstallDelete]
Type: files; Name: "{autodesktop}\Daimon (WSL).lnk"
Type: files; Name: "{autoprograms}\Daimon (WSL).lnk"
Type: files; Name: "{app}\ubuntu.txt"
Type: files; Name: "{app}\instalar.log"
