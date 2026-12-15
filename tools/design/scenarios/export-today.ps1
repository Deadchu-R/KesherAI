# Renders this diagram's mxGraph rectangle and line styles on Windows, and checks its label bounds.
param([string]$ScenarioDir = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
[xml]$diagram = [IO.File]::ReadAllText((Join-Path $ScenarioDir 'today.drawio'))
$graph = $diagram.mxfile.diagram.mxGraphModel
$width, $height = [int]$graph.pageWidth, [int]$graph.pageHeight
$vertices = @{}
$styles = @{}
$cells = @($graph.root.mxCell | Where-Object { $_.vertex -eq '1' -or $_.edge -eq '1' })
foreach ($cell in $cells) {
    if ($styles.ContainsKey($cell.id)) { throw "Duplicate cell: $($cell.id)" }
    $style = ConvertFrom-StringData ($cell.style.TrimEnd(';').Replace(';', [char]10))
    $styles[$cell.id] = $style
    if ($cell.vertex -eq '1') {
        $geometry = $cell.mxGeometry
        $rect = [Drawing.RectangleF]::new($geometry.x, $geometry.y, $geometry.width, $geometry.height)
        if ($rect.X -lt 0 -or $rect.Y -lt 0 -or $rect.Right -gt $width -or $rect.Bottom -gt $height) {
            throw "Cell outside page: $($cell.id)"
        }
        $vertices[$cell.id] = $rect
    }
}

function Get-Color($hex) {
    [Drawing.ColorTranslator]::FromHtml($hex)
}

$bitmap = [Drawing.Bitmap]::new($width, $height)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
$format = [Drawing.StringFormat]::GenericTypographic
$labelIssues = @()
try {
    $graphics.Clear((Get-Color $graph.background))
    $graphics.SmoothingMode = 'AntiAlias'
    $graphics.TextRenderingHint = 'AntiAliasGridFit'
    foreach ($cell in $cells | Where-Object { $_.vertex -eq '1' }) {
        $rect, $style = $vertices[$cell.id], $styles[$cell.id]
        if ($style.fillColor -ne 'none') {
            $fill = [Drawing.SolidBrush]::new((Get-Color $style.fillColor))
            $pen = [Drawing.Pen]::new((Get-Color $style.strokeColor))
            $path = [Drawing.Drawing2D.GraphicsPath]::new()
            try {
                $arc = [Math]::Min(10, $rect.Height * 0.2)
                $path.AddArc($rect.X, $rect.Y, $arc, $arc, 180, 90)
                $path.AddArc(($rect.Right - $arc), $rect.Y, $arc, $arc, 270, 90)
                $path.AddArc(($rect.Right - $arc), ($rect.Bottom - $arc), $arc, $arc, 0, 90)
                $path.AddArc($rect.X, ($rect.Bottom - $arc), $arc, $arc, 90, 90)
                $path.CloseFigure()
                $graphics.FillPath($fill, $path)
                $graphics.DrawPath($pen, $path)
            } finally { $path.Dispose(); $pen.Dispose(); $fill.Dispose() }
        }
        if (!$cell.value) { continue }
        $fontStyle = if ($style.fontStyle -eq '1') { 'Bold' } else { 'Regular' }
        $font = [Drawing.Font]::new($style.fontFamily, [float]$style.fontSize, $fontStyle, 'Pixel')
        $ink = [Drawing.SolidBrush]::new((Get-Color $style.fontColor))
        try {
            $lines = $cell.value.Split([char]10)
            $lineHeight = [Math]::Ceiling($font.GetHeight($graphics) + 1)
            $textHeight = $lines.Count * $lineHeight
            $textWidth = $rect.Width - [float]$style.spacingLeft - [float]$style.spacingRight
            if ($textHeight + 6 -gt $rect.Height) { $labelIssues += "Label too tall: $($cell.id)" }
            $y = $rect.Y + ($rect.Height - $textHeight) / 2
            foreach ($line in $lines) {
                $measured = $graphics.MeasureString($line, $font, 4096, $format).Width
                if ($measured + 4 -gt $textWidth) { $labelIssues += "Label too wide: $($cell.id): $line" }
                $x = $rect.X + [float]$style.spacingLeft
                $graphics.DrawString($line, $font, $ink, [float]$x, [float]$y, $format)
                $y += $lineHeight
            }
        } finally { $ink.Dispose(); $font.Dispose() }
    }

    if ($labelIssues.Count) { throw ($labelIssues -join [Environment]::NewLine) }
    foreach ($cell in $cells | Where-Object { $_.edge -eq '1' }) {
        $style = $styles[$cell.id]
        if (!$vertices.ContainsKey($cell.source) -or !$vertices.ContainsKey($cell.target)) {
            throw "Missing edge endpoint: $($cell.id)"
        }
        $source, $target = $vertices[$cell.source], $vertices[$cell.target]
        $start = [Drawing.PointF]::new(($source.X + $source.Width * [float]$style.exitX), ($source.Y + $source.Height * [float]$style.exitY))
        $end = [Drawing.PointF]::new(($target.X + $target.Width * [float]$style.entryX), ($target.Y + $target.Height * [float]$style.entryY))
        $points = @($start)
        foreach ($point in $cell.mxGeometry.Array.mxPoint) {
            if ($point) { $points += [Drawing.PointF]::new($point.x, $point.y) }
        }
        $points += $end
        $pen = [Drawing.Pen]::new((Get-Color $style.strokeColor), [float]$style.strokeWidth)
        $arrow = [Drawing.Drawing2D.AdjustableArrowCap]::new(4, 5)
        try {
            $pen.CustomEndCap = $arrow
            if ($style.startArrow -eq 'block') { $pen.CustomStartCap = $arrow }
            if ($style.dashed -eq '1') { $pen.DashStyle = 'Dash' }
            $graphics.DrawLines($pen, [Drawing.PointF[]]$points)
        } finally { $pen.Dispose(); $arrow.Dispose() }
    }

    $pngPath = Join-Path $ScenarioDir 'today.png'
    $bitmap.Save($pngPath, [Drawing.Imaging.ImageFormat]::Png)
} finally { $format.Dispose(); $graphics.Dispose(); $bitmap.Dispose() }

$image = [Convert]::ToBase64String([IO.File]::ReadAllBytes($pngPath))
$html = "<!doctype html><html lang='en'><meta charset='utf-8'><title>KesherAI today</title><style>body{margin:0;background:#fff}img{display:block;max-width:100%;height:auto;margin:auto}</style><img src='data:image/png;base64,$image' width='$width' height='$height' alt='KesherAI today architecture diagram'></html>"
if ($html.Length -gt 200000) { throw 'Board image exceeds the scenario mock body limit.' }
$route = '/design/kesher-architecture-today'
$scenario = [ordered]@{
    group = 'ארכיטקטורה · Architecture'
    target = 'hub'
    boards = @([ordered]@{
        id = 'KesherArchitectureToday'
        title = 'ארכיטקטורת KesherAI היום · 0a2 / 16'
        titleEn = 'KesherAI today architecture · 0a2 / 16'
        route = $route
        height = $height
        viewports = @('desktop')
        steps = @(@{ wait = 'img' })
        mocks = @([ordered]@{ url = "**$route"; body = $html; contentType = 'text/html; charset=utf-8' })
    })
}
$json = $scenario | ConvertTo-Json -Depth 8
[IO.File]::WriteAllText((Join-Path $ScenarioDir 'architecture-today.json'), "$json`n", [Text.UTF8Encoding]::new($false))
Write-Output "Checked $($cells.Count) diagram cells and exported the PNG and design board."
