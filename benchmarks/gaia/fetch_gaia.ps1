# Compatibility entry point: downloads only from the official gated GAIA dataset.
param([string]$OutDir = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
python (Join-Path $PSScriptRoot 'fetch_gaia.py') --out-dir $OutDir
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
