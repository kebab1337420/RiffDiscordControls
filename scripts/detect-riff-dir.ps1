$ErrorActionPreference = 'SilentlyContinue'

$configDir = Join-Path $env:APPDATA 'Riff'
$configPath = Join-Path $configDir 'config.json'
$dir = $null

# The plugins live next to the Riff config, not in its music library
# (config.json's "dataDir" is the library, e.g. E:\musiques). Prefer a data
# directory that actually contains a plugins folder.
if (Test-Path (Join-Path $configDir 'plugins')) {
    $dir = $configDir
} else {
    foreach ($root in @((Join-Path $env:APPDATA 'Riff'), (Join-Path $env:LOCALAPPDATA 'Riff'))) {
        if (Test-Path (Join-Path $root 'plugins')) {
            $dir = $root
            break
        }
    }
}

if (-not $dir) {
    $dir = $configDir
}

[Console]::Out.Write($dir)
