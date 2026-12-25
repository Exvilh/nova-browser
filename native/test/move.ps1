# Moves the browser's window and looks, on the screen, at how far from its place the glass is.
param([int]$ProcessId, [int]$Shots = 60, [int]$Speed = 1200)
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Collections.Generic; using System.Diagnostics; using System.Drawing; using System.Drawing.Imaging; using System.Runtime.InteropServices; using System.Threading;
public static class NovaMove {
  delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int ht, uint f);
  [DllImport("dwmapi.dll")] static extern int DwmFlush();
  struct RECT { public int L, T, R, B; }
  static bool White(int c) { return (c & 255) > 200 && ((c >> 8) & 255) > 200 && ((c >> 16) & 255) > 200; }
  static bool Page(int c) { return Math.Abs((c & 255) - 0x7a) < 6 && Math.Abs(((c >> 8) & 255) - 0x3a) < 6 && Math.Abs(((c >> 16) & 255) - 0x12) < 6; }
  public static string Run(uint pid, int shots, int speed) {
    SetProcessDPIAware(); IntPtr w = IntPtr.Zero; long area = 0;
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); RECT r;
      if (p == pid && IsWindowVisible(h) && GetWindowRect(h, out r)) { long a = (long)(r.R - r.L) * (r.B - r.T); if (a > area) { area = a; w = h; } } return true; }, IntPtr.Zero);
    SetWindowPos(w, (IntPtr)(-1), 60, 60, 1360, 860, 0x10); Thread.Sleep(800);
    var found = new List<int>(); bool going = false, end = false;
    var t = new Thread(() => { var c = Stopwatch.StartNew(); while (!end) { DwmFlush(); if (!going) { c.Restart(); continue; } double at = c.Elapsed.TotalSeconds * speed % 1600; SetWindowPos(w, IntPtr.Zero, 60 + (int)(at < 800 ? at : 1600 - at), 60, 0, 0, 0x15 | 0x4000); } }); t.Start();
    var b = new Bitmap(2300, 400, PixelFormat.Format32bppRgb); int still = 0; var lost = 0;
    for (int i = -5; i < shots; i++) {
      if (i == 0) { going = true; Thread.Sleep(100); }
      using (var g = Graphics.FromImage(b)) g.CopyFromScreen(60, 60, 0, 0, b.Size);
      var d = b.LockBits(new Rectangle(0, 0, 2300, 400), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb); var row = new int[2300]; int bar = -1, glass = -1;
      Marshal.Copy(d.Scan0 + 380 * d.Stride, row, 0, 2300); for (int x = 2; x < 2250 && bar < 0; x++) if (White(row[x]) && Page(row[x - 2]) && White(row[x + 35]) && Page(row[x + 40])) bar = x; // desktops have white too
      Marshal.Copy(d.Scan0 + 47 * d.Stride, row, 0, 2300); b.UnlockBits(d);
      for (int x = Math.Max(0, bar - 100); bar >= 0 && x < 2290 && glass < 0; x++) if (!Page(row[x]) && !Page(row[x + 4])) glass = x;
      if (bar < 0 || glass < 0) { lost++; continue; }
      if (i < 0) still = glass - bar; else found.Add(glass - bar - still);
      if (i >= 0) Thread.Sleep(7);
    }
    end = true; t.Join(); found.Sort((a, c) => Math.Abs(a).CompareTo(Math.Abs(c)));
    int same = found.FindAll(x => Math.Abs(x) <= 1).Count;
    return "shots " + found.Count + " in place " + same + " median " + found[found.Count / 2] + " p90 " + found[found.Count * 9 / 10] + " worst " + found[found.Count - 1] + " px; per frame at 180 Hz " + (speed / 180.0).ToString("0.0") + " px; unread " + lost;
  }
}
'@
[NovaMove]::Run([uint32]$ProcessId, $Shots, $Speed)
