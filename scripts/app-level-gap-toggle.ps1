# Minimize/restore the measurement app window every -EverySec seconds while scripts/app-level-gap.mjs runs
# (the "toggle" sets in docs/overhaul/minimized-draw-2027-01-01.md). Only touches level_probe_app processes whose
# path matches -PathLike and that are older than -AfterSec seconds; never kills anything. Ends when the -Stop file exists.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/app-level-gap-toggle.ps1 -Stop C:\tmp\toggle.stop -PathLike '*\my-target\*'
#   (then run app-level-gap.mjs with an e2-vis condition in another shell, and create the stop file when done)
param([Parameter(Mandatory = $true)][string]$Stop, [string]$PathLike = '*', [int]$EverySec = 4, [int]$AfterSec = 35)
Add-Type -Namespace W -Name T -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);'
$n = 0
while (-not (Test-Path $Stop)) {
  $p = Get-Process -Name 'level_probe_app*' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like $PathLike -and ((Get-Date) - $_.StartTime).TotalSeconds -gt $AfterSec } | Select-Object -First 1
  if ($p -and $p.MainWindowHandle -ne 0) { $n++; [void][W.T]::ShowWindowAsync($p.MainWindowHandle, $(if ($n % 2) { 6 } else { 9 })) }
  Start-Sleep -Seconds $EverySec
}
