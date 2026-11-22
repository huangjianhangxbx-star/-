$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$exampleDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'examples'
$materialDir = Join-Path $exampleDir '素材'
New-Item -ItemType Directory -Force -Path $materialDir | Out-Null

function Paint-Polygon($graphics, [string]$color, [float[]]$coordinates) {
    [System.Drawing.PointF[]]$points = @(
        for ($i = 0; $i -lt $coordinates.Count; $i += 2) {
            [System.Drawing.PointF]::new($coordinates[$i], $coordinates[$i + 1])
        }
    )
    $brush = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml($color))
    try { $graphics.FillPolygon($brush, $points) } finally { $brush.Dispose() }
}

function Paint-Line($graphics, [string]$color, [float]$width, [float[]]$coordinates) {
    [System.Drawing.PointF[]]$points = @(
        for ($i = 0; $i -lt $coordinates.Count; $i += 2) {
            [System.Drawing.PointF]::new($coordinates[$i], $coordinates[$i + 1])
        }
    )
    $pen = [System.Drawing.Pen]::new([System.Drawing.ColorTranslator]::FromHtml($color), $width)
    try { $graphics.DrawLines($pen, $points) } finally { $pen.Dispose() }
}

function Export-Mother([string]$name, [int]$width, [int]$height, [scriptblock]$paint) {
    $bitmap = [System.Drawing.Bitmap]::new($width, $height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $graphics.Clear([System.Drawing.Color]::Transparent)
        & $paint $graphics
        $bitmap.Save((Join-Path $materialDir $name), [System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $graphics.Dispose(); $bitmap.Dispose() }
}

Export-Mother '冷灰石沿.png' 160 68 {
    param($g)
    Paint-Polygon $g '#101725' @(1,16, 10,9, 36,7, 66,9, 78,5, 109,7, 125,6, 150,8, 158,16, 155,38, 143,42, 134,54, 114,57, 93,54, 83,63, 64,66, 54,50, 40,47, 33,37, 8,35, 2,26)
    Paint-Polygon $g '#364b61' @(4,16, 12,11, 33,10, 58,12, 74,9, 79,14, 68,26, 43,26, 34,32, 18,32, 6,26)
    Paint-Polygon $g '#4c6274' @(50,18, 58,13, 76,12, 83,8, 109,10, 118,15, 111,23, 95,27, 66,25, 60,28)
    Paint-Polygon $g '#334b61' @(106,21, 118,15, 123,10, 148,11, 154,17, 150,31, 137,35, 119,30, 111,34)
    Paint-Polygon $g '#26384f' @(36,34, 45,28, 59,28, 69,32, 84,30, 93,35, 92,48, 79,59, 66,62, 56,47, 44,43)
    Paint-Polygon $g '#304557' @(88,31, 103,28, 116,34, 138,37, 150,33, 151,38, 140,43, 130,51, 115,54, 96,49, 98,40)
    Paint-Polygon $g '#536779' @(45,33, 59,30, 69,34, 78,32, 87,36, 67,37, 63,44, 55,41, 48,39)
    Paint-Line $g '#7b95a6' 1.5 @(11,14, 28,12, 43,13)
    Paint-Line $g '#7992a2' 1.3 @(68,15, 82,11, 106,13, 114,16)
    Paint-Line $g '#647c90' 1.4 @(130,13, 143,14, 150,17)
    Paint-Line $g '#18283c' 1.1 @(89,18, 86,23, 90,29, 86,34, 87,41, 82,49)
    Paint-Line $g '#202d40' 1.0 @(133,19, 128,22, 129,29, 122,35)
    Paint-Line $g '#435b71' 1.1 @(99,40, 109,43, 119,43)
}

Export-Mother '台沿苔丛.png' 94 70 {
    param($g)
    Paint-Polygon $g '#12292f' @(3,46, 4,38, 13,29, 17,23, 26,25, 34,18, 38,14, 43,17, 47,6, 52,3, 58,8, 59,14, 65,13, 73,20, 80,23, 83,32, 90,37, 92,47, 87,53, 72,54, 68,61, 56,63, 46,57, 36,65, 34,68, 26,65, 22,55, 12,54)
    Paint-Polygon $g '#294e50' @(8,40, 16,31, 20,26, 32,27, 35,22, 43,20, 50,23, 59,19, 66,21, 74,24, 83,34, 85,40, 74,41, 66,47, 58,46, 52,52, 43,45, 30,46, 24,42)
    Paint-Polygon $g '#6e9994' @(30,32, 35,25, 39,21, 46,24, 45,29, 40,30, 38,34)
    Paint-Polygon $g '#689189' @(47,22, 46,13, 51,7, 55,9, 58,17, 54,22)
    Paint-Polygon $g '#4f756d' @(51,31, 60,22, 66,24, 71,29, 66,32, 59,37, 56,35)
    Paint-Polygon $g '#507972' @(17,37, 21,28, 30,28, 31,32, 26,35, 21,40)
    Paint-Polygon $g '#456d68' @(66,43, 69,36, 73,34, 82,36, 82,41, 75,42, 72,46)
    Paint-Polygon $g '#3d645c' @(24,49, 33,44, 41,48, 36,51, 31,55, 26,55)
    Paint-Polygon $g '#325951' @(31,59, 35,56, 41,57, 36,64, 32,65)
    Paint-Line $g '#759891' 1.0 @(49,15, 51,17, 51,23, 50,29)
    Paint-Line $g '#14373a' 1.2 @(34,39, 44,35, 51,36, 55,41, 61,42)
}
