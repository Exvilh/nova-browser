# Presses a button of the browser's own interface, which pages and DevTools cannot reach.
# The engine ignores what is pressed in the first half second of a notice, so that nobody
# accepts it by accident: the button has to have been there for a while.
param([int]$ProcessId, [string]$Name, [int]$Seconds = 20)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$A = [System.Windows.Automation.AutomationElement]
$byProcess = New-Object System.Windows.Automation.PropertyCondition($A::ProcessIdProperty, $ProcessId)
$byType = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
$end = (Get-Date).AddSeconds($Seconds)
$seen = @{}
$since = $null
while ((Get-Date) -lt $end) {
  $here = $false
  foreach ($window in $A::RootElement.FindAll('Children', $byProcess)) {
    foreach ($button in $window.FindAll('Descendants', $byType)) {
      $label = $button.Current.Name
      if ($label) { $seen[$label] = 1 }
      if ($label -match $Name -and $button.Current.IsEnabled) {
        $here = $true
        if (-not $since) { $since = Get-Date }
        if (((Get-Date) - $since).TotalMilliseconds -lt 1200) { continue }
        $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        "pressed $label"
        exit 0
      }
    }
  }
  if (-not $here) { $since = $null }
  Start-Sleep -Milliseconds 300
}
"not found. Buttons: $($seen.Keys -join ' | ')"
exit 1
