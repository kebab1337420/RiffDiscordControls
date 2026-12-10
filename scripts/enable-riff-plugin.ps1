param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Enable', 'Disable')]
    [string]$Mode,

    [Parameter(Mandatory = $true)]
    [string]$PluginsDir
)

$ErrorActionPreference = 'Stop'
$pluginFile = 'riff-discord-controls.js'
$statePath = Join-Path $PluginsDir 'plugins.json'

try {
    if ($Mode -eq 'Disable' -and -not (Test-Path $statePath)) {
        exit 0
    }

    if (-not (Test-Path $PluginsDir)) {
        New-Item -ItemType Directory -Path $PluginsDir -Force | Out-Null
    }

    if (Test-Path $statePath) {
        $json = Get-Content $statePath -Raw | ConvertFrom-Json
    } else {
        $json = [pscustomobject]@{}
    }

    if ($null -eq $json) {
        $json = [pscustomobject]@{}
    }

    if (-not ($json.PSObject.Properties.Name -contains 'enabled') -or $null -eq $json.enabled) {
        $json | Add-Member -NotePropertyName enabled -NotePropertyValue ([pscustomobject]@{}) -Force
    }

    if ($Mode -eq 'Enable') {
        $json.enabled | Add-Member -NotePropertyName $pluginFile -NotePropertyValue $true -Force
    } elseif ($json.enabled.PSObject.Properties.Name -contains $pluginFile) {
        $json.enabled.PSObject.Properties.Remove($pluginFile)
    }

    $text = $json | ConvertTo-Json -Depth 20
    [System.IO.File]::WriteAllText($statePath, $text, (New-Object System.Text.UTF8Encoding($false)))
    exit 0
} catch {
    Write-Error $_
    exit 1
}
