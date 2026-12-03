; Instalador do StageCue (Inno Setup 6). Gerado por desktop\Gerar-Instalador.ps1, que passa
; /DAppVersion (do package.json) e /DAppDir (pasta do app publicado).
;
; Instala só para o usuário atual por padrão (não pede administrador: serve em computador de
; escola). Os eventos e áudios ficam em %LOCALAPPDATA%\StageCue, fora da pasta do programa:
; atualizar ou desinstalar não apaga nada do que foi criado.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef AppDir
  #error Informe /DAppDir com a pasta do app publicado (desktop\Gerar-Instalador.ps1 faz isso).
#endif

[Setup]
AppId={{9D911727-B6D8-4154-AB88-FF9CFEBBEA60}
AppName=StageCue
AppVersion={#AppVersion}
AppVerName=StageCue {#AppVersion}
AppPublisher=StageCue
AppPublisherURL=https://github.com/ArnoNeto1/stagecue
AppSupportURL=https://github.com/ArnoNeto1/stagecue/releases
VersionInfoVersion={#AppVersion}
DefaultDirName={autopf}\StageCue
DefaultGroupName=StageCue
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=modern
SetupIconFile=..\stagecue.ico
UninstallDisplayIcon={app}\StageCue.exe
UninstallDisplayName=StageCue
OutputBaseFilename=StageCueSetup
Compression=lzma2/ultra64
SolidCompression=yes
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "ptbr"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
; A interface de cada versão tem arquivos com nomes novos: a anterior sai antes de copiar.
Type: filesandordirs; Name: "{app}\web"

[Files]
Source: "{#AppDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\StageCue"; Filename: "{app}\StageCue.exe"
Name: "{autodesktop}\StageCue"; Filename: "{app}\StageCue.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\StageCue.exe"; Description: "{cm:LaunchProgram,StageCue}"; Flags: nowait postinstall skipifsilent
