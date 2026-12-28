#requires -Version 5.1
[CmdletBinding()]
param([Parameter(Mandatory)][string]$OutputPath, [switch]$Fixture)
$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source = Join-Path $PSScriptRoot 'DeskUpdater.cs'
$output = [IO.Path]::GetFullPath($OutputPath)
if ([IO.Path]::GetFileName($output) -cne 'TradingDesk.Update.exe') { throw 'Unexpected updater path' }
$null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($output))
$options = @('/nologo','/target:winexe','/platform:x64','/optimize+','/warnaserror+','/codepage:65001',
    '/reference:System.IO.Compression.dll','/reference:System.Runtime.Serialization.dll',
    '/reference:System.Windows.Forms.dll','/reference:System.Net.Http.dll')
if ($Fixture) { $options += '/define:FIXTURE' }
& $csc @options "/out:$output" $source (Join-Path $PSScriptRoot 'DeskPackage.cs')
if ($LASTEXITCODE -ne 0) { throw 'Failed to compile the desktop updater.' }
