# Presses a button of the browser's own interface, which pages and DevTools cannot reach.
param([int]$ProcessId, [string]$Name, [int]$Seconds = 20)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$A = [System.Windows.Automation.AutomationElement]
$byProcess = New-Object System.Windows.Automation.PropertyCondition($A::ProcessIdProperty, $ProcessId)
$byType = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
$end = (Get-Date).AddSeconds($Seconds)
$seen = @{}
while ((Get-Date) -lt $end) {
  foreach ($window in $A::RootElement.FindAll('Children', $byProcess)) {
    foreach ($button in $window.FindAll('Descendants', $byType)) {
      $label = $button.Current.Name
      if ($label) { $seen[$label] = 1 }
      if ($label -match $Name -and $button.Current.IsEnabled) {
        $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        "pressed $label"
        exit 0
      }
    }
  }
  Start-Sleep -Milliseconds 300
}
"not found. Buttons: $($seen.Keys -join ' | ')"
exit 1
