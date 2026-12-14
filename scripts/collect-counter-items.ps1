[CmdletBinding()]
param(
    [string]$Game,
    [string]$Log,
    [string]$Output,
    [ValidateRange(1, 60)]
    [int]$PollSeconds = 2,
    [switch]$Once,
    [switch]$Start,
    [switch]$Stop
)

$ErrorActionPreference = 'Stop'
if (!$Output) { $Output = Join-Path $PSScriptRoot 'Counter-Items-Matches' }
$encoding = [Text.UTF8Encoding]::new($false)
$share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
$limit = 2MB
$marker = '[CounterItemsTelemetry] '
$prefix = '^\d{2}/\d{2}\s+\d{2}:\d{2}:\d{2}\s+\[PanoramaScript\]\s+$'
$outputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
$digest = [Security.Cryptography.SHA256]::Create()
try {
    $folderId = [BitConverter]::ToString($digest.ComputeHash($encoding.GetBytes($outputPath.TrimEnd('\', '/').ToLowerInvariant()))).Replace('-', '')
} finally {
    $digest.Dispose()
}
$lockName = "Local\CounterItemsRecorder-$folderId"
$stopName = "$lockName-stop"

if ($Stop) {
    try {
        $signal = [Threading.EventWaitHandle]::OpenExisting($stopName)
        try { $null = $signal.Set() } finally { $signal.Dispose() }
        Write-Output 'Recorder stop requested.'
    } catch [Threading.WaitHandleCannotBeOpenedException] {
        Write-Output 'Recorder is already stopped.'
    }
    return
}

function Find-Deadlock {
    $steamPaths = [Collections.Generic.List[string]]::new()
    foreach ($key in @('HKCU:\Software\Valve\Steam', 'HKLM:\SOFTWARE\WOW6432Node\Valve\Steam')) {
        $settings = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
        foreach ($candidate in @($settings.SteamPath, $settings.InstallPath)) {
            if ($candidate) { $steamPaths.Add($candidate) }
        }
    }
    if (${env:ProgramFiles(x86)}) { $steamPaths.Add((Join-Path ${env:ProgramFiles(x86)} 'Steam')) }
    if ($env:ProgramFiles) { $steamPaths.Add((Join-Path $env:ProgramFiles 'Steam')) }

    $libraries = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($steam in $steamPaths) {
        $null = $libraries.Add($steam)
        $index = Join-Path $steam 'steamapps/libraryfolders.vdf'
        if (!(Test-Path -LiteralPath $index -PathType Leaf)) { continue }
        foreach ($entry in [regex]::Matches([IO.File]::ReadAllText($index), '(?m)^\s*"path"\s+"([^"]+)"')) {
            $null = $libraries.Add($entry.Groups[1].Value.Replace('\\', '\'))
        }
    }
    foreach ($library in $libraries) {
        $apps = Join-Path $library 'steamapps'
        $installDir = 'Deadlock'
        $manifest = Join-Path $apps 'appmanifest_1422450.acf'
        if (Test-Path -LiteralPath $manifest -PathType Leaf) {
            $entry = [regex]::Match([IO.File]::ReadAllText($manifest), '(?m)^\s*"installdir"\s+"([^\\/:*?"<>|]+)"')
            if ($entry.Success) { $installDir = $entry.Groups[1].Value }
        }
        $candidate = Join-Path $apps "common/$installDir"
        if (Test-Path -LiteralPath (Join-Path $candidate 'game/citadel/steam.inf') -PathType Leaf) { return $candidate }
    }
}

if (!$Log) {
    if (!$Game) { $Game = $env:DEADLOCK_DIR }
    if (!$Game) { $Game = Find-Deadlock }
    if (!$Game -or !(Test-Path -LiteralPath (Join-Path $Game 'game/citadel/steam.inf') -PathType Leaf)) {
        throw 'Deadlock was not found. Use -Game with the full path to its installation folder.'
    }
    $Log = Join-Path $Game 'game/citadel/console.log'
}
$logPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Log)
$null = [IO.Directory]::CreateDirectory($outputPath)

if ($Start -and !$Once) {
    # Start-Process needs Windows command-line quoting, including trailing slashes.
    $quote = { param($value) '"' + ($value -replace '(\\+)$', '$1$1') + '"' }
    $arguments = '-NoProfile -ExecutionPolicy Bypass -File {0} -Log {1} -Output {2} -PollSeconds {3}' -f
        (& $quote $PSCommandPath), (& $quote $logPath), (& $quote $outputPath), $PollSeconds
    Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -WindowStyle Hidden
    Write-Output "Match logs will be saved here: $outputPath"
    return
}

function Read-Bytes([IO.Stream]$stream, [byte[]]$buffer) {
    $read = 0
    while ($read -lt $buffer.Length) {
        $chunk = $stream.Read($buffer, $read, $buffer.Length - $read)
        if (!$chunk) { break }
        $read += $chunk
    }
    return $read
}

function Read-NewConsole($cursor) {
    $file = [IO.FileInfo]::new($logPath)
    if (!$file.Exists) {
        $cursor.More = $false
        $cursor.Stamp = $null
        return
    }
    $stamp = $file.CreationTimeUtc.Ticks
    $modified = $file.LastWriteTimeUtc.Ticks
    if ($stamp -eq $cursor.Stamp -and $modified -eq $cursor.Modified -and
        $file.Length -eq $cursor.Length -and !$cursor.More) { return }

    $stream = [IO.FileStream]::new($logPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
    try {
        $length = $stream.Length
        $reset = $stamp -ne $cursor.Stamp -or $length -lt $cursor.Offset
        if (!$reset -and $cursor.Anchor) {
            # Also detect a reset followed by enough new data to grow past the last offset.
            $stream.Position = $cursor.Offset - $cursor.Anchor.Length
            $anchor = [byte[]]::new($cursor.Anchor.Length)
            $read = Read-Bytes $stream $anchor
            $reset = $read -ne $anchor.Length -or [Convert]::ToBase64String($anchor) -cne [Convert]::ToBase64String($cursor.Anchor)
        }
        if ($reset) {
            $cursor.Offset = 0L  # Recover earlier matches even when the recorder starts late.
            $cursor.SkipFirst = $cursor.Offset -gt 0
            $cursor.Anchor = $null
        }
        $cursor.Stamp = $stamp
        $cursor.Modified = $modified
        $cursor.Length = $length
        $cursor.More = $false
        $count = [int][Math]::Min($length - $cursor.Offset, $limit)
        if (!$count) { return }
        $stream.Position = $cursor.Offset
        $buffer = [byte[]]::new($count)
        $read = Read-Bytes $stream $buffer
        if (!$read) { return }
        $last = [Array]::LastIndexOf($buffer, [byte]10, $read - 1)
        if ($last -lt 0) {
            if ($read -eq $limit) {
                # Oversized unrelated lines cannot block later telemetry.
                $cursor.Offset += $read
                $cursor.SkipFirst = $true
                $cursor.Anchor = $null
                $cursor.More = $cursor.Offset -lt $length
            }
            return
        }
        $first = if ($cursor.SkipFirst) { 1 + [Array]::IndexOf($buffer, [byte]10, 0, $read) } else { 0 }
        $cursor.Offset += $last + 1
        $cursor.SkipFirst = $false
        $cursor.More = $read -eq $limit -and $cursor.Offset -lt $length
        $anchorSize = [Math]::Min(64, $last + 1)
        $cursor.Anchor = [byte[]]::new($anchorSize)
        [Array]::Copy($buffer, $last + 1 - $anchorSize, $cursor.Anchor, 0, $anchorSize)
        if ($first -le $last) { return $encoding.GetString($buffer, $first, $last + 1 - $first) }
    } finally {
        $stream.Dispose()
    }
}

function Read-Record([string]$json) {
    try { $row = ConvertFrom-Json -InputObject $json } catch { return }
    if (($row.schema -isnot [int] -and $row.schema -isnot [long]) -or $row.schema -ne 1 -or
        $row.session -isnot [string] -or $row.session -cnotmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$' -or
        ($row.match -isnot [int] -and $row.match -isnot [long]) -or $row.match -lt 0 -or
        ($row.seq -isnot [int] -and $row.seq -isnot [long]) -or $row.seq -lt 0 -or
        $row.event -isnot [string] -or $row.event -cnotmatch '^[A-Za-z][A-Za-z0-9_-]{0,63}$') { return }
    return $row
}

function Get-RecordedSequence([string]$path) {
    if (![IO.File]::Exists($path)) { return -1L }
    $stream = [IO.FileStream]::new($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
    try {
        $count = [int][Math]::Min($stream.Length, $limit)
        $stream.Position = $stream.Length - $count
        $buffer = [byte[]]::new($count)
        $text = $encoding.GetString($buffer, 0, (Read-Bytes $stream $buffer))
        $lines = $text -split "\n"
        for ($i = $lines.Length - 1; $i -ge 0; $i--) {
            if (!$lines[$i].Trim()) { continue }
            $row = Read-Record $lines[$i]
            if ($row) { return [long]$row.seq }
        }
        return -1L
    } finally {
        $stream.Dispose()
    }
}

function Save-Batch([string]$text, $recorded) {
    $batches = @{}
    foreach ($line in $text.Split([char]10)) {
        $at = $line.IndexOf($marker, [StringComparison]::Ordinal)
        if ($at -lt 0 -or ($at -gt 0 -and $line.Substring(0, $at) -notmatch $prefix)) { continue }
        $json = $line.Substring($at + $marker.Length).Trim()
        if (!$json.StartsWith('{') -or !$json.EndsWith('}')) { continue }
        $row = Read-Record $json
        if (!$row) { continue }
        # Route each record independently, including late starts after log rotation.
        $folder = $outputPath
        if ($null -ne $row.variant) {
            if ($row.variant -isnot [string] -or $row.variant -cnotin @('Full','Lite')) { continue }
            $folder = Join-Path $outputPath $row.variant
            if (![IO.Directory]::Exists($folder)) { $null = [IO.Directory]::CreateDirectory($folder) }
        }
        $path = Join-Path $folder ('match-{0}-{1}.jsonl' -f $row.session, $row.match)
        if (!$recorded.ContainsKey($path)) { $recorded[$path] = Get-RecordedSequence $path }
        if (!$batches.ContainsKey($path)) {
            $batches[$path] = @{Highest = $recorded[$path]; Lines = [Collections.Generic.List[string]]::new()}
        }
        $batch = $batches[$path]
        if ($row.seq -le $batch.Highest) { continue }
        $batch.Lines.Add($json)
        $batch.Highest = [long]$row.seq
    }
    foreach ($path in $batches.Keys) {
        $batch = $batches[$path]
        if (!$batch.Lines.Count) { continue }
        [IO.File]::AppendAllText($path, (($batch.Lines -join "`n") + "`n"), $encoding)
        $recorded[$path] = $batch.Highest
    }
}

$mutex = [Threading.Mutex]::new($false, $lockName)
$locked = $false
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { return }
    $signal = [Threading.EventWaitHandle]::new($false, [Threading.EventResetMode]::ManualReset, $stopName)
    try {
        $cursor = @{Stamp=$null; Modified=$null; Length=0L; Offset=0L; SkipFirst=$false; Anchor=$null; More=$false}
        $recorded = @{}
        do {
            $prior = $cursor.Clone()
            try {
                $text = Read-NewConsole $cursor
                if ($text) { Save-Batch $text $recorded }
            } catch [IO.IOException] {
                if ($Once) { throw }
                # A match can rotate the console log while it is being opened.
                $cursor = $prior
                $cursor.More = $false
            }
        } while ($cursor.More -or (!$Once -and !$signal.WaitOne($PollSeconds * 1000)))
        if (!$Once) {
            $text = Read-NewConsole $cursor
            if ($text) { Save-Batch $text $recorded }
        }
    } finally {
        $signal.Dispose()
    }
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
