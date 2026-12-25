# Brings the engine's own bar out and looks, every few milliseconds, at whether it and the
# glass are ever out at the same time. Prints: samples, with the engine's bar, with both.
param([int]$ProcessId, [int]$Glass)
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Threading; using System.Runtime.InteropServices;
public static class Both {
  delegate bool P(IntPtr h, IntPtr l);
  struct R { public int L, T, Rt, B; }
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr w, P p, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static string Run(IntPtr w, uint pid) {
    SetProcessDPIAware();
    IntPtr glass = IntPtr.Zero; uint p = 0;
    while ((glass = FindWindowEx(IntPtr.Zero, glass, "NovaGlass", null)) != IntPtr.Zero) { GetWindowThreadProcessId(glass, out p); if (p == pid) break; }
    int n = 0, bar = 0, both = 0, last = 0; R o; GetWindowRect(w, out o);
    PostMessage(w, 0x200, IntPtr.Zero, (IntPtr)((1 << 16) | 500));
    var t = System.Diagnostics.Stopwatch.StartNew();
    while (t.ElapsedMilliseconds < 9000) {
      if (t.ElapsedMilliseconds < 2000) PostMessage(w, 0x200, IntPtr.Zero, (IntPtr)((2 << 16) | 500 + n % 9)); // as a mouse that stays there
      int top = 9999;
      EnumChildWindows(w, (h, l) => { var c = new StringBuilder(64); GetClassName(h, c, 64); R r; if (c.ToString() == "Chrome_RenderWidgetHostHWND" && IsWindowVisible(h) && GetWindowRect(h, out r)) top = Math.Min(top, r.T - o.T); return true; }, IntPtr.Zero);
      n++; bool outside = top != 9999 && top > 20, shown = IsWindowVisible(glass);
      if (outside) bar++; if (outside && shown) { both++; last = (int)t.ElapsedMilliseconds; }
      Thread.Sleep(5);
    }
    return n + " " + bar + " " + both + " " + IsWindowVisible(glass);
  }
}
'@
[Both]::Run((Get-Process -Id $ProcessId).MainWindowHandle, $Glass)
