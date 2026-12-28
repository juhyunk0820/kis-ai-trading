#requires -Version 5.1
# No external account, GitHub or live trading app. Only compile the offline fixture helper.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName System.IO.Compression.FileSystem
$temp = [IO.DirectoryInfo]::new([IO.Path]::GetTempPath())
$tag = 'KisNative-' + [guid]::NewGuid().ToString('N')
$root = Join-Path $temp.FullName $tag
# Use a non-ASCII path with spaces and brackets, just like an extracted download.
$install = Join-Path $root ("TradingDesk " + [char]0xC571 + " [1] (6)")
$payload = Join-Path $root 'next'
$archive = Join-Path $root 'update.zip'
$asset = 'Bundle\Updater\TradingDesk.Update.exe'
$version = '1.0.6'
$commit = 'b' * 40
$exe = Join-Path $install 'TradingDesk.exe'
$marker = Join-Path $root 'fixture-only'
$appPidFile = Join-Path $root 'fixture-pid'
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$fixtureApp = Join-Path $PSScriptRoot 'Fixture-Desk.cs'
$compiler = Join-Path $PSScriptRoot '..\scripts\Build-DeskUpdater.ps1'
$testTool = Join-Path $root 'TradingDesk.Update.exe'

function Assert-NativeDesk($Condition, [string] $Message) {
    if (!$Condition) { throw $Message }
}

function New-DeskFixturePackage([string]$Path, [string]$Number, [string]$Sha) {
    $null = [IO.Directory]::CreateDirectory((Join-Path $Path 'Bundle\Updater'))
    $binary = Join-Path $Path 'TradingDesk.exe'
    $mode = if ($Number -eq $version) { '/define:NEXT' } else { '/define:PREVIOUS' }
    & $csc /nologo /target:winexe /platform:x64 /reference:System.Windows.Forms.dll /reference:System.Drawing.dll $mode "/out:$binary" $fixtureApp
    if ($LASTEXITCODE -ne 0) { throw 'Cannot compile fixture app' }
    [IO.File]::Copy($testTool, (Join-Path $Path $asset))
    foreach ($name in @('TradingDesk.pri', 'Microsoft.ReactNative.dll', 'Bundle\index.windows.bundle')) {
        [IO.File]::WriteAllText((Join-Path $Path $name), 'fixture-' + $Number)
    }
    [IO.File]::WriteAllText((Join-Path $Path 'Update-TradingDesk.ps1'), "throw 'Legacy PowerShell helper cannot be used'")
    [IO.File]::WriteAllText((Join-Path $Path 'build-commit.txt'), $Sha)
    [IO.File]::WriteAllText((Join-Path $Path 'releases.json'), (@{version=$Number;notices=@()} | ConvertTo-Json))
}

function Get-DeskFixtureProcess {
    if (![IO.File]::Exists($appPidFile)) { return }
    $appId = [IO.File]::ReadAllText($appPidFile)
    if ($appId -notmatch '^[1-9][0-9]*$') { return }
    $p = Get-Process -Id ([int]$appId) -ErrorAction SilentlyContinue
    if ($p -and $p.Path -ieq $exe) { return $p }
}

function Wait-DeskFixtureWindow([string] $Number, [int] $Previous = 0) {
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        $p = Get-DeskFixtureProcess
        if ($p -and $p.Id -ne $Previous -and $p.MainWindowHandle -ne 0) {
            Assert-NativeDesk ($p.MainModule.FileVersionInfo.ProductVersion -ceq $Number) "Wrong running release, expected $Number"
            return $p
        }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Fixture $Number did not create a closable window"
}

function Invoke-DeskFixtureUpdate([string]$Label, [int]$Code, [string]$ArchiveFile = $archive, [switch]$BadHash, [string]$RequestedCommit = $commit) {
    $resultFile = Join-Path $root ($Label + '.result')
    $sha = if ($BadHash) { '0' * 64 } else { (Get-FileHash -Algorithm SHA256 -LiteralPath $ArchiveFile).Hash.ToLowerInvariant() }
    $hostApp = Get-DeskFixtureProcess
    Assert-NativeDesk ($hostApp -and $hostApp.MainWindowHandle -ne 0) 'Missing fixture window'
    $start = [Diagnostics.ProcessStartInfo]::new((Join-Path $install $asset), "$($hostApp.Id) $version $RequestedCommit")
    $start.UseShellExecute = $false
    $start.WorkingDirectory = [Environment]::SystemDirectory
    $start.CreateNoWindow = $true
    $start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $start.EnvironmentVariables['DESK_TEST_ZIP'] = $ArchiveFile
    $start.EnvironmentVariables['DESK_TEST_SHA256'] = $sha
    $start.EnvironmentVariables['DESK_TEST_RESULT'] = $resultFile
    $start.EnvironmentVariables['DESK_TEST_GATE'] = "Local\$tag"
    $launcher = [Diagnostics.Process]::Start($start)
    try {
        # The launcher must release the install tree before its worker swaps it.
        if (!$launcher.WaitForExit(45000)) { throw "$Label launcher timed out" }
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        while (![IO.File]::Exists($resultFile) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
        Assert-NativeDesk ([IO.File]::Exists($resultFile)) "$Label did not report a result (launcher exit $($launcher.ExitCode))"
        $actual = [IO.File]::ReadAllText($resultFile).Trim()
        Assert-NativeDesk ($actual -ceq [string]$Code) "$Label expected $Code, received $actual"
        if ($Code -notin @(0,16)) {
            Assert-NativeDesk (!$hostApp.HasExited) "$Label closed the app before completing validation"
            Assert-NativeDesk ($launcher.ExitCode -eq $Code) "$Label launcher lost error code $Code"
        } else {
            Assert-NativeDesk ($hostApp.WaitForExit(3000)) "$Label left old process running"
        }
        Write-Host "Native updater fixture $Label passed (result $Code)"
    } finally { $launcher.Dispose() }
}

if (Test-Path -LiteralPath $root) { throw 'Fixture collision' }
$null = [IO.Directory]::CreateDirectory($root)
[IO.File]::WriteAllText($marker, $tag)
try {
    & $compiler -OutputPath $testTool -Fixture
    New-DeskFixturePackage $install '1.0.5' ('a' * 40)
    New-DeskFixturePackage $payload $version $commit
    [IO.Compression.ZipFile]::CreateFromDirectory($payload, $archive)
    # Simulate the original download marker and the profile created on first chart display.
    Set-Content -LiteralPath (Join-Path $install 'Update-TradingDesk.ps1') -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3" -Encoding ascii
    $web = 'TradingDesk.exe.WebView2\EBWebView\Default'
    $null = [IO.Directory]::CreateDirectory((Join-Path $install $web))
    $cache = Join-Path $web 'fixture.txt'
    [IO.File]::WriteAllText((Join-Path $install $cache), 'preserve')
    $first = Start-Process -FilePath $exe -WorkingDirectory $root -WindowStyle Hidden -PassThru
    $old = Wait-DeskFixtureWindow '1.0.5'
    Assert-NativeDesk ($old.Id -eq $first.Id) 'Unexpected parent process'

    $gate = [Threading.Mutex]::new($true, "Local\$tag")
    try { Invoke-DeskFixtureUpdate concurrent 21 }
    finally { $gate.ReleaseMutex(); $gate.Dispose() }

    $extra = Join-Path $install 'notes.txt'
    [IO.File]::WriteAllText($extra,'do not touch')
    Invoke-DeskFixtureUpdate extra 13
    Assert-NativeDesk ([IO.File]::ReadAllText($extra) -ceq 'do not touch') 'Unrelated file changed'
    Remove-Item -LiteralPath $extra
    Invoke-DeskFixtureUpdate digest 12 -BadHash
    Invoke-DeskFixtureUpdate commit 12 -RequestedCommit ('c' * 40)

    $invalidZip = Join-Path $root 'invalid.zip'
    [IO.File]::Copy($archive, $invalidZip)
    $malformed = [IO.Compression.ZipFile]::Open($invalidZip, [IO.Compression.ZipArchiveMode]::Update)
    try { $null = $malformed.CreateEntry('../outside') } finally { $malformed.Dispose() }
    Invoke-DeskFixtureUpdate zipPath 12 $invalidZip
    Assert-NativeDesk (![IO.File]::Exists((Join-Path $root 'outside'))) 'ZIP entry escaped staging'

    $missingZip = Join-Path $root 'without-updater.zip'
    Remove-Item -LiteralPath (Join-Path $payload $asset)
    [IO.Compression.ZipFile]::CreateFromDirectory($payload, $missingZip)
    Invoke-DeskFixtureUpdate missingUpdater 12 $missingZip
    [IO.File]::Copy($testTool, (Join-Path $payload $asset))

    # Profile data is allowed only in the current installation, never in a release.
    $profileZip = Join-Path $root 'with-profile.zip'
    $null = [IO.Directory]::CreateDirectory((Join-Path $payload $web))
    [IO.File]::WriteAllText((Join-Path $payload $cache), 'unexpected')
    [IO.Compression.ZipFile]::CreateFromDirectory($payload, $profileZip)
    Invoke-DeskFixtureUpdate zipProfile 13 $profileZip

    $fail = Join-Path $root 'fail-restart'
    [IO.File]::WriteAllText($fail, 'once')
    Invoke-DeskFixtureUpdate rollback 16
    $restored = Wait-DeskFixtureWindow '1.0.5' $old.Id
    Assert-NativeDesk ([IO.File]::ReadAllText((Join-Path $root 'restart-attempt')) -ceq $version) 'New app was not launched'
    Assert-NativeDesk ([IO.File]::ReadAllText((Join-Path $install $cache)) -ceq 'preserve') 'Profile missing after rollback'
    Remove-Item -LiteralPath $fail

    Invoke-DeskFixtureUpdate install 0
    $null = Wait-DeskFixtureWindow $version $restored.Id
    Assert-NativeDesk ([IO.File]::ReadAllText((Join-Path $install 'build-commit.txt')) -ceq $commit) 'Wrong installed commit'
    $backups = @(Get-ChildItem -LiteralPath $root -Directory -Filter 'TradingDesk-backup-*')
    Assert-NativeDesk ($backups.Count -eq 1) 'Expected one backup'
    Assert-NativeDesk (![IO.File]::Exists((Join-Path $install $cache))) 'Old runtime profile was copied into the new installation'
    Assert-NativeDesk ([IO.File]::ReadAllText((Join-Path $backups[0].FullName $cache)) -ceq 'preserve') 'Profile missing from backup'
    Assert-NativeDesk ([IO.File]::ReadAllText((Join-Path $backups[0].FullName 'build-commit.txt')) -ceq ('a' * 40)) 'Wrong backup commit'
    Invoke-DeskFixtureUpdate repeated 20
} finally {
    $running = Get-DeskFixtureProcess
    if ($running -and !$running.HasExited) {
        if (!$running.CloseMainWindow() -or !$running.WaitForExit(10000)) { throw 'Fixture did not exit normally' }
    }
    $owned = Get-Item -LiteralPath $root
    if ($owned.FullName -eq $root -and $owned.Name -ceq $tag -and
        $owned.Parent.FullName -eq $temp.FullName.TrimEnd('\') -and
        !($owned.Attributes -band [IO.FileAttributes]::ReparsePoint) -and [IO.File]::ReadAllText($marker) -ceq $tag) {
        Remove-Item -LiteralPath $owned.FullName -Recurse -Force
    }
}
