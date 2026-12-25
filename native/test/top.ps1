# Moves the real pointer up to the top of the window, fast and slowly, and looks at whether
# the engine's own bar comes out. Leaves the pointer where it was.
#   prints: how many times it went up, and in how many the bar came out
param([int]$ProcessId)
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Threading; using System.Runtime.InteropServices;
public static class Top {
  delegate bool P(IntPtr h, IntPtr l);
  public struct R { public int L, T, Rt, B; }
  public struct Pt { public int X, Y; }
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr w, P p, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Pt p);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out R r, int s);
  static bool Out(IntPtr w, int top) { int t = 9999;
    EnumChildWindows(w, (h, l) => { var c = new StringBuilder(64); GetClassName(h, c, 64); R r; if (c.ToString() == "Chrome_RenderWidgetHostHWND" && IsWindowVisible(h) && GetWindowRect(h, out r)) t = Math.Min(t, r.T - top); return true; }, IntPtr.Zero);
    return t != 9999 && t > 20; }
  public static string Run(IntPtr w) {
    SetProcessDPIAware(); Pt was; GetCursorPos(out was); R f; DwmGetWindowAttribute(w, 9, out f, 16);
    int n = 0, bad = 0; string where = "";
    // Over a button, in the gaps between the pieces of glass, over the tabs.
    foreach (double at in new[] { 0.06, 0.215, 0.5, 0.80, 0.96 }) foreach (int up in new[] { 0, 3, 9, 14, 30 }) foreach (int steps in new[] { 1, 12 }) {
      int x = f.L + (int)((f.Rt - f.L) * at), from = f.T + 420;
      SetCursorPos(x, from); Thread.Sleep(30); SetCursorPos(x + 1, from); Thread.Sleep(40);
      for (int i = 1; i <= steps; i++) { SetCursorPos(x, from + (f.T + up - from) * i / steps); if (steps > 1) Thread.Sleep(8); }
      n++; bool seen = false;
      for (int i = 0; i < 14 && !seen; i++) { Thread.Sleep(20); seen = Out(w, f.T); }
      if (seen) { bad++; where += " " + at + "/" + up + "/" + steps; SetCursorPos(x, from); for (int i = 0; i < 60 && Out(w, f.T); i++) { Thread.Sleep(50); SetCursorPos(x + i % 2, from); } }
    }
    SetCursorPos(was.X, was.Y);
    return n + " " + bad + where;
  }
}
'@
[Top]::Run((Get-Process -Id $ProcessId).MainWindowHandle)
