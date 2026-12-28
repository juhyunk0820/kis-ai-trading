#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$ParentId,
    [Parameter(Mandatory)][string]$Version,
    [Parameter(Mandatory)][string]$Commit
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

function ConvertTo-DeskVersion([string]$Text) {
    if ($Text -cnotmatch '\A(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z') { throw 'version' }
    return [version]$Text
}

# Do not let an account server choose a download host, path or executable.
function Get-DeskAsset([string]$Target, [string]$Sha) {
    $null = ConvertTo-DeskVersion $Target
    if ($Sha -cnotmatch '\A[a-f0-9]{40}\z') { throw 'commit' }
    $uri = 'https://api.github.com/repos/juhyunk0820/kis-ai-trading/releases/tags/desktop-latest'
    $release = Invoke-RestMethod -Uri $uri -UseBasicParsing -TimeoutSec 30 -MaximumRedirection 0
    if ($release.draft -or $release.prerelease -or $release.tag_name -cne 'desktop-latest' -or
        !$release.body.StartsWith("v$Target main $Sha ", [StringComparison]::Ordinal)) { throw 'release' }
    $url = 'https://github.com/juhyunk0820/kis-ai-trading/releases/download/desktop-latest/TradingDesk-Windows-x64.zip'
    $assets = @($release.assets | Where-Object { $_.name -ceq 'TradingDesk-Windows-x64.zip' })
    if ($assets.Count -ne 1 -or $assets[0].state -cne 'uploaded' -or $assets[0].browser_download_url -cne $url -or
        $assets[0].digest -cnotmatch '\Asha256:[0-9a-f]{64}\z' -or $assets[0].size -le 0 -or $assets[0].size -gt 256MB) {
        throw 'asset'
    }
    return @{ Url=$url; digest=$assets[0].digest; size=[long]$assets[0].size }
}

function Assert-DeskDirectory([IO.DirectoryInfo]$Dir) {
    if (!$Dir.Parent -or $Dir.FullName -notmatch '\A[A-Za-z]:\\') { throw 'directory' }
    for ($p = $Dir; $p; $p = $p.Parent) {
        if (!$p.Exists -or ($p.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'link' }
    }
}

function Assert-DeskInstallRoot([IO.DirectoryInfo]$Dir) {
    # A browser ZIP may have been extracted straight into an otherwise empty user folder.
    if ($Dir.Name -ieq 'Downloads') { throw 'extra' }
    foreach ($folder in @('DesktopDirectory','UserProfile','MyDocuments','MyPictures','MyMusic','MyVideos',
                          'LocalApplicationData','ApplicationData','ProgramFiles','Windows')) {
        if ($Dir.FullName -ieq [Environment]::GetFolderPath($folder)) { throw 'extra' }
    }
}

function Assert-DeskFiles([IO.DirectoryInfo]$Dir, [bool]$Bundle, [switch]$Installed) {
    foreach ($file in $Dir.EnumerateFileSystemInfos()) {
        if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'link' }
        if ($file -is [IO.DirectoryInfo]) {
            # Only old installations have this browser profile. Move it intact with the backup,
            # without inspecting, copying or deleting its contents.
            if ($Installed -and !$Bundle -and $file.Name -ceq 'TradingDesk.exe.WebView2') { continue }
            if (!$Bundle -and $file.Name -cne 'Bundle') { throw 'extra' }
            Assert-DeskFiles $file $true
        } elseif (!$Bundle -and $file.Name -notmatch '\A(TradingDesk\.exe|Update-TradingDesk\.ps1|releases\.json|build-commit\.txt|[\w.-]+\.(dll|pri|winmd))\z') {
            throw 'extra'
        }
    }
}

function Read-DeskPackage([string]$Folder, [switch]$Installed) {
    $dir = [IO.DirectoryInfo]::new($Folder)
    Assert-DeskDirectory $dir
    Assert-DeskFiles $dir $false -Installed:$Installed
    foreach ($file in @('TradingDesk.exe','TradingDesk.pri','Microsoft.ReactNative.dll','Bundle\index.windows.bundle',
                         'Update-TradingDesk.ps1','build-commit.txt','releases.json')) {
        $item = [IO.FileInfo]::new((Join-Path $Folder $file))
        if (!$item.Exists -or !$item.Length) { throw 'incomplete' }
    }
    $info = [IO.File]::ReadAllText((Join-Path $Folder 'releases.json')) | ConvertFrom-Json
    $sha = [IO.File]::ReadAllText((Join-Path $Folder 'build-commit.txt')).Trim()
    if ($sha -cnotmatch '\A[a-f0-9]{40}\z') { throw 'commit' }
    return @{ Version = ConvertTo-DeskVersion $info.version; Commit = $sha }
}

function Expand-DeskPackage([string]$Zip, [string]$Stage, $Asset) {
    # Hash and extract through one read-only handle. Never overwrite an existing entry.
    $stream = [IO.File]::OpenRead($Zip)
    try {
        if ($stream.Length -ne $Asset.size -or ('sha256:' + (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash.ToLowerInvariant()) -cne $Asset.digest) {
            throw 'digest'
        }
        $stream.Position = 0
        $archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Read)
        try {
            $total = 0L
            foreach ($entry in $archive.Entries) {
                $name = $entry.FullName.Replace('/','\')
                $total += $entry.Length
                if ($total -gt 512MB -or $name -match '(^\\|[<>:"|?*\x00-\x1f]|\\\\|(^|\\)[^\\]*[. ](\\|$)|(^|\\)(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|\\|$))') { throw 'entry' }
                $path = [IO.Path]::GetFullPath([IO.Path]::Combine($Stage,$name))
                if (!$path.StartsWith($Stage + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'entry' }
                if ($name.EndsWith('\')) { continue }
                $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $path, $false)
            }
        } finally { $archive.Dispose() }
    } finally { $stream.Dispose() }
}

function Start-DeskApp([string]$Folder) {
    # This is the interactive app the user asked to restart, not a background helper.
    $app = Start-Process -FilePath (Join-Path $Folder 'TradingDesk.exe') -WorkingDirectory $Folder -WindowStyle Normal -PassThru
    if ($app.WaitForExit(5000)) { throw 'startup' }
}

function Move-DeskFolder([string]$From, [string]$To) {
    # WebView2 can briefly hold a file open after the parent app exits.
    for ($attempt = 0; ; $attempt++) {
        try {
            [IO.Directory]::Move($From, $To)
            return
        } catch {
            $errorCode = $_.Exception.GetBaseException().HResult -band 0xffff
            if ($attempt -ge 25 -or $errorCode -notin 5,32,33 -or (Test-Path -LiteralPath $To)) { throw }
            Start-Sleep -Milliseconds 200
        }
    }
}

function Install-DeskPackage([string]$Root, [string]$Stage, [string]$Backup) {
    $dir = [IO.DirectoryInfo]::new($Root)
    Assert-DeskDirectory $dir
    Assert-DeskDirectory ([IO.DirectoryInfo]::new($Stage))
    if ([IO.Path]::GetDirectoryName($Stage) -ne $dir.Parent.FullName -or
        [IO.Path]::GetDirectoryName($Backup) -ne $dir.Parent.FullName -or (Test-Path -LiteralPath $Backup)) { throw 'sibling' }
    $saved = $false
    $swapped = $false
    try {
        Move-DeskFolder $Root $Backup
        $saved = $true
        Move-DeskFolder $Stage $Root
        $swapped = $true
        Start-DeskApp $Root
    } catch {
        if ($swapped) { Move-DeskFolder $Root $Stage }
        if ($saved) { Move-DeskFolder $Backup $Root }
        Start-DeskApp $Root
        throw 'restored'
    }
}

function Invoke-DeskUpdate {
    $root = [IO.DirectoryInfo]::new($PSScriptRoot)
    Assert-DeskInstallRoot $root
    $installed = Read-DeskPackage $root.FullName -Installed
    $wanted = ConvertTo-DeskVersion $Version
    if ($wanted -le $installed.Version) { throw 'version' }
    $app = Get-Process -Id $ParentId
    $exe = Join-Path $root.FullName 'TradingDesk.exe'
    if ($app.Path -ine $exe -or $app.HasExited) { throw 'process' }
    $parent = $root.Parent.FullName
    Set-Location -LiteralPath $parent
    [Environment]::CurrentDirectory = $parent
    $tag = [guid]::NewGuid().ToString('N')
    $stage = Join-Path $parent ('.TradingDesk-update-' + $tag)
    $zip = $stage + '.zip'
    $backup = Join-Path $parent ('TradingDesk-backup-v' + $installed.Version + '-' + $tag.Substring(0,8))
    $asset = Get-DeskAsset $Version $Commit
    $null = New-Item -ItemType Directory -Path $stage
    try {
        Invoke-WebRequest -Uri $asset.Url -OutFile $zip -UseBasicParsing -TimeoutSec 240
        Expand-DeskPackage $zip $stage $asset
        $next = Read-DeskPackage $stage
        if ($next.Version -ne $wanted -or $next.Commit -cne $Commit) { throw 'metadata' }
        $current = Read-DeskPackage $root.FullName -Installed
        if ($current.Version -ne $installed.Version -or $current.Commit -cne $installed.Commit) { throw 'changed' }
        $instances = @(Get-Process -Name TradingDesk -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq $exe })
        if ($instances.Count -ne 1 -or $app.HasExited -or !$app.CloseMainWindow() -or !$app.WaitForExit(30000)) { throw 'busy' }
        Install-DeskPackage $root.FullName $stage $backup
    } finally {
        if (Test-Path -LiteralPath $zip -PathType Leaf) { Remove-Item -LiteralPath $zip -ErrorAction SilentlyContinue }
        # Only this invocation's temporary folder. The intact prior installation is kept separately.
        if (Test-Path -LiteralPath $stage -PathType Container) {
            $left = Get-Item -LiteralPath $stage -Force
            if ($left.FullName -eq $stage -and $left.Parent.FullName -eq $parent -and $left.Name -ceq ('.TradingDesk-update-' + $tag)) {
                Assert-DeskDirectory $left
                Assert-DeskFiles $left $true
                Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    $mutex = [Threading.Mutex]::new($false, 'Local\KisAiTrading.DesktopUpdate')
    try {
        if (!$mutex.WaitOne(0)) { throw 'busy' }
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            Invoke-DeskUpdate
        } finally { $mutex.ReleaseMutex() }
    } catch {
        $reason = switch ($_.Exception.Message) {
            'extra' { '설치 폴더에 다른 파일이 있습니다. 전용 폴더에 최신 ZIP을 풀어 주세요.' }
            'busy' { '거래 앱 창을 하나만 남기고 대화상자를 닫은 후 다시 시도해 주세요.' }
            'restored' { '새 버전이 시작되지 않아 기존 버전으로 다시 실행했습니다.' }
            default { '업데이트를 완료하지 못했습니다. 공지사항에서 다시 확인하거나 최신 ZIP을 설치해 주세요.' }
        }
        Add-Type -AssemblyName System.Windows.Forms
        $null = [Windows.Forms.MessageBox]::Show($reason, 'Trading Desk 업데이트')
        exit 1
    } finally { $mutex.Dispose() }
}
