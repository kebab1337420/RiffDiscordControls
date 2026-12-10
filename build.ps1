$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$payload = Join-Path $root 'payload'
$payloadPlugins = Join-Path $payload 'riffControls'
$dist = Join-Path $root 'dist'
$riffPlugin = Join-Path $root 'src\riff-discord-controls.js'
$vencordPlugin = Join-Path $root 'src\riffControls'
$makensis = 'C:\Program Files (x86)\NSIS\makensis.exe'

foreach ($path in @($riffPlugin, $vencordPlugin)) {
    if (-not (Test-Path -LiteralPath $path)) {
        throw "Source not found: $path"
    }
}
if (-not (Test-Path -LiteralPath $makensis)) {
    throw "makensis.exe not found: $makensis"
}

$versionFile = Join-Path $root 'version.txt'
if (-not (Test-Path -LiteralPath $versionFile)) {
    throw "version.txt not found"
}
$version = (Get-Content -LiteralPath $versionFile -Raw).Trim()
if (-not $version) {
    throw "version.txt is empty"
}

function Assert-Version([string]$File, [string]$Needle) {
    $path = Join-Path $root $File
    if (-not (Test-Path -LiteralPath $path)) {
        throw "Version check: missing $File"
    }
    $text = Get-Content -LiteralPath $path -Raw
    if ($text -notlike "*$Needle*") {
        throw "Version mismatch in $File`: expected '$Needle'"
    }
}

Assert-Version 'installer.nsi' ('!define APP_VERSION "' + $version + '"')
Assert-Version 'installer.nsi' ('VIProductVersion "' + $version + '.0"')
Assert-Version 'installer.nsi' ('riff-controls-build-' + $version)
Assert-Version 'src\riffControls\index.tsx' ('const VERSION = "' + $version + '"')
Assert-Version 'src\riffControls\index.tsx' ('riff-controls-build-' + $version)
Assert-Version 'src\riff-discord-controls.js' ('* @version ' + $version)

$testRunner = Join-Path $root 'tests\run-tests.ps1'
if (Test-Path -LiteralPath $testRunner) {
    & $testRunner
    if ($LASTEXITCODE -ne 0) {
        throw "Tests failed"
    }
}

if (Test-Path -LiteralPath $payload) {
    Remove-Item -LiteralPath $payload -Recurse -Force
}
New-Item -ItemType Directory -Path $payloadPlugins -Force | Out-Null
New-Item -ItemType Directory -Path $dist -Force | Out-Null

Copy-Item -LiteralPath $riffPlugin -Destination (Join-Path $payload 'riff-discord-controls.js')
Copy-Item -Path (Join-Path $vencordPlugin '*') -Destination $payloadPlugins -Recurse -Force
Copy-Item -Path (Join-Path $root 'scripts\*.ps1') -Destination $payload

Push-Location $root
try {
    & $makensis /V2 'installer.nsi'
    if ($LASTEXITCODE -ne 0) {
        throw "makensis failed (code $LASTEXITCODE)"
    }
} finally {
    Pop-Location
}

$exe = Join-Path $dist "RiffDiscordControls-Setup-$version.exe"
if (-not (Test-Path -LiteralPath $exe)) {
    throw "Installer not generated: $exe"
}

Get-Item -LiteralPath $exe | Select-Object FullName, Length, LastWriteTime
