function Test-PaperReleaseWindow([string]$Korea, [string]$UnitedStates) {
    # Unknown, stale and pre-open sessions are not safe replacement windows.
    ($Korea -cin @('post','closed')) -and ($UnitedStates -cin @('post','closed'))
}

function Get-VerifiedImage($Manifest, [string]$Repository, [string]$Branch, [string]$Commit) {
    if ($Repository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' -or $Branch -cnotin @('develop','main') -or $Commit -cnotmatch '^[0-9a-f]{40}$') {
        throw 'Invalid release target.'
    }
    $image = 'ghcr.io/' + $Repository.ToLowerInvariant()
    if ($Manifest.schemaVersion -ne 1 -or $Manifest.repository -ine $Repository -or $Manifest.branch -cne $Branch -or
        $Manifest.commit -cne $Commit -or $Manifest.image -cne $image -or $Manifest.digest -cnotmatch '^sha256:[0-9a-f]{64}$' -or
        $Manifest.linuxImageId -cnotmatch '^sha256:[0-9a-f]{64}$' -or $Manifest.archiveSha256 -cnotmatch '^[0-9a-f]{64}$') {
        throw 'Release manifest does not match the selected repository, branch, commit or image.'
    }
    $image + '@' + $Manifest.digest
}

function Import-VerifiedArchive([string]$Path, [string]$ArchiveHash, [string]$ImageId) {
    if ($ArchiveHash -cnotmatch '^[0-9a-f]{64}$' -or $ImageId -cnotmatch '^sha256:[0-9a-f]{64}$' -or
        (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ine $ArchiveHash) { throw 'Private image archive checksum mismatch.' }
    $null = & docker image load --input $Path
    if ($LASTEXITCODE -ne 0) { throw 'Could not load the verified private image.' }
    $available = & docker image inspect --format '{{.Id}}' $ImageId 2>$null
    if ($LASTEXITCODE -ne 0 -or $available -cne $ImageId) { throw 'Loaded image configuration did not match the published release.' }
}
