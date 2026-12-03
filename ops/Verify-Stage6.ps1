#requires -Version 7
[CmdletBinding()]
param()
. (Join-Path $PSScriptRoot 'Host.ps1')
$repoRoot = Split-Path $PSScriptRoot -Parent
function Assert-Exit([string]$Check) {
    if ($LASTEXITCODE -ne 0) { throw "$Check failed (exit $LASTEXITCODE)." }
}
function Invoke-ProbeSql([string]$Query) {
    Invoke-TradingCompose @('exec','-T','db','psql','-v','ON_ERROR_STOP=1','-U','trading','-d','trading','-Aqt','-c',$Query)
}
$marker = Join-Path (Get-TradingPaths development fixture).Root 'stage6-validation.json'
$probe = 'stage6_' + [Guid]::NewGuid().ToString('N')
$written = $false
Push-Location $repoRoot
try {
    if ((& node --version) -cne 'v26.14.0') { throw 'Node.js v26.14.0 is required.' }
    & npm run typecheck
    Assert-Exit 'Server typecheck'
    & npm test
    Assert-Exit 'Server tests'
    & npm --prefix desktop run typecheck
    Assert-Exit 'Desktop typecheck'
    & npm --prefix desktop test
    Assert-Exit 'Desktop tests'
    & npm --prefix desktop run bundle
    Assert-Exit 'Desktop release bundle'
    & (Join-Path $PSScriptRoot 'Test-Delivery.ps1')
    & (Join-Path $PSScriptRoot 'Test-LocalSettings.ps1')

    $stack = Join-Path $PSScriptRoot 'Stack.ps1'
    & $stack -Action up -Deployment development -Mode fixture
    & node ops/verify-http.mjs http://127.0.0.1:18765 development
    Assert-Exit 'Development authorization'
    $dev = Set-TradingEnvironment development fixture 0 ''
    & node ops/verify-store.mjs kis-ai-development-fixture
    Assert-Exit 'PostgreSQL order projection and price migration'
    $app = Invoke-TradingCompose @('ps','--quiet','app')
    & node test/engine-integration.mjs $app
    Assert-Exit 'Fixture engine integration'
    $null = Invoke-ProbeSql "INSERT INTO worker_state(key,value) VALUES('$probe','true');"
    $written = $true
    # Recreate the server while its durable state stays in PostgreSQL.
    & $stack -Action reload -Deployment development -Mode fixture
    if ((Invoke-ProbeSql "SELECT count(*) FROM worker_state WHERE key='$probe';") -ne '1') { throw 'Restart lost the checkpoint.' }
    & node ops/verify-http.mjs http://127.0.0.1:18765 development
    Assert-Exit 'Restart authorization'
    & $stack -Action up -Deployment production -Mode fixture
    $prod = Set-TradingEnvironment production fixture 0 ''
    if ($prod.Instance -ceq $dev.Instance) { throw 'Environment state directories overlap.' }
    if ((Invoke-ProbeSql "SELECT count(*) FROM worker_state WHERE key='$probe';") -ne '0') { throw 'Development state is visible in production.' }
    & node ops/verify-http.mjs http://127.0.0.1:18775 production
    Assert-Exit 'Production authorization'
    $result = [ordered]@{
        schemaVersion = 1
        status = 'passed'
        verifiedAt = [DateTimeOffset]::UtcNow.ToString('O')
        node = '26.14.0'
        checks = @('server-types','server-tests','desktop-types','desktop-tests','desktop-bundle','manifest','synthetic-credentials','fixture-engine','postgres-projections','development-auth','restart','production-auth','separate-databases')
        scope = 'credential-free local verification'
    }
    Write-PrivateText $marker ($result | ConvertTo-Json)
    Write-Host 'Stage 6 passed. Local paper credential registration is now available.'
} finally {
    if ($written) {
        $null = Set-TradingEnvironment development fixture 0 ''
        $null = Invoke-ProbeSql "DELETE FROM worker_state WHERE key='$probe';"
    }
    Pop-Location
}
