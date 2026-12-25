param(
    [Parameter(Mandatory = $true)]
    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$robot = [char]::ConvertFromUtf32(0x1F916)
$icons = @(
    @{ Name = 'plugin'; Size = 256; Transparent = $false },
    @{ Name = 'plugin@2x'; Size = 512; Transparent = $false },
    @{ Name = 'category'; Size = 28; Transparent = $true },
    @{ Name = 'category@2x'; Size = 56; Transparent = $true },
    @{ Name = 'action'; Size = 20; Transparent = $true },
    @{ Name = 'action@2x'; Size = 40; Transparent = $true },
    @{ Name = 'key'; Size = 72; Transparent = $false },
    @{ Name = 'key@2x'; Size = 144; Transparent = $false }
)

foreach ($icon in $icons) {
    $size = $icon.Size
    $bitmap = [System.Drawing.Bitmap]::new($size, $size)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $font = [System.Drawing.Font]::new('Segoe UI Emoji', $size * 0.72, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
    $format = [System.Drawing.StringFormat]::new()
    try {
        if ($font.Name -ne 'Segoe UI Emoji') {
            throw 'Segoe UI Emoji is required to render the robot icon.'
        }
        $background = if ($icon.Transparent) { [System.Drawing.Color]::Transparent } else { [System.Drawing.Color]::FromArgb(15, 45, 70) }
        $graphics.Clear($background)
        $graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
        $format.Alignment = [System.Drawing.StringAlignment]::Center
        $format.LineAlignment = [System.Drawing.StringAlignment]::Center
        $graphics.DrawString($robot, $font, [System.Drawing.Brushes]::White, [System.Drawing.RectangleF]::new(0, 0, $size, $size), $format)
        $bitmap.Save((Join-Path $OutputDirectory ($icon.Name + '.png')), [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $format.Dispose()
        $font.Dispose()
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}
