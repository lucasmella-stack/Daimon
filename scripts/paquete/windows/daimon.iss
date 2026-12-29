; El instalador de Windows: un clic y se abre Daimon. Sin páginas ni contraseña: va en la carpeta de la persona.
;   iscc /DVersion=<versión> /DArbol=<carpeta armada por compilar.ps1> /DWebView2=<bootstrapper> daimon.iss
;
; Con /SILENT actualiza (lo corre la propia app). Lo de la persona vive al lado del programa y no se toca,
; ni al actualizar ni al desinstalar: datos, config, voces, .daimon-runtime y services\host\.env.

[Setup]
AppId=soy.daimon.app
AppName=Daimon
AppVersion={#Version}
AppPublisher=Lucas Mella
AppPublisherURL=https://daimon.soy
AppSupportURL=https://github.com/lucasmella-stack/Daimon/issues
DefaultDirName={localappdata}\daimon-app\programa
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
DisableWelcomePage=yes
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableFinishedPage=yes
ShowLanguageDialog=no
; Los que abre Daimon son varios y sin ventana: los apaga apagar.ps1, no el aviso de Windows.
CloseApplications=no
WizardStyle=modern
SetupIconFile=..\..\..\apps\desktop\src-tauri\icons\icon.ico
UninstallDisplayIcon={app}\Daimon.exe
UninstallDisplayName=Daimon
OutputBaseFilename=daimon-windows-x64
Compression=lzma2/max
SolidCompression=yes
LZMAUseSeparateProcess=yes
LZMANumBlockThreads=4

[Languages]
Name: "es"; MessagesFile: "compiler:Languages\Spanish.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[InstallDelete]
; Lo que se reemplaza entero: un archivo que la versión nueva ya no trae no puede quedar.
Type: filesandordirs; Name: "{app}\scripts"
Type: filesandordirs; Name: "{app}\corpora"
Type: filesandordirs; Name: "{app}\voice-packs"
Type: filesandordirs; Name: "{app}\git"
Type: filesandordirs; Name: "{app}\tools"
Type: filesandordirs; Name: "{app}\services\bot-computer"
Type: filesandordirs; Name: "{app}\services\host-rs"
Type: filesandordirs; Name: "{app}\services\host\daimon_host"
Type: filesandordirs; Name: "{app}\services\host\.venv"

[Files]
Source: "apagar.ps1"; Flags: dontcopy
Source: "{#WebView2}"; DestName: "webview2.exe"; Flags: dontcopy
Source: "{#Arbol}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Daimon"; Filename: "{app}\Daimon.exe"
Name: "{autodesktop}\Daimon"; Filename: "{app}\Daimon.exe"

[Run]
Filename: "{app}\Daimon.exe"; Flags: nowait

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ""{app}\scripts\apagar.ps1"" ""{app}"""; Flags: runhidden; RunOnceId: "apagar"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\services\host\daimon_host"
Type: filesandordirs; Name: "{app}\services\host\.venv"
Type: files; Name: "{app}\.daimon-runtime\VERSION"

[Code]
const
  WebView2 = 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

function Tiene(Raiz: Integer; Clave: String): Boolean;
var
  Version: String;
begin
  Result := RegQueryStringValue(Raiz, Clave, 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0');
end;

// La ventana de Daimon la dibuja WebView2. Windows 11 lo trae; en un Windows 10 viejo puede faltar.
procedure PonerWebView2();
var
  Codigo: Integer;
begin
  if Tiene(HKLM32, WebView2) or Tiene(HKCU, WebView2) then
    exit;
  ExtractTemporaryFile('webview2.exe');
  Exec(ExpandConstant('{tmp}\webview2.exe'), '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, Codigo);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Codigo: Integer;
begin
  if DirExists(ExpandConstant('{app}')) then
  begin
    ExtractTemporaryFile('apagar.ps1');
    Exec('powershell.exe', '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + ExpandConstant('{tmp}\apagar.ps1')
      + '" "' + ExpandConstant('{app}') + '"', '', SW_HIDE, ewWaitUntilTerminated, Codigo);
  end;
  PonerWebView2();
  Result := '';
end;
