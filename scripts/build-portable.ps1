$ErrorActionPreference = 'Stop'

$rootDir = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content -Path (Join-Path $rootDir 'package.json') -Raw | ConvertFrom-Json
$version = $pkg.version

$releaseDir = Join-Path $rootDir 'release'
$stageDir = Join-Path $releaseDir "Antigravity-UI-Patcher-v$version-portable"
$zipPath = Join-Path $releaseDir "Antigravity-UI-Patcher-v$version-portable.zip"

if (Test-Path $stageDir) { Remove-Item -Recurse -Force $stageDir }
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

$filesToCopy = @(
  'font-core.js',
  'font-gui.js',
  'font-patcher.js',
  'region-patcher.js',
  'Antigravity-UI-Patcher.vbs',
  'package.json',
  'package-lock.json',
  'README.md',
  'README.en.md',
  'LICENSE',
  'CHANGELOG.md'
)

foreach ($f in $filesToCopy) {
  $src = Join-Path $rootDir $f
  if (Test-Path $src) {
    Copy-Item -Path $src -Destination (Join-Path $stageDir $f) -Force
  }
}

Copy-Item -Path (Join-Path $rootDir 'fonts') -Destination (Join-Path $stageDir 'fonts') -Recurse -Force

$compilerCandidates = @(
  (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
  (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
)
$compiler = $compilerCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $compiler) { throw 'The Windows C# compiler (csc.exe) is required to build the GUI launcher.' }
$launcherPath = Join-Path $stageDir 'Antigravity UI Patcher.exe'
& $compiler /nologo /target:winexe "/out:$launcherPath" /reference:System.Windows.Forms.dll /reference:System.dll (Join-Path $PSScriptRoot 'AntigravityLauncher.cs')
if ($LASTEXITCODE -ne 0) { throw "Launcher build failed with exit code $LASTEXITCODE" }

Push-Location $stageDir
try {
  npm ci --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) {
    throw "npm install failed with exit code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}

Compress-Archive -Path "$stageDir\*" -DestinationPath $zipPath -CompressionLevel Optimal
Remove-Item -Recurse -Force $stageDir

Write-Host "Portable package created (requires system Node.js >= 18): $zipPath"
