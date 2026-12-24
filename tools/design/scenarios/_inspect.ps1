[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$j = Get-Content tools/design/scenarios/models.json -Encoding UTF8 -Raw | ConvertFrom-Json
Write-Output "TOP KEYS: $($j.PSObject.Properties.Name -join ', ')"
Write-Output "TITLE: $($j.title)"
Write-Output "ROUTE: $($j.route)"
Write-Output "REPLACES: $($j.replaces)"
Write-Output "--- BOARDS ---"
foreach ($b in $j.boards) {
  Write-Output "$($b.id) | $($b.title) | route=$($b.route) | replaces=$($b.replaces)"
  Write-Output "  keys: $($b.PSObject.Properties.Name -join ', ')"
}
Write-Output "--- FIRST BOARD FULL ---"
$j.boards[0] | ConvertTo-Json -Depth 6
