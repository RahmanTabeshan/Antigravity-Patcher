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

$npmCommand = Get-Command npm -ErrorAction SilentlyContinue
if (-not $npmCommand) {
    throw 'npm was not found on PATH. Install Node.js 22.12 or higher before building.'
}

Push-Location -LiteralPath $projectRoot
try {
    Write-Host 'Running test suite before packaging...'
    & npm test
    if ($LASTEXITCODE -ne 0) {
        throw "Test suite failed (exit code $LASTEXITCODE). Portable package was not created."
    }
}
finally {
    Pop-Location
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
$launcherCompiled = $false
if ((Test-Path -LiteralPath $launcherSource -PathType Leaf) -and (Test-Path -LiteralPath $cscPath -PathType Leaf)) {
    & $cscPath /nologo /target:winexe /optimize+ /platform:anycpu /reference:System.Windows.Forms.dll /reference:System.Management.dll "/out:$launcherExe" $launcherSource
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to compile AntigravityLauncher.cs (exit code $LASTEXITCODE)."
    }
    $launcherCompiled = $true
}
else {
    Write-Host 'csc.exe was not found; validating the prebuilt launcher executable instead.'
}

if (-not (Test-Path -LiteralPath $launcherExe -PathType Leaf)) {
    throw 'Antigravity Patcher.exe is missing. Install .NET Framework 4.x (csc.exe) or restore the prebuilt executable.'
}
try {
    $versionInfo = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($launcherExe)
}
catch {
    throw "Antigravity Patcher.exe is not a valid Windows executable: $launcherExe"
}
$launcherVersion = [string]$versionInfo.FileVersion
if (-not $launcherVersion) {
    throw 'Antigravity Patcher.exe has no file version metadata.'
}
if (-not $launcherVersion.StartsWith("$version.")) {
    $reason = if ($launcherCompiled) { 'compiled launcher' } else { 'prebuilt launcher (csc.exe unavailable)' }
    throw "The $reason version $launcherVersion does not match package.json version $version. Rebuild the launcher with .NET Framework csc.exe before packaging."
}

$requiredFiles = @(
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

$srcDir = Join-Path $projectRoot 'src'
$requiredSrcFiles = @(
    'core\index.js',
    'core\region-patcher.js',
    'cli\index.js',
    'gui\server.js',
    'gui\public\index.html',
    'gui\public\css\base.css',
    'gui\public\css\fonts.css',
    'gui\public\css\region.css'
)
foreach ($rel in $requiredSrcFiles) {
    $fullPath = Join-Path $srcDir $rel
    if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
        throw "Required source file is missing: src\$rel"
    }
}

$fontsDir = Join-Path $projectRoot 'fonts'
if (-not (Test-Path -LiteralPath $fontsDir -PathType Container)) {
    throw 'fonts/ directory is missing.'
}

$fontFolders = @(Get-ChildItem -LiteralPath $fontsDir -Directory)
if ($fontFolders.Count -eq 0) {
    throw 'fonts/ directory has no font family folders.'
}
foreach ($fontFolder in $fontFolders) {
    $fontLicense = Join-Path $fontFolder.FullName 'OFL.txt'
    if (-not (Test-Path -LiteralPath $fontLicense -PathType Leaf)) {
        throw "Missing OFL license file for bundled font family: $($fontFolder.Name)/OFL.txt"
    }
    $licenseText = Get-Content -LiteralPath $fontLicense -Raw -Encoding UTF8
    if ($licenseText -notmatch 'SIL OPEN FONT LICENSE Version 1\.1') {
        throw "Invalid OFL license file for bundled font family: $($fontFolder.Name)/OFL.txt"
    }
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

Copy-Item -LiteralPath $srcDir -Destination (Join-Path $stageDir 'src') -Recurse -Force
Copy-Item -LiteralPath $fontsDir -Destination (Join-Path $stageDir 'fonts') -Recurse -Force
Copy-Item -LiteralPath (Join-Path $projectRoot 'node_modules') -Destination (Join-Path $stageDir 'node_modules') -Recurse -Force

$docsDir = Join-Path $projectRoot 'docs'
if (Test-Path -LiteralPath $docsDir -PathType Container) {
    Copy-Item -LiteralPath $docsDir -Destination (Join-Path $stageDir 'docs') -Recurse -Force
}

New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    $stagePrefix = (Resolve-Path -LiteralPath $stageDir).Path.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    Get-ChildItem -LiteralPath $stageDir -Recurse -File | ForEach-Object {
        $rel = $_.FullName.Substring($stagePrefix.Length).Replace('\', '/')
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
}
finally {
    $zip.Dispose()
}

$hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
$shaLine = "$hash  $stageName.zip"
Set-Content -LiteralPath $shaPath -Value $shaLine -Encoding ASCII -NoNewline

$sizeMb = [Math]::Round((Get-Item -LiteralPath $zipPath).Length / 1MB, 2)
Write-Host 'Portable package created:'
Write-Host "  Folder: $stageDir"
Write-Host "  ZIP   : $zipPath ($sizeMb MB)"
Write-Host "  SHA256: $shaPath"
Write-Host "  Hash  : $hash"
