param(
    [string]$Game = 'E:/Steam/steamapps/common/Deadlock',
    [ValidateRange(1, 200)]
    [int]$Last = 40
)

$log = Join-Path $Game 'game/citadel/console.log'
if (!(Test-Path -LiteralPath $log -PathType Leaf)) {
    throw 'Deadlock console.log is missing. Launch the test client with -condebug.'
}

$pattern = '\[CounterItems 0\.[234]\] (?:startup|roster|item|engine|model|death|cards|restore|sample) \{.*\}$'
$lines = Select-String -LiteralPath $log -Pattern $pattern | Select-Object -Last $Last
if (!$lines) {
    Write-Output 'No Counter Items diagnostic entries yet. Open the Counter Items tab in Deadlock with -condebug enabled.'
    return
}

foreach ($line in $lines) {
    $line.Matches[0].Value
}
