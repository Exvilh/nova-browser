# What the screen shows where the browser's window is: the glass is another window, and
# asking the browser for its picture would leave it out.
param([int]$ProcessId, [string]$Out, [int]$X = 60, [int]$Y = 60, [int]$W = 1360, [int]$H = 860, [int]$Shots = 1, [switch]$Keep)
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Drawing; using System.Runtime.InteropServices; using System.Text;
public static class NovaScreen {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int ht, uint f);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
  public struct RECT { public int L, T, R, B; }
  public static IntPtr Find(uint pid) { IntPtr best = IntPtr.Zero; long area = 0;
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); RECT r;
      if (p == pid && IsWindowVisible(h) && GetWindowRect(h, out r)) { long a = (long)(r.R - r.L) * (r.B - r.T); if (a > area) { area = a; best = h; } } return true; }, IntPtr.Zero); return best; }
}
'@
[void][NovaScreen]::SetProcessDPIAware()
$w0 = [NovaScreen]::Find($ProcessId)
if (!$Keep) { [void][NovaScreen]::SetWindowPos($w0, [IntPtr](-1), $X, $Y, $W, $H, 0x10); Start-Sleep -Milliseconds 700 }
$r = New-Object NovaScreen+RECT
[void][NovaScreen]::DwmGetWindowAttribute($w0, 9, [ref]$r, 16)
for ($i = 0; $i -lt $Shots; $i++) {
  $b = New-Object Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T)
  $g = [Drawing.Graphics]::FromImage($b); $g.CopyFromScreen($r.L, $r.T, 0, 0, $b.Size); $g.Dispose()
  $b.Save($(if ($Shots -gt 1) { $Out.Replace('.png', "-$i.png") } else { $Out })); $b.Dispose()
}
"$($r.R - $r.L)x$($r.B - $r.T) at $($r.L),$($r.T)"
