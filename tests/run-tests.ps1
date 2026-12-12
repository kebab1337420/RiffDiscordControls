$test = Join-Path $PSScriptRoot "test-riff-loop.js"
& node $test
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}

$test = Join-Path $PSScriptRoot "test-riff-queue.js"
& node $test
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}

$esbuildMain = Join-Path $env:APPDATA "Vencord\node_modules\esbuild\lib\main.js"
$testEntry = Join-Path $PSScriptRoot "test-bridge.ts"
$testOut = Join-Path $env:TEMP "riff-bridge-test.mjs"
if (Test-Path -LiteralPath $esbuildMain) {
    $env:ESBUILD_MAIN = $esbuildMain
    $env:ESBUILD_ENTRY = $testEntry
    $env:ESBUILD_OUT = $testOut
    node -e "require(process.env.ESBUILD_MAIN).buildSync({entryPoints:[process.env.ESBUILD_ENTRY], bundle:true, platform:'node', format:'esm', outfile:process.env.ESBUILD_OUT})"
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Failed to bundle the bridge test."
        exit 1
    }
    node $testOut
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
} else {
    Write-Warning "Vencord esbuild not found; skipping the bridge routing test."
}

exit 0