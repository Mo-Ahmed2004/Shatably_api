param(
  [Parameter(Mandatory = $true)][string]$TemplatePath,
  [Parameter(Mandatory = $true)][string]$ManifestPath
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
  Where-Object { $_.MimeType -eq 'image/jpeg' }
$encParams = New-Object System.Drawing.Imaging.EncoderParameters(1)
$encParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter(
  [System.Drawing.Imaging.Encoder]::Quality,
  86L
)

$items = Get-Content -Raw -Encoding UTF8 $ManifestPath | ConvertFrom-Json
$baseBytes = [System.IO.File]::ReadAllBytes($TemplatePath)

$textColor = [System.Drawing.Color]::FromArgb(255, 42, 46, 53)
$textBrush = New-Object System.Drawing.SolidBrush($textColor)
$sf = New-Object System.Drawing.StringFormat
$sf.Alignment = [System.Drawing.StringAlignment]::Center
$sf.LineAlignment = [System.Drawing.StringAlignment]::Center

foreach ($item in $items) {
  $ms = New-Object System.IO.MemoryStream(, $baseBytes)
  $src = [System.Drawing.Image]::FromStream($ms)
  $bmp = New-Object System.Drawing.Bitmap($src.Width, $src.Height)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $g.DrawImage($src, 0, 0, $src.Width, $src.Height)

  # Sample clean white background pixel and clear the default name band (y=332..392)
  $bgColor = $bmp.GetPixel(60, 340)
  $bgBrush = New-Object System.Drawing.SolidBrush($bgColor)
  $rect = New-Object System.Drawing.RectangleF(40, 332, ($src.Width - 80), 60)
  $g.FillRectangle($bgBrush, $rect)
  $bgBrush.Dispose()

  # Auto-fit font size so long Egyptian company names never clip
  $fontSize = 27.0
  $font = $null
  while ($fontSize -ge 16.0) {
    if ($font) { $font.Dispose() }
    $font = New-Object System.Drawing.Font('Segoe UI', [float]$fontSize, [System.Drawing.FontStyle]::Bold)
    $measured = $g.MeasureString($item.name, $font)
    if ($measured.Width -le ($src.Width - 120)) { break }
    $fontSize -= 1.5
  }

  $g.DrawString($item.name, $font, $textBrush, $rect, $sf)
  $font.Dispose()
  $g.Dispose()
  $src.Dispose()
  $ms.Dispose()

  $bmp.Save($item.outPath, $jpegCodec, $encParams)
  $bmp.Dispose()
}

$textBrush.Dispose()
$sf.Dispose()
