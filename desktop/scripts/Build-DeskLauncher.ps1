#requires -Version 5.1
[CmdletBinding()]
param([Parameter(Mandatory)][string]$OutputPath, [switch]$Fixture)
$ErrorActionPreference='Stop'
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$output=[IO.Path]::GetFullPath($OutputPath)
if ([IO.Path]::GetFileName($output) -cne 'TradingDesk.Launcher.exe') {throw 'Unexpected launcher path'}
$null=[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($output))
$icon=Join-Path $PSScriptRoot '..\windows\TradingDesk\TradingDesk.ico'
$options=@('/nologo','/target:winexe','/platform:x64','/optimize+','/warnaserror+','/codepage:65001',
    '/reference:System.Runtime.Serialization.dll','/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll','/reference:Microsoft.CSharp.dll',"/win32icon:$icon")
$sources=@((Join-Path $PSScriptRoot 'DeskLauncher.cs'),(Join-Path $PSScriptRoot 'DeskPackage.cs'))
if ($Fixture) { $options+='/define:FIXTURE' }
else { $sources+=Join-Path $PSScriptRoot 'DeskLauncherUI.cs' }
& $csc @options "/out:$output" @sources
if ($LASTEXITCODE -ne 0) {throw 'Failed to compile the desktop launcher.'}
