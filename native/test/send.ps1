# Sends mouse messages to the prototype's window without moving the real mouse.
# With -Class, to that window of the process (or its child EDIT, for type) instead of the main one.
#   type (-Text, then Enter) | wheel x y delta (as -A:-120) | click x y | drag x y x2 y2
param([int]$ProcessId, [string]$Do, [int]$X, [int]$Y, [int]$A = 0, [int]$B = 0, [string]$Class = '', [string]$Text = '')
Add-Type -Namespace N -Name W -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
[DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref System.Drawing.Point p);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string n);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
public static IntPtr Find(string c, uint pid) { IntPtr h = IntPtr.Zero; while ((h = FindWindowEx(IntPtr.Zero, h, c, null)) != IntPtr.Zero) { uint p; GetWindowThreadProcessId(h, out p); if (p == pid) return h; } return h; }
'@ -ReferencedAssemblies System.Drawing
[void][N.W]::SetProcessDPIAware()
$h = if ($Class) { [N.W]::Find($Class, $ProcessId) } else { (Get-Process -Id $ProcessId).MainWindowHandle }
if ($h -eq 0) { throw "no window $Class" }
function At($x, $y) { [IntPtr](($y -shl 16) -bor ($x -band 0xffff)) }
switch ($Do) {
  'type' { $e = [N.W]::FindWindowEx($h, 0, 'EDIT', $null); [void][N.W]::SendMessage($e, 0xC, 0, $Text); Start-Sleep -Milliseconds 700; if ($A -eq 0) { [void][N.W]::PostMessage($e, 0x100, 13, 0) } }
  'wheel' { $p = New-Object Drawing.Point $X, $Y; [void][N.W]::ClientToScreen($h, [ref]$p); [void][N.W]::PostMessage($h, 0x20A, [IntPtr]($A -shl 16), (At $p.X $p.Y)) }
  'move' { [void][N.W]::PostMessage($h, 0x200, 0, (At $X $Y)) }
  'click' { [void][N.W]::PostMessage($h, 0x200, 0, (At $X $Y)); [void][N.W]::PostMessage($h, 0x201, 1, (At $X $Y)); [void][N.W]::PostMessage($h, 0x202, 0, (At $X $Y)) }
  'middle' { [void][N.W]::PostMessage($h, 0x208, 0, (At $X $Y)) }
  'drag' {
    [void][N.W]::PostMessage($h, 0x201, 1, (At $X $Y))
    for ($i = 1; $i -le 20; $i++) { [void][N.W]::PostMessage($h, 0x200, 1, (At ($X + ($A - $X) * $i / 20) ($Y + ($B - $Y) * $i / 20))); Start-Sleep -Milliseconds 10 }
    [void][N.W]::PostMessage($h, 0x202, 0, (At $A $B))
  }
}
