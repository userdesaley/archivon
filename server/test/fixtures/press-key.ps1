# Joins the console of another process and presses a key there, as a service wrapper does.
param([Parameter(Mandatory)][ValidateSet('c', 'break')][string]$Key, [Parameter(Mandatory)][uint32]$TargetId)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Win -Name Console -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool FreeConsole();
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool AttachConsole(uint id);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool GenerateConsoleCtrlEvent(uint ctrlEvent, uint group);
'@
[void][Win.Console]::FreeConsole()
if (-not [Win.Console]::AttachConsole($TargetId)) { exit 10 }
[void][Win.Console]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
if (-not [Win.Console]::GenerateConsoleCtrlEvent($(if ($Key -eq 'c') { 0 } else { 1 }), 0)) { exit 11 }
exit 0
