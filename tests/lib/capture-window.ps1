# Captures the largest visible top-level window of a process tree root to a PNG (PrintWindow, works in background).
param([Parameter(Mandatory)][int]$ProcessId, [Parameter(Mandatory)][string]$Out, [int]$Width = 0, [int]$Height = 0)
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Drawing; using System.Drawing.Imaging; using System.Runtime.InteropServices; using System.Text;
public static class NovaCap {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int ht, uint f);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public struct RECT { public int L, T, R, B; }
  public static string Run(uint pid, string path, int w, int ht) {
    SetProcessDPIAware(); IntPtr best = IntPtr.Zero; long area = 0;
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); RECT r;
      if (p == pid && IsWindowVisible(h) && GetWindowRect(h, out r)) { long a = (long)(r.R - r.L) * (r.B - r.T); if (a > area) { area = a; best = h; } } return true; }, IntPtr.Zero);
    if (best == IntPtr.Zero) return "no window";
    if (w > 0) { SetWindowPos(best, IntPtr.Zero, 60, 60, w, ht, 0x0014); System.Threading.Thread.Sleep(900); }
    RECT q; GetWindowRect(best, out q);
    using (var b = new Bitmap(q.R - q.L, q.B - q.T)) { using (var g = Graphics.FromImage(b)) { var dc = g.GetHdc(); PrintWindow(best, dc, 2); g.ReleaseHdc(dc); } b.Save(path, ImageFormat.Png);
      var t = new StringBuilder(256); GetWindowText(best, t, 256); return b.Width + "x" + b.Height + " title=" + t; }
  }
}
'@
[NovaCap]::Run([uint32]$ProcessId, $Out, $Width, $Height)
