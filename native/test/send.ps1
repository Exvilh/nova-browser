# Sends mouse messages to the prototype's window without moving the real mouse.
#   wheel x y delta (as -A:-120) | click x y | drag x y x2 y2
param([int]$ProcessId, [string]$Do, [int]$X, [int]$Y, [int]$A = 0, [int]$B = 0)
Add-Type -Namespace N -Name W -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
[DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref System.Drawing.Point p);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
'@ -ReferencedAssemblies System.Drawing
[void][N.W]::SetProcessDPIAware()
$h = (Get-Process -Id $ProcessId).MainWindowHandle
function At($x, $y) { [IntPtr](($y -shl 16) -bor ($x -band 0xffff)) }
switch ($Do) {
  'wheel' { $p = New-Object Drawing.Point $X, $Y; [void][N.W]::ClientToScreen($h, [ref]$p); [void][N.W]::PostMessage($h, 0x20A, [IntPtr]($A -shl 16), (At $p.X $p.Y)) }
  'move' { [void][N.W]::PostMessage($h, 0x200, 0, (At $X $Y)) }
  'click' { [void][N.W]::PostMessage($h, 0x200, 0, (At $X $Y)); [void][N.W]::PostMessage($h, 0x201, 1, (At $X $Y)); [void][N.W]::PostMessage($h, 0x202, 0, (At $X $Y)) }
  'drag' {
    [void][N.W]::PostMessage($h, 0x201, 1, (At $X $Y))
    for ($i = 1; $i -le 20; $i++) { [void][N.W]::PostMessage($h, 0x200, 1, (At ($X + ($A - $X) * $i / 20) ($Y + ($B - $Y) * $i / 20))); Start-Sleep -Milliseconds 10 }
    [void][N.W]::PostMessage($h, 0x202, 0, (At $A $B))
  }
}
