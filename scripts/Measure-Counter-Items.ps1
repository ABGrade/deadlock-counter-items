[CmdletBinding()]
param([string]$Path)
if (!$Path) { $Path = Join-Path $PSScriptRoot 'Counter-Items-Matches/Full' }
$ErrorActionPreference = 'Stop'
function Format-Milliseconds($Label, $Values) {
    $sorted = @($Values | Where-Object { $_ -is [ValueType] -and $_ -ge 0 } | Sort-Object)
    if (!$sorted.Count) { return "$Label   нет замеров" }
    $n = $sorted.Count
    $median = ($sorted[[Math]::Floor(($n-1)/2)] + $sorted[[Math]::Floor($n/2)]) / 2
    $p95 = $sorted[[Math]::Ceiling($n*0.95)-1]
    "$Label   n=$n   медиана $median мс   p95 $p95 мс"
}
if (Test-Path -LiteralPath $Path -PathType Leaf) {
    $files = @(Get-Item -LiteralPath $Path)
} elseif (Test-Path -LiteralPath $Path -PathType Container) {
    $files = @(Get-ChildItem -LiteralPath $Path -File -Filter 'match-*.jsonl' |
        Sort-Object LastWriteTime -Descending | Select-Object -First 10)
} else { $files = @() }
$found = 0
foreach ($file in $files) {
    $rows = @(foreach ($line in [IO.File]::ReadLines($file.FullName, [Text.Encoding]::UTF8)) {
        if ($line -notmatch '"event"\s*:\s*"(match_start|inventory|calculation|tab)"') { continue }
        try { $row = ConvertFrom-Json -InputObject $line -ErrorAction Stop } catch { continue }
        if ($row.variant -eq 'Full' -and $row.schema -eq 1) { $row }
    })
    $start = $rows | Where-Object event -eq match_start | Select-Object -First 1
    $timings = @($rows | Where-Object { $_.event -eq 'calculation' -and $_.mode -eq 'live' -and $_.timing } |
        ForEach-Object { $_.timing })
    $tabs = @($rows | Where-Object event -eq tab)
    $reads = @($rows | Where-Object { $_.event -eq 'inventory' -and $_.slot -eq 'own' -and $null -ne $_.ownershipReadMs })
    if (!$timings.Count -and !$tabs.Count -and !$reads.Count) { continue }
    $found++
    $open = @($timings | Where-Object { $_.startedOpen -and $_.endedOpen })
    $ready = @($tabs | Where-Object outcome -eq ready)
    $closed = @($tabs | Where-Object outcome -eq closed)
    $fallback = @($tabs | Where-Object outcome -eq fallback)
    $mode = if ($start.training) { 'тренировка' } elseif ($null -eq $start.training) { 'режим неизвестен' } else { 'матч' }
    ""
    "$($file.Name)   $($start.own)   $mode   $($start.build)"
    "Вкладка открывалась $($tabs.Count) раз. Закрыто до готовности $($closed.Count). Резервный режим $($fallback.Count)."
    Format-Milliseconds 'Вкладка до актуальных карточек' $ready.elapsedMs
    Format-Milliseconds 'Смена состояния карточки до чтения нового предмета' $reads.ownershipReadMs
    Format-Milliseconds 'Расчёт с открытым магазином на старте и финише' $open.elapsedMs
    Format-Milliseconds 'В том числе работа модели' $open.workMs
    Format-Milliseconds 'В том числе ожидание между шагами' $open.waitMs
    Format-Milliseconds 'Самая долгая порция каждого расчёта, включая фон' $timings.maxSliceMs
}
if (!$found) { 'В журнале нет замеров Full 0.8.2. Включите Console Debug Log и запустите сборщик перед игрой.' }
else { 'Время в интерфейсе измерено до создания карточек. FPS и задержка от физического нажатия не измеряются.' }
