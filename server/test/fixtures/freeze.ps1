# Suspends a process, so it looks exactly like a program that hangs.
param([Parameter(Mandatory)][int]$TargetId)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Win -Name Process -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr handle);'
exit [Win.Process]::NtSuspendProcess((Get-Process -Id $TargetId).Handle)
