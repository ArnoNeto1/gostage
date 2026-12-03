; Instalador do GoStage (Inno Setup 6). Gerado por desktop\Gerar-Instalador.ps1, que passa
; /DAppVersion (do package.json) e /DAppDir (pasta do app publicado).
;
; Instala só para o usuário atual por padrão (não pede administrador: serve em computador de
; escola). Os eventos e áudios ficam em %LOCALAPPDATA%\StageCue (pasta interna, com o nome de antes
; do GoStage), fora da pasta do programa: atualizar ou desinstalar não apaga nada do que foi criado.
;
; Até a 0.4.0 o app se chamava StageCue. A 0.5.0 atualiza por cima dele: o mesmo AppId (uma entrada
; só em "Aplicativos instalados"), a mesma pasta de antes (UsePreviousAppDir, o padrão) e, em
; [InstallDelete], saem os arquivos e os atalhos com o nome antigo.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef AppDir
  #error Informe /DAppDir com a pasta do app publicado (desktop\Gerar-Instalador.ps1 faz isso).
#endif

[Setup]
; Interno, nunca mude: o AppId de sempre (do StageCue). Com ele a 0.5.0 atualiza a 0.3.0/0.4.0 por
; cima, sem criar um segundo app.
AppId={{9D911727-B6D8-4154-AB88-FF9CFEBBEA60}
AppName=GoStage
AppVersion={#AppVersion}
AppVerName=GoStage {#AppVersion}
AppPublisher=GoStage
AppPublisherURL=https://github.com/ArnoNeto1/gostage
AppSupportURL=https://github.com/ArnoNeto1/gostage/releases
VersionInfoVersion={#AppVersion}
; Pasta da instalação nova. Quem atualiza continua na de antes (%LOCALAPPDATA%\Programs\StageCue).
DefaultDirName={autopf}\GoStage
DefaultGroupName=GoStage
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=modern
SetupIconFile=..\gostage.ico
; Termos de uso na página de aceite: os termos do Visual Studio para distribuir as DLLs do Visual C++
; pedem que o usuário aceite termos que protejam a Microsoft. A instalação silenciosa (/SILENT,
; /VERYSILENT) não mostra páginas e segue sem pedir o aceite.
LicenseFile=..\TERMOS-DE-USO.txt
UninstallDisplayIcon={app}\GoStage.exe
UninstallDisplayName=GoStage
OutputBaseFilename=GoStageSetup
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
; Atualização da 0.4.0 ou anterior (StageCue): o programa com o nome antigo (o que o dotnet publish
; gerava) e os atalhos antigos saem; os novos se chamam GoStage.
Type: files; Name: "{app}\StageCue.exe"
Type: files; Name: "{app}\StageCue.dll"
Type: files; Name: "{app}\StageCue.pdb"
Type: files; Name: "{app}\StageCue.deps.json"
Type: files; Name: "{app}\StageCue.runtimeconfig.json"
Type: files; Name: "{autoprograms}\StageCue.lnk"
Type: files; Name: "{autodesktop}\StageCue.lnk"

[Files]
Source: "{#AppDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\GoStage"; Filename: "{app}\GoStage.exe"
Name: "{autodesktop}\GoStage"; Filename: "{app}\GoStage.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\GoStage.exe"; Description: "{cm:LaunchProgram,GoStage}"; Flags: nowait postinstall skipifsilent
