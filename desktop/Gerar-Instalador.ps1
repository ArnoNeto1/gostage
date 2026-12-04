<#
.SYNOPSIS
  Gera o instalador do GoStage para Windows (GoStageSetup.exe).
.DESCRIPTION
  1. Interface no modo desktop (npm run build:desktop -> dist-desktop).
  2. App de Windows (WebView2) publicado self-contained para win-x64: nenhum computador
     precisa ter o .NET instalado.
  3. Separação de voz por IA: o modelo UVR-MDX-NET-Inst_HQ_4 (baixado uma vez da URL oficial
     para .cache\ia, fora do git, e conferido pelo SHA-256) vai para ia\, e as DLLs do Visual C++
     que o onnxruntime.dll usa vão junto dele (o instalador é por usuário, sem administrador).
     As DLLs vêm da pasta Redist de um Visual Studio ou Build Tools com C++ (achado pelo vswhere),
     na versão 14.40 ou mais nova.
  4. Inno Setup 6 empacota tudo num instalador em português.
  A versão vem do package.json. Roda no Windows PowerShell 5.1 e no PowerShell 7.
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File desktop\Gerar-Instalador.ps1
#>
param(
  [string]$Output = (Join-Path (Split-Path $PSScriptRoot -Parent) 'dist-instalador')
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # sem a barra de progresso, o download no PowerShell 5.1 é bem mais rápido
$root = Split-Path $PSScriptRoot -Parent
$version = (Get-Content (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
if (-not $version) { throw 'package.json sem "version".' }
Write-Host "GoStage $version"

# Modelo da separação de voz: URL oficial do UVR e SHA-256 do arquivo conferido (59.074.342 bytes).
$modelName = 'UVR-MDX-NET-Inst_HQ_4.onnx'
$modelUrl = 'https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_4.onnx'
$modelSha256 = '3C4B5B9B05090FDF238F38BA5046813982D50E2A652E9CB3324EA79720C3C9C8'
# Modelo de batidas da "Troca inteligente" (Beat This!, convertido para ONNX por
# scripts\beat-model\exportar_modelo.py): vem do repositório (desktop\ia) pelo csproj; aqui só se
# confere que ele entrou inteiro no app (9.917.527 bytes).
$beatModelName = 'beat_this_small0.onnx'
$beatModelSha256 = '5B6ADDDAC6539B0964B1FAC7939CD20EF602C497981C28AD577382AF4556B1E7'
# DLLs do Visual C++ que o onnxruntime.dll importa (msvcp140, msvcp140_1, vcruntime140, vcruntime140_1).
$vcRuntime = @('msvcp140.dll', 'msvcp140_1.dll', 'vcruntime140.dll', 'vcruntime140_1.dll')
# Versão mínima delas: o onnxruntime.dll 1.32 precisa do msvcp140 14.40 ou mais novo (Visual Studio 2022
# 17.10); com uma DLL mais antiga ao lado dele, o app cai (AccessViolation) ao separar a voz.
$vcMinimum = [version]'14.40'

function Test-Sha256([string]$Path, [string]$Expected) {
  (Test-Path $Path) -and ((Get-FileHash $Path -Algorithm SHA256).Hash -eq $Expected)
}

# Versão de arquivo de uma DLL (a dos números, não o texto da FileVersion).
function Get-FileVersion([string]$Path) {
  $info = (Get-Item $Path).VersionInfo
  New-Object Version $info.FileMajorPart, $info.FileMinorPart, $info.FileBuildPart, $info.FilePrivatePart
}

# Baixa o modelo para o cache (pasta .cache\ia, ignorada pelo git) só se ainda não estiver lá, inteiro.
function Get-SeparationModel {
  $cache = Join-Path $root '.cache\ia'
  $model = Join-Path $cache $modelName
  if (Test-Sha256 $model $modelSha256) { return $model }
  if (Test-Path $model) { Write-Host "O $modelName em $cache não confere (SHA-256): baixando de novo." }
  New-Item -ItemType Directory -Force $cache | Out-Null
  $partial = "$model.baixando"
  Write-Host "Baixando o modelo da separação de voz ($modelName, ~59 MB)..."
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $modelUrl -OutFile $partial -UseBasicParsing
  } catch {
    Remove-Item $partial -Force -ErrorAction SilentlyContinue
    throw ("Não foi possível baixar o modelo da separação de voz: $($_.Exception.Message)`n" +
      "  URL: $modelUrl`n" +
      "  Sem internet aqui? Baixe esse arquivo em outro computador e copie-o para`n" +
      "  $model`n" +
      "  (a pasta .cache\ia do projeto, com o nome $modelName). Depois, rode o script de novo:`n" +
      "  ele confere o SHA-256 ($modelSha256) antes de usar o arquivo.")
  }
  $hash = (Get-FileHash $partial -Algorithm SHA256).Hash
  if ($hash -ne $modelSha256) {
    Remove-Item $partial -Force
    throw "O modelo baixado não confere (SHA-256 $hash, esperado $modelSha256)."
  }
  Move-Item $partial $model -Force
  return $model
}

# Pasta Microsoft.VC14x.CRT (x64) mais nova de um Visual Studio ou Build Tools instalado.
function Find-VcRuntime {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  if (-not (Test-Path $vswhere)) { throw 'vswhere.exe não encontrado: instale o Visual Studio ou o Build Tools com C++ (traz as DLLs do Visual C++).' }
  $folders = foreach ($install in (& $vswhere -products * -property installationPath)) {
    Get-ChildItem (Join-Path $install 'VC\Redist\MSVC\*\x64\Microsoft.VC14*.CRT') -Directory -ErrorAction SilentlyContinue |
      Where-Object { $_.Parent.Parent.Name -match '^\d+(\.\d+)+$' -and (Test-Path (Join-Path $_.FullName 'vcruntime140_1.dll')) }
  }
  $newest = $folders | Sort-Object { [version]$_.Parent.Parent.Name } -Descending | Select-Object -First 1
  if (-not $newest) { throw 'DLLs do Visual C++ (pasta VC\Redist) não encontradas: instale o Visual Studio ou o Build Tools com C++.' }
  foreach ($dll in @('msvcp140.dll', 'vcruntime140.dll')) {
    $path = Join-Path $newest.FullName $dll
    if (-not (Test-Path $path)) { throw "O $dll não está em $($newest.FullName): reinstale o Visual Studio ou o Build Tools com C++." }
    $found = Get-FileVersion $path
    if ($found -lt $vcMinimum) {
      throw ("O $dll de $($newest.FullName) é da versão $found, mas o ONNX Runtime 1.32 precisa da $vcMinimum ou mais nova " +
        "(com uma mais antiga, o GoStage cai ao separar a voz). Atualize o Visual Studio ou o Build Tools com C++ " +
        "para a versão 2022 17.10 ou mais nova e rode o script de novo.")
    }
  }
  return $newest.FullName
}

$model = Get-SeparationModel
$crt = Find-VcRuntime
Write-Host "Visual C++: $crt"

Push-Location $root
try {
  & npm run build:desktop
  if ($LASTEXITCODE -ne 0) { throw "npm run build:desktop falhou (código $LASTEXITCODE)." }
} finally {
  Pop-Location
}

$app = Join-Path $Output 'app'
if (Test-Path $app) { Remove-Item $app -Recurse -Force }
& dotnet publish (Join-Path $PSScriptRoot 'GoStage.Desktop.csproj') -c Release -r win-x64 --self-contained true "-p:Version=$version" -o $app
if ($LASTEXITCODE -ne 0) { throw "dotnet publish falhou (código $LASTEXITCODE)." }
if (-not (Test-Path (Join-Path $app 'web\index.html'))) { throw 'A interface (web\index.html) não entrou no app.' }
if (-not (Test-Path (Join-Path $app 'GoStage.exe'))) { throw 'O GoStage.exe não saiu do dotnet publish.' }
# Nada com o nome antigo (StageCue) pode ir no instalador: ele apaga esses arquivos ao atualizar.
$antigos = @(Get-ChildItem $app -Filter 'StageCue*' -File)
if ($antigos.Count -gt 0) { throw "Arquivos com o nome antigo no app: $($antigos.Name -join ', ')." }

# Separação de voz: o modelo em ia\ e as DLLs do Visual C++ junto do onnxruntime.dll.
if (-not (Test-Path (Join-Path $app 'onnxruntime.dll'))) { throw 'O onnxruntime.dll não entrou no app.' }
if (-not (Test-Path (Join-Path $app 'AVISOS-DE-TERCEIROS.txt'))) { throw 'Os avisos de terceiros não entraram no app.' }
if (-not (Test-Path (Join-Path $app 'TERMOS-DE-USO.txt'))) { throw 'Os termos de uso não entraram no app.' }
# Os termos que o instalador mostra são a licença do GoStage: o mesmo texto do LICENSE da raiz.
$licenca = Get-Content (Join-Path $root 'LICENSE') -Raw -Encoding UTF8
$termos = Get-Content (Join-Path $PSScriptRoot 'TERMOS-DE-USO.txt') -Raw -Encoding UTF8
if ($licenca -ne $termos) { throw 'desktop\TERMOS-DE-USO.txt difere do LICENSE da raiz: copie o texto da licença para os termos (UTF-8 com BOM).' }
$ia = Join-Path $app 'ia'
New-Item -ItemType Directory -Force $ia | Out-Null
Copy-Item $model $ia
if (-not (Test-Sha256 (Join-Path $ia $modelName) $modelSha256)) { throw 'O modelo copiado para ia\ não confere.' }
if (-not (Test-Sha256 (Join-Path $ia $beatModelName) $beatModelSha256)) { throw 'O modelo de batidas não entrou no app (ou não confere).' }
foreach ($dll in $vcRuntime) { Copy-Item (Join-Path $crt $dll) $app }

$iscc = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'
if (-not (Test-Path $iscc)) { throw "Inno Setup 6 não encontrado ($iscc)." }
& $iscc /Q "/DAppVersion=$version" "/DAppDir=$app" "/O$Output" (Join-Path $PSScriptRoot 'installer\GoStage.iss')
if ($LASTEXITCODE -ne 0) { throw "Inno Setup falhou (código $LASTEXITCODE)." }

$setup = Join-Path $Output 'GoStageSetup.exe'
Write-Host ('Instalador: {0} ({1:N1} MB)' -f $setup, ((Get-Item $setup).Length / 1MB))
