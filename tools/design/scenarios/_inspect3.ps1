[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$j = Get-Content tools/design/scenarios/models.json -Encoding UTF8 -Raw | ConvertFrom-Json
Write-Output "--- BOARD 1 ---"
$j.boards[0] | ConvertTo-Json -Depth 6
Write-Output "--- TOP MOCKS ---"
$j.mocks | ConvertTo-Json -Depth 6
