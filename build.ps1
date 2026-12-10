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
        throw "Source introuvable : $path"
    }
}
if (-not (Test-Path -LiteralPath $makensis)) {
    throw "makensis.exe introuvable : $makensis"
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
        throw "makensis a echoue (code $LASTEXITCODE)"
    }
} finally {
    Pop-Location
}

$exe = Join-Path $dist 'RiffDiscordControls-Setup-1.2.0.exe'
if (-not (Test-Path -LiteralPath $exe)) {
    throw "Installeur non genere : $exe"
}

Get-Item -LiteralPath $exe | Select-Object FullName, Length, LastWriteTime
