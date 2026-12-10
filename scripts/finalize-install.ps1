param(
    [Parameter(Mandatory = $true)]
    [string]$VencordDir,

    [Parameter(Mandatory = $true)]
    [string]$Marker,

    [Parameter(Mandatory = $true)]
    [string]$RiffPluginPath,

    [Parameter(Mandatory = $true)]
    [string]$ResultPath,

    [string]$Version = "",
    [string]$RiffEnabled = "0",
    [string]$VencordBuild = "0"
)

$ErrorActionPreference = 'Stop'
$ok = $true
$messages = @()

$renderer = Join-Path $VencordDir 'dist\renderer.js'
if (-not (Test-Path -LiteralPath $renderer)) {
    $ok = $false
    $messages += "Vencord renderer.js was not found."
} else {
    try {
        $rendererText = Get-Content -LiteralPath $renderer -Raw
        if ($rendererText -notlike "*$Marker*") {
            $ok = $false
            $messages += "The Vencord build does not contain the RiffControls marker."
        }
    } catch {
        $ok = $false
        $messages += "Could not read the Vencord build."
    }
}

$settingsPath = Join-Path $VencordDir 'settings\settings.json'
if (-not (Test-Path -LiteralPath $settingsPath)) {
    $ok = $false
    $messages += "Vencord settings.json was not found."
} else {
    try {
        $json = Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json
        if (-not ($json.PSObject.Properties.Name -contains 'plugins')) {
            $json | Add-Member -NotePropertyName plugins -NotePropertyValue ([pscustomobject]@{}) -Force
        }

        $plugins = $json.plugins
        if (-not ($plugins.PSObject.Properties.Name -contains 'RiffControls')) {
            $plugins | Add-Member -NotePropertyName RiffControls -NotePropertyValue ([pscustomobject]@{}) -Force
        }

        $plugins.RiffControls.enabled = $true
        $serialized = $json | ConvertTo-Json -Depth 20
        [IO.File]::WriteAllText($settingsPath, $serialized, (New-Object System.Text.UTF8Encoding($false)))
    } catch {
        $ok = $false
        $messages += "Could not enable RiffControls in Vencord settings: $($_.Exception.Message)"
    }
}

if (-not (Test-Path -LiteralPath $RiffPluginPath)) {
    $ok = $false
    $messages += "The Riff plugin file was not found."
} else {
    try {
        $riffText = Get-Content -LiteralPath $RiffPluginPath -Raw
        if ($Version -and $riffText -notlike "*@version $Version*") {
            $ok = $false
            $messages += "The Riff plugin version does not match the installer."
        }
    } catch {
        $ok = $false
        $messages += "Could not read the Riff plugin file."
    }
}

if ($RiffEnabled -ne "1") {
    $ok = $false
    $messages += "The Riff plugin was not enabled."
}

if ($VencordBuild -ne "1") {
    $ok = $false
    $messages += "The Vencord build did not complete."
}

$result = [ordered]@{
    ok = $ok
    version = $Version
    vencordBuild = ($VencordBuild -eq "1")
    riffPlugin = ($RiffEnabled -eq "1")
    message = ($messages -join " ")
    timestamp = (Get-Date).ToUniversalTime().ToString("o")
}

$resultDir = Split-Path -Parent $ResultPath
if ($resultDir) {
    New-Item -ItemType Directory -Path $resultDir -Force | Out-Null
}

[IO.File]::WriteAllText(
    $ResultPath,
    ($result | ConvertTo-Json -Compress),
    (New-Object System.Text.UTF8Encoding($false))
)

if ($ok) {
    exit 0
}

Write-Output ($messages -join " ")
exit 1