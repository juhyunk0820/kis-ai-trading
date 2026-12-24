$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Release.ps1')
foreach ($phase in @('open','pre','unknown','','bad')) {
    if ((Test-PaperReleaseWindow $phase 'post') -or (Test-PaperReleaseWindow 'closed' $phase)) {
        throw 'Unsafe paper replacement window.'
    }
}
if (!(Test-PaperReleaseWindow 'closed' 'post') -or !(Test-PaperReleaseWindow 'post' 'closed')) {
    throw 'Off-hours replacement unavailable.'
}
$repo = 'example/kis-ai-trading'
$sha = 'a' * 40
$manifest = @{
    schemaVersion = 1; repository = $repo; branch = 'develop'; commit = $sha
    image = "ghcr.io/$repo"; digest = 'sha256:' + ('b' * 64); linuxImageId = 'sha256:' + ('d' * 64); archiveSha256 = 'e' * 64
}
if ((Get-VerifiedImage $manifest $repo 'develop' $sha) -cne ($manifest.image + '@' + $manifest.digest)) { throw 'Unexpected verified image.' }
foreach ($change in @(
    @{field='branch';value='main'}, @{field='commit';value=('c' * 40)},
    @{field='image';value='ghcr.io/example/other'}, @{field='digest';value='latest'},
    @{field='repository';value='other/kis-ai-trading'}, @{field='schemaVersion';value=2},
    @{field='linuxImageId';value='invalid'}, @{field='archiveSha256';value='arbitrary'}
)) {
    $bad = $manifest.Clone()
    $bad[$change.field] = $change.value
    $rejected = $false
    try { $null = Get-VerifiedImage $bad $repo 'develop' $sha } catch { $rejected = $true }
    if (-not $rejected) { throw ('Modified ' + $change.field + ' was accepted.') }
}
Write-Host 'Immutable deployment manifest and target mismatch checks passed.'
