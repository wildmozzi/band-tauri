# scripts/app-level-gap-toggle.ps1 with a log: minimize/restore the measurement app window every -EverySec seconds and append
# "<unix ms>,<pid>,<min|restore>" to -Log for each toggle. Never kills anything. Ends when the -Stop file exists.
param([Parameter(Mandatory = $true)][string]$Stop, [Parameter(Mandatory = $true)][string]$Log, [string]$PathLike = '*', [int]$EverySec = 4, [int]$AfterSec = 35)
Add-Type -Namespace W -Name T -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);'
$n = 0
while (-not (Test-Path $Stop)) {
  $p = Get-Process -Name 'level_probe_app*' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like $PathLike -and ((Get-Date) - $_.StartTime).TotalSeconds -gt $AfterSec } | Select-Object -First 1
  if ($p -and $p.MainWindowHandle -ne 0) {
    $n++
    $min = ($n % 2) -eq 1
    $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    [void][W.T]::ShowWindowAsync($p.MainWindowHandle, $(if ($min) { 6 } else { 9 }))
    Add-Content -Path $Log -Value "$at,$($p.Id),$(if ($min) { 'min' } else { 'restore' })"
  }
  Start-Sleep -Seconds $EverySec
}
