<#
.SYNOPSIS
  Gera o instalador do StageCue para Windows (StageCueSetup.exe).
.DESCRIPTION
  1. Interface no modo desktop (npm run build:desktop -> dist-desktop).
  2. App de Windows (WebView2) publicado self-contained para win-x64: nenhum computador
     precisa ter o .NET instalado.
  3. Inno Setup 6 empacota tudo num instalador em português.
  A versão vem do package.json. Roda no Windows PowerShell 5.1 e no PowerShell 7.
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File desktop\Gerar-Instalador.ps1
#>
param(
  [string]$Output = (Join-Path (Split-Path $PSScriptRoot -Parent) 'dist-instalador')
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$version = (Get-Content (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
if (-not $version) { throw 'package.json sem "version".' }
Write-Host "StageCue $version"

Push-Location $root
try {
  & npm run build:desktop
  if ($LASTEXITCODE -ne 0) { throw "npm run build:desktop falhou (código $LASTEXITCODE)." }
} finally {
  Pop-Location
}

$app = Join-Path $Output 'app'
if (Test-Path $app) { Remove-Item $app -Recurse -Force }
& dotnet publish (Join-Path $PSScriptRoot 'StageCue.Desktop.csproj') -c Release -r win-x64 --self-contained true "-p:Version=$version" -o $app
if ($LASTEXITCODE -ne 0) { throw "dotnet publish falhou (código $LASTEXITCODE)." }
if (-not (Test-Path (Join-Path $app 'web\index.html'))) { throw 'A interface (web\index.html) não entrou no app.' }

$iscc = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'
if (-not (Test-Path $iscc)) { throw "Inno Setup 6 não encontrado ($iscc)." }
& $iscc /Q "/DAppVersion=$version" "/DAppDir=$app" "/O$Output" (Join-Path $PSScriptRoot 'installer\StageCue.iss')
if ($LASTEXITCODE -ne 0) { throw "Inno Setup falhou (código $LASTEXITCODE)." }

$setup = Join-Path $Output 'StageCueSetup.exe'
Write-Host ('Instalador: {0} ({1:N1} MB)' -f $setup, ((Get-Item $setup).Length / 1MB))
