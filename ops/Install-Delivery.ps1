#requires -Version 7
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$')][string]$Repository,
    [ValidateSet('develop','main')][string]$Branch = 'develop',
    [ValidateSet('fixture','paper','live')][string]$Mode = 'fixture'
)
$ErrorActionPreference = 'Stop'
$exe = (Get-Command pwsh.exe -ErrorAction Stop).Source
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
