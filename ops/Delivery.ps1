#requires -Version 7
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$')][string]$Repository,
    [ValidateSet('develop','main')][string]$Branch = 'develop',
    [ValidateSet('fixture','paper','live')][string]$Mode = 'fixture',
    [switch]$Watch,
    [switch]$CheckAccess
)
. (Join-Path $PSScriptRoot 'Host.ps1')
. (Join-Path $PSScriptRoot 'Release.ps1')
$deployment = if ($Branch -eq 'main') { 'production' } else { 'development' }
$rootApi = 'https://api.github.com/repos/' + $Repository

function Get-GitHubToken {
    $token = $env:GH_TOKEN
    if (-not $token -and (Get-Command gh -ErrorAction SilentlyContinue)) {
        $token = & gh auth token --hostname github.com 2>$null
        if ($LASTEXITCODE -ne 0) { $token = $null }
    }
    if (-not $token -and (Get-Command git -ErrorAction SilentlyContinue)) {
        $interactive = $env:GCM_INTERACTIVE
        $prompt = $env:GIT_TERMINAL_PROMPT
        try {
            $env:GCM_INTERACTIVE = 'Never'
            $env:GIT_TERMINAL_PROMPT = '0'
            $owner = $Repository.Split('/')[0]
            $request = "protocol=https`nhost=github.com`nusername=$owner`npath=$Repository.git`n`n"
            $reply = $request | & git -c credential.useHttpPath=true -c credential.interactive=never credential fill 2>$null
            # Git for Windows commonly stores GitHub logins by account and host.
            if ($LASTEXITCODE -ne 0) {
                $reply = $request | & git -c credential.useHttpPath=false -c credential.interactive=never credential fill 2>$null
            }
            if ($LASTEXITCODE -eq 0 -and 'protocol=https' -cin $reply -and 'host=github.com' -cin $reply -and "username=$owner" -iin $reply) {
                foreach ($line in $reply) { if ($line.StartsWith('password=')) { $token = $line.Substring(9) } }
            }
        } finally {
            $env:GCM_INTERACTIVE = $interactive
            $env:GIT_TERMINAL_PROMPT = $prompt
        }
    }
    if (-not $token) { throw 'Sign into GitHub Credential Manager or GitHub CLI for this repository, or set GH_TOKEN.' }
    return $token
}

function Get-CachedImage($Manifest) {
    $imageId = $Manifest.linuxImageId
    $available = & docker image inspect --format '{{.Id}}' $imageId 2>$null
    if ($LASTEXITCODE -ne 0 -or $available -cne $imageId) { return }
    $localTag = 'kis-ai-trading-cache:sha-' + $imageId.Substring(7)
    & docker image tag $imageId $localTag
    if ($LASTEXITCODE -ne 0) { throw 'Could not tag the verified image.' }
    return $localTag
}

function Install-ReleaseImage($Manifest, [string]$DigestRef, $Artifacts, $Headers) {
    $cached = Get-CachedImage $Manifest
    if ($cached) { return $cached }
    $null = & docker pull --platform linux/amd64 $DigestRef 2>$null
    if ($LASTEXITCODE -eq 0) {
        $registeredId = & docker image inspect --format '{{.Id}}' $DigestRef
        if ($LASTEXITCODE -ne 0 -or $registeredId -cne $Manifest.linuxImageId) { throw 'GHCR returned an unexpected image configuration.' }
        return Get-CachedImage $Manifest
    }
    $files = @($Artifacts | Where-Object { $_.name -ceq "linux-image-$Branch" -and -not $_.expired })
    if ($files.Count -ne 1 -or $files[0].size_in_bytes -gt 1GB) { throw 'Verified private image archive unavailable.' }
    $zipPath = Join-Path $paths.Instance ([Guid]::NewGuid().ToString('N') + '.zip')
    $tarPath = Join-Path $paths.Instance ([Guid]::NewGuid().ToString('N') + '.tar.gz')
    try {
        Invoke-WebRequest -Uri "$rootApi/actions/artifacts/$($files[0].id)/zip" -Headers $Headers -OutFile $zipPath -TimeoutSec 600
        $archive = [IO.Compression.ZipFile]::OpenRead($zipPath)
        try {
            $entry = $archive.GetEntry('image.tar.gz')
            if ($archive.Entries.Count -ne 1 -or $null -eq $entry -or $entry.Length -gt 1GB) { throw 'Invalid private image artifact.' }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $tarPath)
        } finally { $archive.Dispose() }
        Import-VerifiedArchive $tarPath $Manifest.archiveSha256 $Manifest.linuxImageId
        $cached = Get-CachedImage $Manifest
        if (-not $cached) { throw 'Loaded image configuration did not match the published release.' }
        return $cached
    } finally {
        [IO.File]::Delete($tarPath)
        [IO.File]::Delete($zipPath)
    }
}

function Test-TradingReplacement {
    if ($Mode -eq 'fixture') { return $true }
    # A paper cold start may recover a stopped service. Never assume a missing live worker is idle.
    if (!(Invoke-TradingCompose @('ps','--quiet','--status','running','app'))) { return ($Mode -eq 'paper') }
    $sql = @'
SELECT coalesce(max(value->>'phase') FILTER (WHERE key='session-KR'),'unknown') || ',' ||
       coalesce(max(value->>'phase') FILTER (WHERE key='session-US'),'unknown')
FROM worker_state WHERE key IN ('session-KR','session-US') AND updated_at > now() - interval '90 seconds'
 AND updated_at <= now() AND NOT EXISTS (SELECT 1 FROM orders WHERE status='sending')
'@
    $state = Invoke-TradingCompose @('exec','-T','db','psql','-XAt','-v','ON_ERROR_STOP=1','-U','trading','-d','trading','-c',$sql)
    $phases = "$state".Split(',')
    if ($phases.Count -ne 2) { return $false }
    return Test-PaperReleaseWindow $phases[0] $phases[1]
}

function Update-TradingRelease {
    $token = Get-GitHubToken
    $headers = @{ Authorization = "Bearer $token"; Accept = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28' }
    # Only HEAD of this branch from a successful push in this exact repository is eligible.
    $head = (Invoke-RestMethod -Uri "$rootApi/branches/$Branch" -Headers $headers -TimeoutSec 30).commit.sha
    if ($head -cnotmatch '^[a-f0-9]{40}$') { throw 'Invalid branch commit.' }
    $previous = $null
    if (Test-Path -LiteralPath $stateFile) {
        $last = [IO.File]::ReadAllText($stateFile) | ConvertFrom-Json
        $null = Get-VerifiedImage $last $Repository $Branch $last.commit
        $previous = Get-CachedImage $last
        if ($last.commit -ceq $head -and $previous) {
            $null = Set-TradingEnvironment $deployment $Mode 0 $previous
            if (!(Test-TradingReplacement)) { return }
            Invoke-TradingCompose @('up','--no-build','--pull','never','--detach','--wait','--wait-timeout','150')
            return
        }
    }
    $runs = Invoke-RestMethod -Uri "$rootApi/actions/workflows/server.yml/runs?branch=$Branch&head_sha=$head&event=push&per_page=10" -Headers $headers -TimeoutSec 30
    $run = $runs.workflow_runs | Where-Object {
        $_.status -eq 'completed' -and $_.conclusion -eq 'success' -and $_.head_sha -ceq $head -and
        $_.event -eq 'push' -and $_.head_branch -ceq $Branch -and $_.head_repository.full_name -ieq $Repository
    } | Select-Object -First 1
    if (-not $run) { return }
    $artifacts = Invoke-RestMethod -Uri "$rootApi/actions/runs/$($run.id)/artifacts" -Headers $headers -TimeoutSec 30
    $art = @($artifacts.artifacts | Where-Object { $_.name -ceq "deployment-$Branch" -and -not $_.expired })
    if ($art.Count -ne 1 -or $art[0].size_in_bytes -gt 65536) { throw 'Expected one release manifest artifact.' }
    $zipName = Join-Path $paths.Instance ([Guid]::NewGuid().ToString('N') + '.zip')
    try {
        # PowerShell removes Authorization when redirecting to GitHub's artifact storage.
        Invoke-WebRequest -Uri "$rootApi/actions/artifacts/$($art[0].id)/zip" -Headers $headers -OutFile $zipName -TimeoutSec 60
        $archive = [IO.Compression.ZipFile]::OpenRead($zipName)
        try {
            $entry = $archive.GetEntry('release.json')
            if ($archive.Entries.Count -ne 1 -or $null -eq $entry -or $entry.Length -gt 8192) { throw 'Invalid manifest archive.' }
            $reader = [IO.StreamReader]::new($entry.Open())
            try { $manifest = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
        } finally { $archive.Dispose() }
    } finally { if ([IO.File]::Exists($zipName)) { [IO.File]::Delete($zipName) } }
    $image = Get-VerifiedImage $manifest $Repository $Branch $head
    $null = Set-TradingEnvironment $deployment $Mode 0 $image
    if (!(Test-TradingReplacement)) { return }
    $runtime = Install-ReleaseImage $manifest $image $artifacts.artifacts $headers
    $null = Set-TradingEnvironment $deployment $Mode 0 $runtime
    Invoke-TradingCompose @('pull','--policy','missing','db')
    if ((Invoke-RestMethod -Uri "$rootApi/branches/$Branch" -Headers $headers -TimeoutSec 30).commit.sha -cne $head) { return }
    if (-not $previous) {
        $active = Invoke-TradingCompose @('ps','--quiet','app')
        if ($active) {
            $activeId = & docker inspect --format '{{.Image}}' $active
            if ($LASTEXITCODE -ne 0 -or $activeId -cnotmatch '^sha256:[0-9a-f]{64}$') { throw 'Cannot identify prior running deployment.' }
            $previous = Get-CachedImage @{linuxImageId=$activeId}
        }
    }
    if (!(Test-TradingReplacement)) { return }
    try {
        Invoke-TradingCompose @('up','--no-build','--pull','never','--detach','--wait','--wait-timeout','150')
        Write-PrivateText $stateFile ($manifest | ConvertTo-Json)
    } catch {
        if ($previous) {
            $null = Set-TradingEnvironment $deployment $Mode 0 $previous
            Invoke-TradingCompose @('up','--no-build','--pull','never','--detach','--wait','--wait-timeout','150')
        } else {
            Invoke-TradingCompose @('stop','gateway','app')
        }
        throw 'Deployment failed health verification. The database volume was retained.'
    }
    Write-Host "$deployment / $Mode now runs $head."
}

if ($CheckAccess) {
    $headers = @{ Authorization = 'Bearer ' + (Get-GitHubToken); Accept = 'application/vnd.github+json' }
    $check = Invoke-RestMethod -Uri $rootApi -Headers $headers -TimeoutSec 30
    if ($check.full_name -ine $Repository -or $check.private -ne $true) { throw 'Expected an accessible private repository.' }
    $null = Invoke-RestMethod -Uri "$rootApi/actions/runs?per_page=1" -Headers $headers -TimeoutSec 30
    Write-Host 'Read access to the selected private repository and its Actions runs is verified.'
    return
}
$paths = Initialize-TradingState $deployment $Mode
$stateFile = Join-Path $paths.Instance 'deployed.json'
# Each host instance has a single agent. An exclusive handle is released on process exit.
$lock = [IO.File]::Open((Join-Path $paths.Instance 'delivery.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    do {
        try { Update-TradingRelease } catch {
            if (-not $Watch) { throw }
            Write-Warning ('Deployment check failed (' + $_.Exception.GetType().Name + '). Retrying in 60 seconds.')
        }
        if ($Watch) { Start-Sleep -Seconds 60 }
    } while ($Watch)
} finally { $lock.Dispose() }
