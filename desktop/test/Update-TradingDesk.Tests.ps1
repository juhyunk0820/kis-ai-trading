#requires -Version 5.1
# Synthetic packages only. All network requests, process discovery, closing and startup are replaced.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName System.IO.Compression.FileSystem
$initial = (Get-Location).Path
$initialCwd = [Environment]::CurrentDirectory
$caseName = 'TradingDesk 검증 ' + [guid]::NewGuid().ToString('N')
$fixture = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) $caseName))
$install = Join-Path $fixture '앱 [0.9.9]'
$payload = Join-Path $fixture 'payload'
$archivePath = Join-Path $fixture 'package.zip'
$source = Join-Path $PSScriptRoot '..\scripts\Update-TradingDesk.ps1'
$old = '0.9.9'
$targetVersion = '0.10.0'
$targetCommit = 'b' * 40
$script:launches = @()
$script:failRestart = $false
$script:downloaded = 0
$script:secondInstance = $false
$script:profileLock = $null
$script:retries = 0
$desk = [pscustomobject]@{Path=(Join-Path $install 'TradingDesk.exe'); HasExited=$false; Closes=0}
$desk | Add-Member -MemberType ScriptMethod -Name CloseMainWindow -Value { $this.Closes++; return $true }
$desk | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value { return $true }

function Assert-Condition($Pass,[string]$Message) { if (!$Pass) { throw $Message } }
function Assert-Rejected([scriptblock]$Operation,[string]$Reason) {
    try { $null = & $Operation } catch {
        if ($_.Exception.Message -ne $Reason) { throw }
        return
    }
    throw "Expected rejection for $Reason"
}
function New-MockDesk([string]$Folder, [string]$Number, [string]$Sha) {
    $null = [IO.Directory]::CreateDirectory((Join-Path $Folder 'Bundle'))
    foreach ($name in @('TradingDesk.exe','TradingDesk.pri','Bundle\index.windows.bundle','Microsoft.ReactNative.dll')) {
        [IO.File]::WriteAllText((Join-Path $Folder $name), 'fixture-' + $Number)
    }
    [IO.File]::Copy($source, (Join-Path $Folder 'Update-TradingDesk.ps1'))
    [IO.File]::WriteAllText((Join-Path $Folder 'releases.json'), (@{version=$Number;notices=@()} | ConvertTo-Json))
    [IO.File]::WriteAllText((Join-Path $Folder 'build-commit.txt'), $Sha)
}
function Get-MockAsset {
    return @{
        name='TradingDesk-Windows-x64.zip'; state='uploaded'
        size=([IO.FileInfo]::new($archivePath)).Length
        digest='sha256:' + (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
        browser_download_url='https://github.com/juhyunk0820/kis-ai-trading/releases/download/desktop-latest/TradingDesk-Windows-x64.zip'
    }
}
function Invoke-RestMethod {
    param($Uri,[switch]$UseBasicParsing,$TimeoutSec,$MaximumRedirection)
    Assert-Condition ($Uri -ceq 'https://api.github.com/repos/juhyunk0820/kis-ai-trading/releases/tags/desktop-latest') 'Wrong release API'
    return $script:releaseData
}
function Invoke-WebRequest {
    param($Uri,$OutFile,[switch]$UseBasicParsing,$TimeoutSec)
    $script:downloaded++
    Assert-Condition ($Uri -ceq 'https://github.com/juhyunk0820/kis-ai-trading/releases/download/desktop-latest/TradingDesk-Windows-x64.zip') 'Wrong download URL'
    [IO.File]::Copy($archivePath, $OutFile)
}
function Get-Process {
    param($Id,$Name,$ErrorAction)
    if ($Name -eq 'TradingDesk' -and $script:secondInstance) { return @($script:desk,$script:desk) }
    return $script:desk
}
function Start-Sleep {
    param($Milliseconds)
    Assert-Condition ($Milliseconds -eq 200 -and $null -ne $script:profileLock) 'Unexpected retry'
    $script:retries++
    $script:profileLock.Dispose()
    $script:profileLock = $null
}
function Start-Process {
    param($FilePath,$WorkingDirectory,$WindowStyle,[switch]$PassThru)
    Assert-Condition ($FilePath -ceq $script:desk.Path -and $WorkingDirectory -ceq $script:install) 'Wrong executable path'
    $script:launches += [IO.File]::ReadAllText($FilePath)
    $process = [pscustomobject]@{Exited=$script:failRestart}
    $script:failRestart = $false
    $process | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value { return $this.Exited }
    return $process
}
try {
    New-MockDesk $install $old ('a' * 40)
    New-MockDesk $payload $targetVersion $targetCommit
    # Match desktop.yml. Archive contents, not the enclosing release folder.
    Compress-Archive -Path (Join-Path $payload '*') -DestinationPath $archivePath
    $releaseData = @{ tag_name='desktop-latest'; draft=$false; prerelease=$false
        body="v$targetVersion main $targetCommit 빌드"; assets=@(Get-MockAsset) }
    . (Join-Path $install 'Update-TradingDesk.ps1') -ParentId 123 -Version $targetVersion -Commit $targetCommit
    Assert-Rejected { ConvertTo-DeskVersion '0.01.0' } 'version'
    Assert-Rejected { ConvertTo-DeskVersion '1.0.0-preview' } 'version'
    Assert-Rejected { Assert-DeskInstallRoot ([IO.DirectoryInfo]::new((Join-Path $fixture 'Downloads'))) } 'extra'
    Assert-Rejected { Assert-DeskInstallRoot ([IO.DirectoryInfo]::new([Environment]::GetFolderPath('UserProfile'))) } 'extra'
    Assert-Rejected { Get-DeskAsset $targetVersion ('a' * 40) } 'release'
    $releaseData.assets[0].browser_download_url='https://wrong.invalid/build.zip'
    Assert-Rejected { Invoke-DeskUpdate } 'asset'
    $extra = Join-Path $install '개인 문서.txt'
    [IO.File]::WriteAllText($extra,'preserve')
    Assert-Rejected { Invoke-DeskUpdate } 'extra'
    Assert-Condition ([IO.File]::ReadAllText($extra) -ceq 'preserve') 'Unrelated file changed'
    Remove-Item -LiteralPath $extra
    $browserDir = Join-Path $install 'TradingDesk.exe.WebView2'
    [IO.File]::WriteAllText($browserDir, 'not a directory')
    Assert-Rejected { Invoke-DeskUpdate } 'extra'
    Remove-Item -LiteralPath $browserDir
    $unrelated = Join-Path $install 'TradingDesk.exe.WebView2.old'
    $null = [IO.Directory]::CreateDirectory($unrelated)
    Assert-Rejected { Invoke-DeskUpdate } 'extra'
    [IO.Directory]::Delete($unrelated, $false)
    $linkTarget = Join-Path $fixture 'link-target'
    $null = [IO.Directory]::CreateDirectory($linkTarget)
    $null = New-Item -ItemType Junction -Path $browserDir -Target $linkTarget
    try { Assert-Rejected { Invoke-DeskUpdate } 'link' }
    finally { [IO.Directory]::Delete($browserDir, $false) }
    $null = [IO.Directory]::CreateDirectory((Join-Path $browserDir 'EBWebView\Default'))
    $profileFile = Join-Path $browserDir 'EBWebView\Default\synthetic.txt'
    [IO.File]::WriteAllText($profileFile, 'synthetic profile')
    Assert-Rejected { Read-DeskPackage $install } 'extra'
    Assert-Condition ((Read-DeskPackage $install -Installed).Version -eq [version]$old) 'Legacy WebView2 folder rejected'
    Assert-Condition (!$downloaded) 'Invalid setup reached download'
    $releaseData.assets = @(Get-MockAsset)
    $releaseData.assets[0].digest = 'sha256:' + ('0' * 64)
    Assert-Rejected { Invoke-DeskUpdate } 'digest'
    $releaseData.assets = @(Get-MockAsset)
    $releaseData.body = "v$targetVersion main $('c' * 40) 빌드"
    $Commit = 'c' * 40
    Assert-Rejected { Invoke-DeskUpdate } 'metadata'
    $Commit = $targetCommit
    $releaseData.body = "v$targetVersion main $targetCommit 빌드"
    $script:secondInstance = $true
    Assert-Rejected { Invoke-DeskUpdate } 'busy'
    $script:secondInstance = $false
    Assert-Condition (!$desk.Closes -and !$launches.Count) 'An invalid update closed the current app'
    $script:failRestart = $true
    $script:profileLock = [IO.File]::Open($profileFile, 'Open', 'Read', 'None')
    Assert-Rejected { Invoke-DeskUpdate } 'restored'
    Assert-Condition ($script:retries -eq 1) 'Temporary profile lock was not retried'
    Assert-Condition (($launches -join ',') -ceq "fixture-$targetVersion,fixture-$old") 'Restart rollback failed'
    Assert-Condition ((Read-DeskPackage $install -Installed).Version -eq [version]$old) 'Prior app was not restored'
    Assert-Condition ([IO.File]::ReadAllText($profileFile) -ceq 'synthetic profile') 'Original profile was not restored'
    Invoke-DeskUpdate
    Assert-Condition ((Read-DeskPackage $install).Version -eq [version]$targetVersion) 'Updated version not installed'
    Assert-Condition ($launches[-1] -ceq "fixture-$targetVersion" -and $desk.Closes -eq 2) 'Updated app did not restart'
    $preserved = @(Get-ChildItem -LiteralPath $fixture -Directory -Filter 'TradingDesk-backup-*')
    Assert-Condition ($preserved.Count -eq 1 -and (Read-DeskPackage $preserved[0].FullName -Installed).Version -eq [version]$old) 'Missing previous version'
    $savedFile = Join-Path $preserved[0].FullName 'TradingDesk.exe.WebView2\EBWebView\Default\synthetic.txt'
    Assert-Condition ([IO.File]::ReadAllText($savedFile) -ceq 'synthetic profile') 'Original profile missing from backup'
    Assert-Rejected { Invoke-DeskUpdate } 'version'
    $Version = '0.1.0'
    Assert-Rejected { Invoke-DeskUpdate } 'version'
    $bad = [IO.Compression.ZipFile]::Open($archivePath, [IO.Compression.ZipArchiveMode]::Update)
    try { $null = $bad.CreateEntry('../escaped.txt') } finally { $bad.Dispose() }
    $scratch = Join-Path $fixture 'extract'
    Assert-Rejected { Expand-DeskPackage $archivePath $scratch (Get-MockAsset) } 'entry'
    Assert-Condition (!(Test-Path -LiteralPath (Join-Path $fixture 'escaped.txt'))) 'ZIP entry escaped staging'
    Write-Host 'Updater fixtures passed: source, digest, commit, paths, legacy WebView2, lock retry, rollback and backup.'
} finally {
    if ($script:profileLock) { $script:profileLock.Dispose() }
    Set-Location -LiteralPath $initial
    [Environment]::CurrentDirectory = $initialCwd
    $actual = Get-Item -LiteralPath $fixture -ErrorAction SilentlyContinue
    if ($actual -and $actual.FullName -eq $fixture -and $actual.Name -ceq $caseName -and
        $actual.Parent.FullName -eq ([IO.DirectoryInfo]::new([IO.Path]::GetTempPath())).FullName.TrimEnd('\') -and
        !($actual.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        Remove-Item -LiteralPath $actual.FullName -Recurse -Force
    }
}
