$ErrorActionPreference = 'SilentlyContinue'

$configDir = Join-Path $env:LOCALAPPDATA 'Riff'
$configPath = Join-Path $configDir 'config.json'
$dir = $null

if (Test-Path $configPath) {
    try {
        $json = Get-Content $configPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        if ($json.dataDir -and ([string]$json.dataDir).Trim()) {
            $dir = [string]$json.dataDir
        }
    } catch {
    }
}

if (-not $dir) {
    $dir = $configDir
}

[Console]::Out.Write($dir)
