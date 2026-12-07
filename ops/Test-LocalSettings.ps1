#requires -Version 5.1
# Exercise the Windows-only credential form with generated test strings in a disposable home.
$ErrorActionPreference = 'Stop'
$oldLocalAppData = $env:LOCALAPPDATA
$tempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$testName = 'kis-settings-' + [Guid]::NewGuid().ToString('N')
$testHome = [IO.Path]::GetFullPath((Join-Path $tempBase $testName))
$register = Join-Path $PSScriptRoot 'Register-Credentials.ps1'
$values = [Collections.Generic.Queue[string]]::new()
function Read-Host {
    param([string]$Prompt, [switch]$AsSecureString)
    if ($values.Count -eq 0) { throw 'Unexpected input prompt during synthetic test.' }
    $value = $values.Dequeue()
    if ($AsSecureString) { return ConvertTo-SecureString -String $value -AsPlainText -Force }
    $value
}
function Invoke-SyntheticRegistration([string]$Provider, [string[]]$Answers) {
    foreach ($value in $Answers) { $values.Enqueue($value) }
    & $register -Provider $Provider -Mode paper -Deployment production 6>$null
    if ($values.Count -ne 0) { throw 'Unused test answers.' }
}
try {
    $env:LOCALAPPDATA = $testHome
    . (Join-Path $PSScriptRoot 'Host.ps1')
    $blocked = $false
    try { & $register -Provider KIS -Mode paper }
    catch { $blocked = $_.Exception.Message -like 'Complete ops/Verify-Stage6.ps1*' }
    if (-not $blocked) { throw 'Expected API credential gate before any prompt.' }
    $paths = Initialize-TradingState production paper
    $ownerFile = Join-Path $paths.Secrets 'owner-password'
    $before = (Get-FileHash -LiteralPath $ownerFile).Hash
    $blocked = $false
    try { Invoke-SyntheticRegistration Owner @('synthetic-owner-secret','synthetic-other-secret') }
    catch { $blocked = $_.Exception.Message -like 'Passwords do not match*' }
    if (-not $blocked -or (Get-FileHash -LiteralPath $ownerFile).Hash -cne $before) { throw 'Mismatched owner confirmation changed the password.' }
    Invoke-SyntheticRegistration Owner @('synthetic-owner-secret','synthetic-owner-secret')
    if ([IO.File]::ReadAllText($ownerFile) -cne 'synthetic-owner-secret') { throw 'Owner registration failed.' }
    Write-PrivateText (Join-Path $paths.Root 'stage6-validation.json') '{"status":"passed","schemaVersion":1}'
    Invoke-SyntheticRegistration KIS @('00000000','01','synthetic-key','synthetic-secret')
    Invoke-SyntheticRegistration OpenAI @('synthetic-model','synthetic-model-key')
    Invoke-SyntheticRegistration SEC @('SyntheticDesk synthetic@example.invalid')
    Invoke-SyntheticRegistration KIS @('00000001','01','synthetic-key-2','synthetic-secret-2')
    $file = Join-Path $paths.Data 'credentials.json'
    $data = [IO.File]::ReadAllText($file) | ConvertFrom-Json
    if ($data.mode -cne 'paper' -or $data.openai.model -cne 'synthetic-model' -or $data.kis.account -cne '00000001' -or $data.sec.userAgent -cne 'SyntheticDesk synthetic@example.invalid') { throw 'Registration or atomic rotation failed.' }
    $acl = Get-Acl -LiteralPath $file
    $allowed = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value,'S-1-5-18','S-1-5-32-544')
    if ($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | Where-Object {$_.IdentityReference.Value -notin $allowed}) { throw 'Unexpected access rule.' }
    if ([IO.File]::Exists((Join-Path (Get-TradingPaths production live).Data 'credentials.json'))) { throw 'Paper credentials leaked to the live store.' }
    $data.mode = 'live'
    Write-PrivateText $file ($data | ConvertTo-Json -Depth 6)
    $unchanged = (Get-FileHash -LiteralPath $file).Hash
    $blocked = $false
    try { Invoke-SyntheticRegistration OpenAI @('synthetic-model','synthetic-model-key') }
    catch { $blocked = $_.Exception.Message -like 'Existing credentials do not match*' }
    if (-not $blocked -or (Get-FileHash -LiteralPath $file).Hash -cne $unchanged) { throw 'Account mode mismatch was not preserved.' }
    Write-Host 'Synthetic Windows credential gate, rotation, filesystem permissions and account isolation passed.'
} finally {
    $env:LOCALAPPDATA = $oldLocalAppData
    if ([IO.Directory]::Exists($testHome)) {
        $resolved = (Resolve-Path -LiteralPath $testHome).Path
        if ([IO.Path]::GetDirectoryName($resolved).TrimEnd('\') -ine $tempBase.TrimEnd('\') -or [IO.Path]::GetFileName($resolved) -cne $testName) {
            throw 'Unexpected temporary directory.'
        }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
