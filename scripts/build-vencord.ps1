param(
    [Parameter(Mandatory = $true)]
    [string]$VencordDir,

    [switch]$Typecheck
)

$ErrorActionPreference = 'Stop'
$logPath = Join-Path $env:TEMP 'RiffDiscordControls-build.log'
$stdoutPath = Join-Path $env:TEMP 'RiffDiscordControls-build.out.log'
$stderrPath = Join-Path $env:TEMP 'RiffDiscordControls-build.err.log'
$code = 0
$pushed = $false

if (Test-Path $logPath) {
    Remove-Item -LiteralPath $logPath -Force -ErrorAction SilentlyContinue
}

function Write-Log([string]$Message) {
    Write-Host $Message
    Add-Content -LiteralPath $logPath -Value $Message
}

function Invoke-Native([string]$Exe, [string[]]$Arguments, [string]$WorkingDirectory) {
    Remove-Item -LiteralPath $stdoutPath, $stderrPath -Force -ErrorAction SilentlyContinue
    $process = Start-Process -FilePath $Exe -ArgumentList $Arguments -WorkingDirectory $WorkingDirectory `
        -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath `
        -NoNewWindow -Wait -PassThru
    foreach ($path in @($stdoutPath, $stderrPath)) {
        if (Test-Path -LiteralPath $path) {
            Get-Content -LiteralPath $path | ForEach-Object {
                Write-Host $_
                Add-Content -LiteralPath $logPath -Value $_
            }
        }
    }
    return $process.ExitCode
}

try {
    if (-not (Test-Path (Join-Path $VencordDir 'package.json'))) {
        Write-Log "Vencord source install not found: $VencordDir"
        $code = 2
    } elseif (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        Write-Log 'node.exe was not found in PATH.'
        $code = 3
    } else {
        Push-Location $VencordDir
        $pushed = $true

        $nodeExe = (Get-Command node).Source
        $esbuild = Join-Path $VencordDir 'node_modules\esbuild'
        if (-not (Test-Path $esbuild)) {
            $npx = Get-Command npx -ErrorAction SilentlyContinue
            if (-not $npx) {
                Write-Log 'npx was not found in PATH; cannot install dependencies.'
                $code = 4
            } else {
                Write-Log 'Installing Vencord dependencies...'
                $exit = Invoke-Native $npx.Source @('-y', 'pnpm@11.9.0', 'install', '--frozen-lockfile') $VencordDir
                if ($exit -ne 0) {
                    Write-Log "pnpm install failed with exit code $exit."
                    $code = 4
                }
            }
        }

        if ($code -eq 0) {
            Write-Log 'Building Vencord...'
            $exit = Invoke-Native $nodeExe @('scripts/build/build.mjs') $VencordDir
            if ($exit -ne 0) {
                Write-Log "Vencord build failed with exit code $exit."
                $code = 5
            } elseif (-not (Test-Path (Join-Path $VencordDir 'dist\renderer.js'))) {
                Write-Log 'Build finished but dist\renderer.js is missing.'
                $code = 5
            } elseif ($Typecheck) {
                $tsc = Join-Path $VencordDir 'node_modules\typescript\bin\tsc'
                if (Test-Path -LiteralPath $tsc) {
                    Write-Log 'Typechecking...'
                    $exit = Invoke-Native $nodeExe @($tsc, '--noEmit', '-p', 'tsconfig.json') $VencordDir
                    if ($exit -ne 0) {
                        Write-Log 'Typecheck failed.'
                        $code = 6
                    }
                }
            }
        }
    }
} catch {
    Write-Log "ERROR: $($_.Exception.Message)"
    Write-Log "STACK: $($_.ScriptStackTrace)"
    $code = 1
} finally {
    if ($pushed) {
        Pop-Location
    }
}

exit $code
