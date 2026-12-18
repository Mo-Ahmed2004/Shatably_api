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
  88L
)

$items = Get-Content -Raw -Encoding UTF8 $ManifestPath | ConvertFrom-Json
$baseBytes = [System.IO.File]::ReadAllBytes($TemplatePath)

$blackBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 24, 24, 28))
$orangeBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 224, 107, 46))
$grayBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 145, 145, 152))
$badgeBgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 240, 242, 246))
$badgeTextBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 130, 135, 145))

$sfRight = New-Object System.Drawing.StringFormat
$sfRight.Alignment = [System.Drawing.StringAlignment]::Far
$sfRight.LineAlignment = [System.Drawing.StringAlignment]::Center

$sfCenter = New-Object System.Drawing.StringFormat
$sfCenter.Alignment = [System.Drawing.StringAlignment]::Center
$sfCenter.LineAlignment = [System.Drawing.StringAlignment]::Center

$egpFont = New-Object System.Drawing.Font('Segoe UI', [float]22.0, [System.Drawing.FontStyle]::Regular)
$handleFont = New-Object System.Drawing.Font('Segoe UI', [float]9.5, [System.Drawing.FontStyle]::Regular)
$refFont = New-Object System.Drawing.Font('Segoe UI', [float]10.0, [System.Drawing.FontStyle]::Regular)
$badgeFont = New-Object System.Drawing.Font('Segoe UI', [float]7.5, [System.Drawing.FontStyle]::Bold)

foreach ($item in $items) {
  $ms = New-Object System.IO.MemoryStream(, $baseBytes)
  $src = [System.Drawing.Image]::FromStream($ms)
  $bmp = New-Object System.Drawing.Bitmap($src.Width, $src.Height)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $g.DrawImage($src, 0, 0, $src.Width, $src.Height)

  $topBg = $bmp.GetPixel(40, 120)
  $cardBg = $bmp.GetPixel(60, 290)
  $topBrush = New-Object System.Drawing.SolidBrush($topBg)
  $cardBrush = New-Object System.Drawing.SolidBrush($cardBg)

  # Subtle SAMPLE tag (top-left) so demo receipts are clearly distinguished
  $badgeRect = New-Object System.Drawing.RectangleF(12, 12, 58, 18)
  $g.FillRectangle($badgeBgBrush, $badgeRect)
  $g.DrawString('SAMPLE', $badgeFont, $badgeTextBrush, $badgeRect, $sfCenter)

  # 1. Amount ("38,225 EGP") centered horizontally at y=132..182
  $amtClear = New-Object System.Drawing.RectangleF(24, 132, ($src.Width - 48), 50)
  $g.FillRectangle($topBrush, $amtClear)

  $amtFontSize = 22.0
  $amtFont = $null
  $amtSize = $null
  $egpSize = $g.MeasureString('EGP', $egpFont)
  while ($amtFontSize -ge 14.0) {
    if ($amtFont) { $amtFont.Dispose() }
    $amtFont = New-Object System.Drawing.Font('Segoe UI', [float]$amtFontSize, [System.Drawing.FontStyle]::Regular)
    $amtSize = $g.MeasureString($item.amountText, $amtFont)
    if (($amtSize.Width + $egpSize.Width + 4) -le ($src.Width - 40)) { break }
    $amtFontSize -= 1.5
  }

  $totalW = $amtSize.Width + $egpSize.Width - 4
  $startX = [float](($src.Width - $totalW) / 2.0)
  $baseY = [float](157.0 - ($amtSize.Height / 2.0))
  $g.DrawString($item.amountText, $amtFont, $blackBrush, $startX, $baseY)
  $g.DrawString('EGP', $egpFont, $orangeBrush, ($startX + $amtSize.Width - 4), ($baseY + ($amtSize.Height - $egpSize.Height) / 2.0))
  $amtFont.Dispose()

  # 2. Client name (right-aligned inside sender card, y=298..324)
  $clientNameRect = New-Object System.Drawing.RectangleF(36, 298, 266, 26)
  $g.FillRectangle($cardBrush, $clientNameRect)

  $clientFontSize = 10.5
  $clientFont = $null
  while ($clientFontSize -ge 7.5) {
    if ($clientFont) { $clientFont.Dispose() }
    $clientFont = New-Object System.Drawing.Font('Segoe UI', [float]$clientFontSize, [System.Drawing.FontStyle]::Regular)
    if ($g.MeasureString($item.clientName, $clientFont).Width -le 256) { break }
    $clientFontSize -= 0.75
  }
  $g.DrawString($item.clientName, $clientFont, $blackBrush, $clientNameRect, $sfRight)
  $clientFont.Dispose()

  # 3. Client InstaPay handle (right-aligned, y=332..354)
  $handleRect = New-Object System.Drawing.RectangleF(36, 332, 266, 22)
  $g.FillRectangle($cardBrush, $handleRect)
  $g.DrawString($item.clientHandle, $handleFont, $grayBrush, $handleRect, $sfRight)

  # 4. Provider name (right-aligned inside recipient card, preserving star icon on left x<78)
  $provRect = New-Object System.Drawing.RectangleF(80, 442, 222, 28)
  $g.FillRectangle($cardBrush, $provRect)

  $provFontSize = 12.0
  $provFont = $null
  while ($provFontSize -ge 8.0) {
    if ($provFont) { $provFont.Dispose() }
    $provFont = New-Object System.Drawing.Font('Segoe UI', [float]$provFontSize, [System.Drawing.FontStyle]::Regular)
    if ($g.MeasureString($item.providerName, $provFont).Width -le 214) { break }
    $provFontSize -= 0.75
  }
  $g.DrawString($item.providerName, $provFont, $blackBrush, $provRect, $sfRight)
  $provFont.Dispose()

  # 5. Demo reference / account number (right-aligned, y=476..498)
  $refRect = New-Object System.Drawing.RectangleF(80, 476, 222, 22)
  $g.FillRectangle($cardBrush, $refRect)
  $g.DrawString($item.accountRef, $refFont, $grayBrush, $refRect, $sfRight)

  $topBrush.Dispose()
  $cardBrush.Dispose()
  $g.Dispose()
  $src.Dispose()
  $ms.Dispose()

  $bmp.Save($item.outPath, $jpegCodec, $encParams)
  $bmp.Dispose()
}

$blackBrush.Dispose()
$orangeBrush.Dispose()
$grayBrush.Dispose()
$badgeBgBrush.Dispose()
$badgeTextBrush.Dispose()
$sfRight.Dispose()
$sfCenter.Dispose()
$egpFont.Dispose()
$handleFont.Dispose()
$refFont.Dispose()
$badgeFont.Dispose()
