# Keeps the station laptop and its screen awake for as long as this runs. Nothing in Windows is changed: it asks, the
# way a video player does, and the ask ends when this is closed.
# Why: on battery this laptop sleeps after 4 idle minutes, and the table is unplugged when it is moved. Nobody types on
# the station during a demo either, so its screen, which is the demo, would go dark on a timer.
# Run it once and leave it: powershell -NoProfile -ExecutionPolicy Bypass -File hw\stay_awake.ps1
param(
  # For a test: ask this many times, then stop. 0 goes on for ever.
  [int]$Looks = 0
)
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'hw-stay-awake', [ref]$created)
if (-not $created) { Write-Output 'Already keeping the laptop awake. Nothing started.'; exit 0 }
Add-Type -Namespace Hw -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
# ES_CONTINUOUS, ES_SYSTEM_REQUIRED, ES_DISPLAY_REQUIRED
$awake = [uint32]'0x80000003'
$n = 0
Write-Output "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') Keeping the laptop and its screen awake."
while ($true) {
  $n += 1
  [void][Hw.Power]::SetThreadExecutionState($awake)
  if ($Looks -gt 0 -and $n -ge $Looks) { break }
  Start-Sleep -Seconds 30
}
[void][Hw.Power]::SetThreadExecutionState([uint32]'0x80000000')
