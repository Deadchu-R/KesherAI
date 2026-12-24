[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$j = Get-Content tools/design/scenarios/models.json -Encoding UTF8 -Raw | ConvertFrom-Json
Write-Output "GROUP: $($j.group)"
Write-Output "NOW: $($j.now)"
Write-Output "TOP MOCKS: $($j.mocks.Count)"
foreach ($m in $j.mocks) {
  Write-Output "MOCK: $($m.name) -> $($m.url)"
  Write-Output "  keys: $($m.PSObject.Properties.Name -join ', ')"
}
Write-Output "--- BOARD 2 ---"
$j.boards[1] | ConvertTo-Json -Depth 6
Write-Output "--- BOARD 3 ---"
$j.boards[2] | ConvertTo-Json -Depth 6
