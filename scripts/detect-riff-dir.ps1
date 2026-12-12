$ErrorActionPreference = 'SilentlyContinue'

function Read-DataDir([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try {
        $cfg = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
        if ($cfg -and $cfg.PSObject.Properties.Name -contains 'dataDir' -and $cfg.dataDir) {
            return [string]$cfg.dataDir
        }
    } catch {}
    return $null
}

# Riff stores its config and plugins in the data directory, which defaults to
# %LOCALAPPDATA%\Riff but can point anywhere (config.json -> dataDir). Do not
# assume %APPDATA%\Riff: the app will not read plugins from there.
$candidates = @()

if ($env:RIFF_DATA_DIR) {
    $candidates += $env:RIFF_DATA_DIR
}

$localConfig = Join-Path $env:LOCALAPPDATA 'Riff\config.json'
$roamingConfig = Join-Path $env:APPDATA 'Riff\config.json'
$dataDir = Read-DataDir $localConfig
if (-not $dataDir) { $dataDir = Read-DataDir $roamingConfig }
if ($dataDir) {
    $candidates += $dataDir
}

$candidates += (Join-Path $env:LOCALAPPDATA 'Riff')
$candidates += (Join-Path $env:APPDATA 'Riff')

foreach ($root in $candidates) {
    if (Test-Path -LiteralPath (Join-Path $root 'plugins')) {
        [Console]::Out.Write($root)
        exit 0
    }
}

# A configured dataDir should still be used even before its plugins folder exists;
# the installer creates and enables the plugin there.
if ($dataDir) {
    [Console]::Out.Write($dataDir)
    exit 0
}

[Console]::Out.Write((Join-Path $env:LOCALAPPDATA 'Riff'))
