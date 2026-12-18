[CmdletBinding()]
param(
    [string]$OutputDir
)

$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$packageJsonPath = Join-Path $projectRoot 'package.json'
if (-not (Test-Path -LiteralPath $packageJsonPath -PathType Leaf)) {
    throw "package.json not found at $packageJsonPath"
}

$pkg = Get-Content -LiteralPath $packageJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
$version = [string]$pkg.version
if (-not $version) {
    throw 'package.json has no version field.'
}

if (-not $OutputDir) {
    $OutputDir = Join-Path $projectRoot 'release'
}

$stageName = "Antigravity-Patcher-v$version-portable"
$stageDir = Join-Path $OutputDir $stageName
$zipPath = Join-Path $OutputDir "$stageName.zip"
$shaPath = Join-Path $OutputDir "$stageName.zip.sha256"

$launcherSource = Join-Path $projectRoot 'scripts\AntigravityLauncher.cs'
$launcherExe = Join-Path $projectRoot 'Antigravity Patcher.exe'
$cscPath = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if ((Test-Path -LiteralPath $launcherSource -PathType Leaf) -and (Test-Path -LiteralPath $cscPath -PathType Leaf)) {
    & $cscPath /nologo /target:winexe /optimize+ /platform:anycpu /reference:System.Windows.Forms.dll /reference:System.Management.dll "/out:$launcherExe" $launcherSource
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to compile AntigravityLauncher.cs (exit code $LASTEXITCODE)."
    }
}

$requiredFiles = @(
    'font-core.js',
    'font-gui.js',
    'font-patcher.js',
    'region-patcher.js',
    'Antigravity Patcher.exe',
    'Antigravity-Patcher.vbs',
    'package.json',
    'package-lock.json',
    'README.md',
    'README.en.md',
    'CHANGELOG.md',
    'LICENSE'
)

foreach ($file in $requiredFiles) {
    $fullPath = Join-Path $projectRoot $file
    if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
        throw "Required file is missing: $file"
    }
}

$fontsDir = Join-Path $projectRoot 'fonts'
if (-not (Test-Path -LiteralPath $fontsDir -PathType Container)) {
    throw 'fonts/ directory is missing.'
}

# Node.js itself is NOT bundled (system prerequisite); only @electron/asar and its
# dependencies are shipped from node_modules so patching works offline.
$asarPackage = Join-Path $projectRoot 'node_modules\@electron\asar\package.json'
if (-not (Test-Path -LiteralPath $asarPackage -PathType Leaf)) {
    throw 'node_modules/@electron/asar is not installed. Run "npm install" before building the portable package.'
}

if (Test-Path -LiteralPath $stageDir) {
    Remove-Item -LiteralPath $stageDir -Recurse -Force
}
if (Test-Path -LiteralPath $zipPath) {
    Remove-Item -LiteralPath $zipPath -Force
}
if (Test-Path -LiteralPath $shaPath) {
    Remove-Item -LiteralPath $shaPath -Force
}

New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

foreach ($file in $requiredFiles) {
    Copy-Item -LiteralPath (Join-Path $projectRoot $file) -Destination (Join-Path $stageDir $file) -Force
}

Copy-Item -LiteralPath $fontsDir -Destination (Join-Path $stageDir 'fonts') -Recurse -Force
Copy-Item -LiteralPath (Join-Path $projectRoot 'node_modules') -Destination (Join-Path $stageDir 'node_modules') -Recurse -Force

$docsDir = Join-Path $projectRoot 'docs'
if (Test-Path -LiteralPath $docsDir -PathType Container) {
    Copy-Item -LiteralPath $docsDir -Destination (Join-Path $stageDir 'docs') -Recurse -Force
}

New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
Compress-Archive -Path (Join-Path $stageDir '*') -DestinationPath $zipPath -CompressionLevel Optimal -Force

$hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
$shaLine = "$hash  $stageName.zip"
Set-Content -LiteralPath $shaPath -Value $shaLine -Encoding ASCII -NoNewline

$sizeMb = [Math]::Round((Get-Item -LiteralPath $zipPath).Length / 1MB, 2)
Write-Host 'Portable package created:'
Write-Host "  Folder: $stageDir"
Write-Host "  ZIP   : $zipPath ($sizeMb MB)"
Write-Host "  SHA256: $shaPath"
Write-Host "  Hash  : $hash"
