#requires -Version 7
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$')][string]$Repository,
    [ValidateSet('develop','main')][string]$Branch = 'develop',
    [ValidateSet('fixture','paper','live')][string]$Mode = 'fixture'
)
$ErrorActionPreference = 'Stop'
# The task stores an absolute pwsh path and runs it at every logon. A path inside a versioned package folder
# (another app's bundled runtime, or WindowsApps\<package>_<version>_...) disappears when that app updates,
# and the task then fails silently. Use an install that keeps its path across updates.
function Test-StablePwsh([string]$path) {
    if (-not $path -or -not (Test-Path -LiteralPath $path -PathType Leaf)) { return $false }
    if ($path -match '\\WindowsApps\\[^\\]+_\d+\.\d+[^\\]*\\') { return $false }
    if ($path -match '\\\.cache\\|\\codex-runtimes\\|\\node_modules\\') { return $false }
    return $true
}
# One statement per line (no commas), so several pwsh.exe on PATH become separate candidates instead of one nested array.
$candidates = @(
    Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe'
    Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\Microsoft.PowerShell_8wekyb3d8bbwe\pwsh.exe'
    Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\pwsh.exe'
    Get-Command pwsh.exe -All -ErrorAction SilentlyContinue | ForEach-Object Source
) | Where-Object { $_ }
$exe = $candidates | Where-Object { Test-StablePwsh $_ } | Select-Object -First 1
if (-not $exe) { throw "No PowerShell 7 with a stable path found. Install it (winget install Microsoft.PowerShell) and run this again." }
$script = Join-Path $PSScriptRoot 'Delivery.ps1'
$name = "KisAiTrading-$Branch-$Mode"
if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { throw "Scheduled task already exists: $name" }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$arguments = '-NoProfile -NoLogo -NonInteractive -WindowStyle Hidden -File "' + $script + '" -Repository ' + $Repository + ' -Branch ' + $Branch + ' -Mode ' + $Mode + ' -Watch'
$action = New-ScheduledTaskAction -Execute $exe -Argument $arguments
$principal = New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $sid
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval ([TimeSpan]::FromMinutes(1)) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
Start-ScheduledTask -TaskName $name
Write-Host "$name registered for this Windows account."
