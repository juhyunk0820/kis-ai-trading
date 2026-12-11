#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('KIS','OpenAI','DART','SEC','R2','Owner')][string]$Provider,
    [ValidateSet('development','production')][string]$Deployment = 'production',
    [ValidateSet('paper','live')][string]$Mode = 'paper'
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Host.ps1')
$validationFile = Join-Path (Get-TradingPaths $Deployment $Mode).Root 'stage6-validation.json'
if ($Provider -ne 'Owner') {
    if (-not [IO.File]::Exists($validationFile)) { throw 'Complete ops/Verify-Stage6.ps1 before entering any API key.' }
    $result = [IO.File]::ReadAllText($validationFile) | ConvertFrom-Json
    if ($result.status -ne 'passed' -or $result.schemaVersion -ne 1) { throw 'A successful local stage 6 verification is required.' }
}
$paths = Initialize-TradingState $Deployment $Mode
Write-Host "Registering $Provider for $Deployment / $Mode on this Windows account."
if ($Provider -eq 'Owner') {
    $password = Read-LocalSecret 'Owner password (at least 12 characters)'
    if ($password.Length -lt 12) { throw 'Use at least 12 characters.' }
    $repeat = Read-LocalSecret 'Repeat owner password'
    if ($password -cne $repeat) { throw 'Passwords do not match.' }
    Write-PrivateText (Join-Path $paths.Secrets 'owner-password') $password
    Write-Host "Owner password saved. Run ./ops/Stack.ps1 -Action reload -Deployment $Deployment -Mode $Mode to refresh the mounted file."
    return
}
$credentialPath = Join-Path $paths.Data 'credentials.json'
$registration = if ($Provider -eq 'KIS') {
    $account = (Read-LocalSecret 'KIS account number (8 digits)').Trim()
    $product = (Read-LocalSecret 'KIS account product (2 digits)').Trim()
    if ($account -notmatch '^[0-9]{8}$' -or $product -notmatch '^[0-9]{2}$') { throw 'Invalid account format.' }
    @{
        appKey = (Read-LocalSecret "KIS $Mode App Key").Trim()
        appSecret = (Read-LocalSecret "KIS $Mode App Secret").Trim()
        account = $account
        product = $product
    }
} elseif ($Provider -eq 'DART') {
    $key = (Read-LocalSecret 'OpenDART API key (40 characters)').Trim()
    if ($key -notmatch '^[0-9A-Za-z]{40}$') { throw 'Invalid OpenDART key format.' }
    @{ apiKey = $key }
} elseif ($Provider -eq 'SEC') {
    # Not a secret: SEC asks automated clients to name the program and a contact address in the User-Agent header.
    $agent = (Read-Host 'SEC contact for the User-Agent header (program name and e-mail, e.g. KisAiTrading you@example.com)').Trim()
    if ($agent -notmatch '^[\x20-\x7E]{5,200}$' -or $agent -notmatch '@') { throw 'Enter a program name and an e-mail address in ASCII.' }
    @{ userAgent = $agent }
} elseif ($Provider -eq 'R2') {
    # Cloudflare R2 bucket for nightly DB backups and old AI call bodies. Create an R2 API token limited to this bucket
    # with Object Read & Write; the dashboard shows the Access Key ID and Secret Access Key once.
    $accountId = (Read-Host 'Cloudflare account ID (32 hex characters)').Trim().ToLowerInvariant()
    $bucket = (Read-Host 'R2 bucket name').Trim()
    if ($accountId -notmatch '^[0-9a-f]{32}$') { throw 'Invalid Cloudflare account ID.' }
    if ($bucket -cnotmatch '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$') { throw 'Invalid R2 bucket name.' }
    $accessKeyId = (Read-LocalSecret 'R2 Access Key ID').Trim()
    $secretAccessKey = (Read-LocalSecret 'R2 Secret Access Key').Trim()
    if ($accessKeyId -notmatch '^[A-Za-z0-9]{16,128}$' -or $secretAccessKey -notmatch '^[A-Za-z0-9+/=]{16,128}$') { throw 'Invalid R2 key format.' }
    @{ accountId = $accountId; bucket = $bucket; accessKeyId = $accessKeyId; secretAccessKey = $secretAccessKey }
} else {
    $model = (Read-Host 'OpenAI API model ID available to your project').Trim()
    if (-not $model -or $model -notmatch '^[A-Za-z0-9_.:/-]{1,200}$') { throw 'Invalid model identifier.' }
    @{ apiKey = (Read-LocalSecret 'OpenAI API key').Trim(); model = $model }
}
# Serialise simultaneous provider edits and replace the whole file atomically.
$lockName = Join-Path $paths.Secrets 'credentials.lock'
try {
    $lock = [IO.File]::Open($lockName, 'OpenOrCreate', 'ReadWrite', 'None')
} catch [IO.IOException] { throw 'Another credentials update is in progress. Retry after it finishes.' }
try {
    $settings = [pscustomobject]@{mode=$Mode}
    if ([IO.File]::Exists($credentialPath)) {
        if (((Get-Item -LiteralPath $credentialPath).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Invalid credentials path.' }
        try { $settings = [IO.File]::ReadAllText($credentialPath) | ConvertFrom-Json -ErrorAction Stop }
        catch { throw 'Existing settings could not be parsed; no settings were changed.' }
        if ($settings -isnot [pscustomobject] -or -not $settings.PSObject.Properties['mode'] -or $settings.mode -cne $Mode) { throw 'Existing credentials do not match the selected account environment.' }
    }
    $field = switch ($Provider) { 'KIS' { 'kis' } 'DART' { 'dart' } 'SEC' { 'sec' } 'R2' { 'r2' } default { 'openai' } }
    $settings | Add-Member -NotePropertyName $field -NotePropertyValue $registration -Force
    Write-PrivateText $credentialPath ($settings | ConvertTo-Json -Depth 5)
} finally {
    $lock.Dispose()
}
Write-Host "$Provider credentials saved to the protected $Deployment / $Mode store. Registering keys does not activate live trading."
