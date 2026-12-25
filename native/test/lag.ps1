# How far the glass is behind the page: the white bar of motion.html, inside and outside.
param([string]$Files, [int]$Inside = 86, [int]$Outside = 300)
Add-Type -AssemblyName System.Drawing
foreach ($f in $Files.Split(',')) {
  $b = [Drawing.Bitmap]::FromFile($f)
  $at = foreach ($y in $Inside, $Outside) {
    $sum = 0.0; $n = 0.0
    for ($x = 380; $x -lt 980; $x++) { if ($y -eq $Inside -and $x -gt 640 -and $x -lt 720) { continue }; $v = [Math]::Max(0, $b.GetPixel($x, $y).R - 70); $sum += $x * $v; $n += $v }
    if ($n) { $sum / $n } else { -1 }
  }
  "{0:N0} {1:N0}" -f $at[0], $at[1]
  $b.Dispose()
}
