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
    # A corrupted plugin setting can be hundreds of MB of mojibake. Converting
    # that with ConvertFrom-Json/ConvertTo-Json can OOM and make the installer
    # report a false failure. Collapse only oversized JSON string literals.
    $settingsItem = Get-Item -LiteralPath $settingsPath
    if ($settingsItem.Length -gt 5MB) {
        $node = (Get-Command node -ErrorAction SilentlyContinue).Source
        if (-not $node) {
            $ok = $false
            $messages += "Node was not found to repair the oversized Vencord settings file."
        } else {
            $repairScript = Join-Path $env:TEMP "riffcontrols-settings-repair-$PID.js"
            $repairBody = @'
const fs = require("fs");
const readline = require("readline");
const file = process.argv[2];
const tmp = file + ".tmp";
const input = fs.createReadStream(file);
const output = fs.createWriteStream(tmp);
const rl = readline.createInterface({ input, crlfDelay: Infinity });
let lineNo = 0;
let huge = 0;

rl.on("line", (line) => {
    lineNo++;
    if (line.length > 1000000) {
        huge++;
        const colon = line.indexOf(":");
        const comma = line.trimEnd().endsWith(",");
        if (colon < 0 || !comma) {
            output.destroy();
            rl.close();
            fs.unlink(tmp, () => {});
            console.error("UNSUPPORTED_HUGE_LINE");
            process.exit(2);
        }
        output.write(line.slice(0, colon + 1) + ' ""' + "," + "\n");
    } else {
        output.write(line + "\n");
    }
});

rl.on("close", () => {
    output.end(() => {
        fs.renameSync(tmp, file);
        console.log("REPAIRED lines", lineNo, "huge", huge);
    });
});

rl.on("error", (error) => {
    console.error(error);
    process.exit(2);
});

output.on("error", (error) => {
    console.error(error);
    process.exit(2);
});
'@
            Set-Content -LiteralPath $repairScript -Value $repairBody -Encoding UTF8
            & $node $repairScript $settingsPath
            $repairExit = $LASTEXITCODE
            Remove-Item -LiteralPath $repairScript -Force -ErrorAction SilentlyContinue
            if ($repairExit -eq 0) {
                $messages += "Repaired an oversized value in Vencord settings."
                Write-Host "Repaired an oversized value in $settingsPath"
            } else {
                $ok = $false
                $messages += "Could not repair the oversized Vencord settings file; it was left unchanged."
            }
        }
    }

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