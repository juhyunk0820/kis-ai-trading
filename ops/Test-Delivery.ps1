$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Release.ps1')
# Exercise the actual replacement guard without importing the watcher or accessing a host.
$syntax = [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Delivery.ps1'),[ref]$null,[ref]$null)
$guard = $syntax.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Test-TradingReplacement'},$true).Body.GetScriptBlock()
function Invoke-TradingCompose($Parameters) {
    if ($Parameters[0] -eq 'ps') { return $active }
    if ($Parameters[0] -ne 'exec' -or $Parameters[-1] -notmatch "status='sending'" -or $Parameters[-1] -notmatch '90 seconds') {
        throw 'Missing replacement checks.'
    }
    return $observation
}
foreach ($Mode in @('paper','live')) {
    $active = 'test'
    foreach ($observation in @('open,closed','post,pre','post,unknown','unknown,unknown','bad','')) {
        if (& $guard) { throw "Unsafe replacement in $Mode" }
    }
    $observation = 'post,closed'
    if (!(& $guard)) { throw "Off-hours replacement blocked in $Mode" }
    $active = ''
    if ((& $guard) -ne ($Mode -eq 'paper')) { throw "Unexpected cold start policy in $Mode" }
}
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
