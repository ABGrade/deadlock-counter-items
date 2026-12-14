$ErrorActionPreference = 'Stop'
$encoding = [Text.UTF8Encoding]::new($false)
$recorder = Join-Path (Split-Path $PSScriptRoot) 'scripts/collect-counter-items.ps1'
$cache = Join-Path (Split-Path (Split-Path $PSScriptRoot)) 'codex-team/.cache'
$root = Join-Path $cache ('counter-items-recorder-' + [Guid]::NewGuid().ToString('N'))
$inputPath = Join-Path $root 'input console.log'
$outputPath = Join-Path $root 'out files'
$null = [IO.Directory]::CreateDirectory($root)
$prefix = '11/30 22:53:16 [PanoramaScript] [CounterItemsTelemetry] '

function New-Line([int]$match, [int]$seq, [string]$event = 'inventory') {
    return $prefix + ('{{"schema":1,"session":"fixture","match":{0},"seq":{1},"event":"{2}"}}' -f
        $match, $seq, $event)
}

function Read-Match([int]$match) {
    $path = Join-Path $outputPath "match-fixture-$match.jsonl"
    if ([IO.File]::Exists($path)) { return [IO.File]::ReadAllLines($path, $encoding) }
}

function Assert-Sequences([int]$match, [string]$expected) {
    $actual = @((Read-Match $match) | ForEach-Object { (ConvertFrom-Json $_).seq }) -join ','
    if ($actual -ne $expected) { throw "Match ${match}: expected <$expected>, got <$actual>." }
}

function Wait-ForSequence([int]$match, [int]$sequence) {
    $deadline = [DateTime]::UtcNow.AddSeconds(12)
    do {
        $last = @(Read-Match $match)[-1]
        if ($last -and (ConvertFrom-Json $last).seq -eq $sequence) { return }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Match $match did not record sequence $sequence."
}

$partial = New-Line 1 4
$initial = @(
    (New-Line 1 0 'match_start'),
    ('x' * 2MB),
    (New-Line 1 1 'match_start'),
    ('other log source ' + (New-Line 1 101)),
    ((New-Line 1 102).Replace('[PanoramaScript] ', '[PanoramaScript] bad prefix ')),
    ((New-Line 1 103).Replace('"fixture"', '"../outside"')),
    ((New-Line 1 104).Replace('"schema":1', '"schema":true')),
    (New-Line 2 2 'lineup'),
    (New-Line 1 3),
    $partial.Substring(0, $partial.Length - 1)
) -join "`r`n"
[IO.File]::WriteAllText($inputPath, $initial, $encoding)

& $recorder -Log $inputPath -Output $outputPath -Once
& $recorder -Log $inputPath -Output $outputPath -Once
Assert-Sequences 1 '0,1,3'
Assert-Sequences 2 '2'
if (@(Get-ChildItem -LiteralPath $outputPath -File).Count -ne 2) { throw 'Unexpected output files.' }

try {
    & $recorder -Log $inputPath -Output $outputPath -PollSeconds 1 -Start
    [IO.File]::AppendAllText($inputPath, "}`n$(New-Line 1 5 'display')`n", $encoding)
    Wait-ForSequence 1 5
    Assert-Sequences 1 '0,1,3,4,5'

    $oldLength = [IO.FileInfo]::new($inputPath).Length
    $rotated = ('y' * $oldLength) + "`n$(New-Line 1 5 'display')`n$(New-Line 3 6 'match_start')`n"
    [IO.File]::WriteAllText($inputPath, $rotated, $encoding)
    Wait-ForSequence 3 6
    Assert-Sequences 1 '0,1,3,4,5'
    Assert-Sequences 3 '6'

    [IO.File]::WriteAllText($inputPath, "$(New-Line 3 7 'death')`n", $encoding)
    Wait-ForSequence 3 7
    Assert-Sequences 3 '6,7'

    [IO.File]::AppendAllText($inputPath, "$(New-Line 3 8 'match_end')`n", $encoding)
} finally {
    & $recorder -Output $outputPath -Stop
}
Wait-ForSequence 3 8
Assert-Sequences 3 '6,7,8'
Write-Output 'Collector passed late start, exact log filtering, partial lines, deduplication, rotation, and graceful stop.'
