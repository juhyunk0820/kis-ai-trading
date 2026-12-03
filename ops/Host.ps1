#requires -Version 5.1
# Shared Windows host operations. No broker or OpenAI credentials are read on stack startup.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-TradingPaths([string]$Deployment, [string]$Mode) {
    $root = Join-Path $env:LOCALAPPDATA 'KisAiTrading'
    $instance = Join-Path (Join-Path $root $Deployment) $Mode
    [pscustomobject]@{
        Root = $root
        Instance = $instance
        Data = Join-Path $instance 'data'
        Secrets = Join-Path $instance 'secrets'
    }
}

function Initialize-PrivateDirectory([string]$Path) {
    $dir = [IO.Directory]::CreateDirectory($Path)
    if (($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw 'State directories must be ordinary local directories.'
    }
    $ownerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $allowedSids = @($ownerSid.Value, 'S-1-5-18', 'S-1-5-32-544')
    $current = Get-Acl -LiteralPath $dir.FullName
    $currentRules = @($current.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    $expectedGrants = @($currentRules | Where-Object {
        $_.IdentityReference.Value -in $allowedSids -and $_.AccessControlType -eq 'Allow' -and
        $_.FileSystemRights -eq 'FullControl' -and $_.InheritanceFlags -eq 'ContainerInherit, ObjectInherit'
    })
    $distinctSids = @($expectedGrants | ForEach-Object { $_.IdentityReference.Value } | Sort-Object -Unique)
    if ($current.AreAccessRulesProtected -and $currentRules.Count -eq 3 -and $distinctSids.Count -eq 3) { return }
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $acl.SetOwner($ownerSid)
    foreach ($sidValue in $allowedSids) {
        $sid = [Security.Principal.SecurityIdentifier]::new($sidValue)
        $rule = [Security.AccessControl.FileSystemAccessRule]::new(
            $sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $dir.FullName -AclObject $acl
    $installed = Get-Acl -LiteralPath $dir.FullName
    $rules = @($installed.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    $unknown = @($rules | Where-Object { $_.IdentityReference.Value -notin $allowedSids })
    if (-not $installed.AreAccessRulesProtected -or $unknown.Count -gt 0) {
        throw 'Private state directory permissions could not be verified.'
    }
}

function Write-PrivateText([string]$Path, [string]$Text, [switch]$CreateOnly) {
    $directory = [IO.Path]::GetDirectoryName($Path)
    $tmp = Join-Path $directory ([Guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($tmp, $Text, [Text.UTF8Encoding]::new($false))
        if ($CreateOnly -or -not [IO.File]::Exists($Path)) {
            [IO.File]::Move($tmp, $Path)
        } elseif ($PSVersionTable.PSVersion.Major -eq 5) {
            # .NET Framework has no overwrite overload for Move. Replace atomically without a backup.
            [IO.File]::Replace($tmp, $Path, [System.Management.Automation.Language.NullString]::Value)
        } else {
            [IO.File]::Move($tmp, $Path, $true)
        }
    } finally {
        if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
    }
}

function New-RandomLocalPassword {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes); [Convert]::ToBase64String($bytes) } finally { $rng.Dispose() }
}

function Initialize-TradingState([string]$Deployment, [string]$Mode) {
    $paths = Get-TradingPaths $Deployment $Mode
    foreach ($path in @($paths.Root, (Join-Path $paths.Root $Deployment), $paths.Instance, $paths.Secrets, $paths.Data)) {
        Initialize-PrivateDirectory $path
    }
    # Both containers get database authentication without any user-supplied API key.
    foreach ($name in @('db-password','owner-password')) {
        $secret = Join-Path $paths.Secrets $name
        if (-not [IO.File]::Exists($secret)) {
            try { Write-PrivateText $secret (New-RandomLocalPassword) -CreateOnly }
            catch [IO.IOException] { if (-not [IO.File]::Exists($secret)) { throw } }
        }
    }
    $paths
}

function Set-TradingEnvironment([string]$Deployment, [string]$Mode, [int]$Port, [string]$Image) {
    $paths = Initialize-TradingState $Deployment $Mode
    $env:APP_MODE = $Mode
    $env:DEPLOY_ENV = $Deployment
    $env:TRADING_STATE = $paths.Instance.Replace('\','/')
    $env:TRADING_INTERNAL = if ($Mode -eq 'fixture') { 'true' } else { 'false' }
    $defaultPort = if ($Deployment -eq 'development') {18765} else {18775}
    $offset = @{fixture=0; paper=1; live=2}[$Mode]
    $env:TRADING_PORT = if ($Port) { "$Port" } else { [string]($defaultPort + $offset) }
    $env:TRADING_IMAGE = if ($Image) { $Image } else { "kis-ai-trading:local-$Deployment-$Mode" }
    $paths
}

function Invoke-TradingCompose([string[]]$Arguments) {
    $repoRoot = Split-Path $PSScriptRoot -Parent
    $composeFile = Join-Path $repoRoot 'compose.yaml'
    & docker compose --project-name "kis-ai-$env:DEPLOY_ENV-$env:APP_MODE" --project-directory $repoRoot --file $composeFile @Arguments
    if ($LASTEXITCODE -ne 0) { throw "docker compose failed (exit $LASTEXITCODE)." }
}

function Read-LocalSecret([string]$Prompt) {
    $secureValue = Read-Host $Prompt -AsSecureString
    try {
        $value = [Net.NetworkCredential]::new('', $secureValue).Password
        if ([string]::IsNullOrWhiteSpace($value)) { throw 'An empty value cannot be registered.' }
        $value
    } finally { $secureValue.Dispose() }
}
