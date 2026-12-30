param([string]$Exe, [string]$Out, [int]$Seconds = 120, [int]$AtS = 48, [int]$FreezeMs = 600, [long]$Mask = 0, [string]$Extra = '')
Add-Type -Namespace Nt -Name Api -MemberDefinition @'
[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h);
[DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h);
'@
$args2 = @('--seconds', "$Seconds", '--label', 'freeze', '--out', $Out) + ($Extra -split ' ' | Where-Object { $_ })
$p = Start-Process -FilePath $Exe -ArgumentList $args2 -PassThru -WindowStyle Hidden -RedirectStandardError "$Out.err"
if ($Mask -gt 0) { $p.ProcessorAffinity = [IntPtr]$Mask }
Start-Sleep -Seconds $AtS
$h = $p.Handle
$sw = [Diagnostics.Stopwatch]::StartNew()
[void][Nt.Api]::NtSuspendProcess($h)
Start-Sleep -Milliseconds $FreezeMs
[void][Nt.Api]::NtResumeProcess($h)
"frozen for $($sw.ElapsedMilliseconds) ms at $(Get-Date -Format o)"
$p.WaitForExit()
Get-Content "$Out.err" -Encoding utf8 | Select-Object -Last 4
