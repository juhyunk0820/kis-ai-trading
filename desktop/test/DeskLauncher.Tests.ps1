#requires -Version 5.1
# Compile a fixture launcher and two inert TradingDesk windows under one temporary root.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$temp = [IO.DirectoryInfo]::new([IO.Path]::GetTempPath())
$tag = 'KisLauncher-' + [guid]::NewGuid().ToString('N')
$root = Join-Path $temp.FullName $tag
$marker = Join-Path $root 'fixture-only'
$pidFile = Join-Path $root 'fixture-pid'
$install = Join-Path $root ("TradingDesk " + [char]0xC571 + " [1] (6)")
$backup = Join-Path $root 'TradingDesk-backup-v1.0.5-1234abcd'
$stage = Join-Path $root ('.TradingDesk-update-' + [guid]::NewGuid().ToString('N'))
$fixtureHome = Join-Path $root 'launcher data'
$launcher = Join-Path $root 'TradingDesk.Launcher.exe'
$compiler = Join-Path $PSScriptRoot '..\scripts\Build-DeskLauncher.ps1'
$fixtureSource = Join-Path $PSScriptRoot 'Fixture-Desk.cs'
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'

function New-LauncherFixturePackage([string]$Folder, [string]$Version, [string]$Commit) {
    $null = [IO.Directory]::CreateDirectory((Join-Path $Folder 'Bundle\Updater'))
    $app = Join-Path $Folder 'TradingDesk.exe'
    $mode = if ($Version -eq '1.0.6') { '/define:NEXT' } else { '/define:PREVIOUS' }
    & $csc /nologo /target:winexe /platform:x64 /reference:System.Windows.Forms.dll /reference:System.Drawing.dll $mode "/out:$app" $fixtureSource
    if ($LASTEXITCODE -ne 0) { throw 'Failed to build the isolated app' }
    foreach ($file in @('TradingDesk.pri','Microsoft.ReactNative.dll','Bundle\index.windows.bundle',
                        'Bundle\Updater\TradingDesk.Update.exe','Update-TradingDesk.ps1')) {
        [IO.File]::WriteAllText((Join-Path $Folder $file), 'fixture-only')
    }
    [IO.File]::WriteAllText((Join-Path $Folder 'build-commit.txt'), $Commit)
    [IO.File]::WriteAllText((Join-Path $Folder 'releases.json'), (@{version=$Version;notices=@()} | ConvertTo-Json))
}

function Invoke-LauncherFixture([string]$Label, [string]$Arguments, [string]$Expected) {
    $result = Join-Path $root ($Label + '.txt')
    $start = [Diagnostics.ProcessStartInfo]::new($launcher, $Arguments)
    $start.UseShellExecute = $false
    $start.WorkingDirectory = $root
    $start.CreateNoWindow = $true
    $start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $start.EnvironmentVariables['DESK_LAUNCHER_HOME'] = $fixtureHome
    $start.EnvironmentVariables['DESK_LAUNCHER_RESULT'] = $result
    $process = [Diagnostics.Process]::Start($start)
    try {
        if (!$process.WaitForExit(20000)) { throw "$Label timed out" }
        if ($Expected) {
            if ($process.ExitCode -ne 0) { throw "$Label failed with exit $($process.ExitCode)" }
            $actual = [IO.File]::ReadAllText($result).TrimEnd()
            if ($actual -cne $Expected) { throw "$Label expected '$Expected', received '$actual'" }
        } elseif (!$process.ExitCode) { throw "$Label should have been rejected" }
        Write-Host "Launcher fixture $Label passed"
    } finally { $process.Dispose() }
}

function Get-LauncherFixtureWindows {
    $allowed = @($install, $backup, $stage) | ForEach-Object { Join-Path $_ 'TradingDesk.exe' }
    Get-Process -Name TradingDesk -ErrorAction SilentlyContinue | Where-Object { $_.Path -in $allowed }
}

if (Test-Path -LiteralPath $root) { throw 'Fixture collision' }
$null = [IO.Directory]::CreateDirectory($fixtureHome)
[IO.File]::WriteAllText($marker, $tag)
try {
    & $compiler -OutputPath $launcher -Fixture
    # .NET user strings can start at odd byte offsets in the metadata heap.
    $strings = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($launcher)).Replace([string][char]0, '')
    if (!$strings.Contains('DESK_LAUNCHER_HOME') -or !$strings.Contains('DESK_LAUNCHER_RESULT')) {
        throw 'Refusing to run a non-fixture launcher'
    }
    New-LauncherFixturePackage $install '1.0.5' ('a' * 40)
    New-LauncherFixturePackage $stage '1.0.6' ('b' * 40)
    $first = "1.0.5|$install|0"
    $next = "1.0.6|$install|1"
    Invoke-LauncherFixture register ('--register "' + $install + '"') $first
    Invoke-LauncherFixture rejectStage ('--register "' + $stage + '"') ''
    Invoke-LauncherFixture keepRegistered '--check' $first

    # The updater first moves the complete old directory to a sibling backup.
    # No valid backup or staged payload may be chosen during this gap.
    [IO.Directory]::Move($install, $backup)
    Invoke-LauncherFixture rejectBackup ('--register "' + $backup + '"') ''
    # Real v1.0.5 backups predate the native updater. They must still be listed.
    Remove-Item -LiteralPath (Join-Path $backup 'Bundle\Updater\TradingDesk.Update.exe')
    Invoke-LauncherFixture missingInstall '' ''
    [IO.Directory]::Move($stage, $install)
    $null = [IO.Directory]::CreateDirectory((Join-Path $root 'TradingDesk-backup-v9.9.9-deadbeef'))
    Invoke-LauncherFixture samePathNewVersion '--check' $next

    # Wrong executable version must fail closed even with a valid backup.
    $manifest = Join-Path $install 'releases.json'
    $original = [IO.File]::ReadAllText($manifest)
    [IO.File]::WriteAllText($manifest, $original.Replace('1.0.6','1.0.5'))
    Invoke-LauncherFixture inconsistentVersion '' ''
    [IO.File]::WriteAllText($manifest, $original)
    if ((Test-Path -LiteralPath $pidFile) -or (Get-LauncherFixtureWindows)) {
        throw 'Registration, validation or an invalid install started an app'
    }

    Invoke-LauncherFixture launch '' $next
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    while (!(Test-Path -LiteralPath $pidFile) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
    $firstPid = [IO.File]::ReadAllText($pidFile)
    Invoke-LauncherFixture repeat '' $next
    Start-Sleep -Milliseconds 500
    $running = @(Get-LauncherFixtureWindows)
    if ($running.Count -ne 1 -or $running[0].Id -ne [int]$firstPid -or
        $running[0].Path -ine (Join-Path $install 'TradingDesk.exe') -or
        $running[0].MainModule.FileVersionInfo.ProductVersion -cne '1.0.6') {
        throw 'Repeated launch should reuse the latest active app only'
    }
} finally {
    foreach ($app in Get-LauncherFixtureWindows) {
        if (!$app.HasExited -and (!$app.CloseMainWindow() -or !$app.WaitForExit(10000))) {
            throw 'Fixture window did not close normally'
        }
    }
    $owned = Get-Item -LiteralPath $root
    if ($owned.FullName -ceq $root -and $owned.Name -ceq $tag -and
        $owned.Parent.FullName -ieq $temp.FullName.TrimEnd('\') -and
        !($owned.Attributes -band [IO.FileAttributes]::ReparsePoint) -and [IO.File]::ReadAllText($marker) -ceq $tag) {
        Remove-Item -LiteralPath $owned.FullName -Recurse -Force
    }
}
