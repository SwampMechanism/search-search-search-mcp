# Fetches the GAIA 2023 validation metadata from a public mirror of the gated
# gaia-benchmark/GAIA dataset, keeps the Level 3 slice, and downloads the
# attachments those questions need. Requires nothing but PowerShell 7.

param(
    [string]$OutDir = $PSScriptRoot,
    [string]$Mirror = 'evatan/GAIA'
)

$ErrorActionPreference = 'Stop'
$rawPath = Join-Path $OutDir 'validation-rows.json'
$level3Path = Join-Path $OutDir 'gaia-level3.json'
$filesDir = Join-Path $OutDir 'files'
$base = 'https://datasets-server.huggingface.co/rows?dataset=cmriat/gaia&config=default&split=validation'

function Get-Page([int]$offset) {
    for ($attempt = 0; $attempt -lt 8; $attempt++) {
        try {
            return Invoke-RestMethod -Uri "$base&offset=$offset&length=100" -TimeoutSec 90
        } catch {
            $wait = 10 + 5 * $attempt
            Write-Host "  retry offset=$offset after ${wait}s ($($_.Exception.Message))"
            Start-Sleep -Seconds $wait
        }
    }
    throw "datasets-server kept failing at offset $offset"
}

$rows = @()
if (Test-Path $rawPath) {
    $rows = Get-Content $rawPath -Raw | ConvertFrom-Json
    Write-Host "using cached rows: $($rows.Count)"
} else {
    Write-Host 'fetching validation rows from mirror'
    $first = Get-Page 0
    $rows = @($first.rows | ForEach-Object { $_.row })
    Start-Sleep -Seconds 3
    $second = Get-Page 100
    $rows += @($second.rows | ForEach-Object { $_.row })
    if ($rows.Count -ne $first.num_rows_total) {
        throw "expected $($first.num_rows_total) rows, got $($rows.Count)"
    }
    $rows | ConvertTo-Json -Depth 8 | Set-Content $rawPath -Encoding utf8
    Write-Host "cached rows: $($rows.Count) -> $rawPath"
}

$level3 = @($rows | Where-Object { "$($_.level)" -eq '3' })
if ($level3.Count -ne 26) { throw "expected 26 level-3 questions, got $($level3.Count)" }

$out = foreach ($row in $level3) {
    $answer = $row.golden_answers
    if ($answer -is [System.Array]) { $answer = $answer[0] }
    [pscustomobject]@{
        task_id   = $row.id
        level     = 3
        question  = $row.question
        answer    = $answer
        file_name = if ($row.file_name) { (Split-Path -Leaf $row.file_path) } else { $null }
    }
}
$out | ConvertTo-Json -Depth 4 | Set-Content $level3Path -Encoding utf8
Write-Host "level 3 questions: $($out.Count) -> $level3Path"

$withFiles = @($out | Where-Object { $_.file_name })
Write-Host "questions with attachments: $($withFiles.Count)"
New-Item -ItemType Directory -Force -Path $filesDir | Out-Null
foreach ($item in $withFiles) {
    $target = Join-Path $filesDir $item.file_name
    if (Test-Path $target) { Write-Host "  have $($item.file_name)"; continue }
    $url = "https://huggingface.co/datasets/$Mirror/resolve/main/2023/validation/$($item.file_name)"
    for ($attempt = 0; $attempt -lt 4; $attempt++) {
        try {
            Invoke-WebRequest -Uri $url -OutFile $target -TimeoutSec 120
            Write-Host ("  downloaded {0} ({1} bytes)" -f $item.file_name, (Get-Item $target).Length)
            break
        } catch {
            Start-Sleep -Seconds (5 + 5 * $attempt)
            if ($attempt -eq 3) { Write-Host "  FAILED $($item.file_name): $($_.Exception.Message)" }
        }
    }
    Start-Sleep -Seconds 1
}

'--- summary'
$answersEmpty = @($out | Where-Object { -not $_.answer })
"questions: $($out.Count); empty answers: $($answersEmpty.Count); attachments on disk: $((Get-ChildItem $filesDir -File).Count)"
