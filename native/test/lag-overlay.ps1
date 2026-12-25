# How far the glass is behind the page, over the browser: motion.html's bar in one row of the
# glass, below its text, and in one of the page.
param([string]$Files, [int]$Inside = 64, [int]$Outside = 400)
Add-Type -AssemblyName System.Drawing
foreach ($f in $Files.Split(',')) {
  $b = [Drawing.Bitmap]::FromFile($f)
  $at = foreach ($y in $Inside, $Outside) {
    $sum = 0.0; $n = 0.0
    for ($x = 400; $x -lt 960; $x++) { $v = [Math]::Max(0, $b.GetPixel($x, $y).R - 90); $sum += $x * $v; $n += $v }
    if ($n -gt 500) { $sum / $n } else { -1 }
  }
  if ($at[0] -gt 430 -and $at[0] -lt 930 -and $at[1] -gt 430 -and $at[1] -lt 930) { "{0:N0} {1:N0} -> {2:N0}" -f $at[0], $at[1], ($at[1] - $at[0]) }
  $b.Dispose()
}
