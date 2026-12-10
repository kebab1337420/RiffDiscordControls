$test = Join-Path $PSScriptRoot "test-riff-loop.js"
& node $test
exit $LASTEXITCODE