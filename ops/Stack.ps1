#requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet('up','check','config','stop','status','reload')][string]$Action = 'up',
    [ValidateSet('development','production')][string]$Deployment = 'development',
    [ValidateSet('fixture','paper','live')][string]$Mode = 'fixture',
    [ValidateRange(0,65535)][int]$Port = 0,
    [string]$Image
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Host.ps1')
$null = Set-TradingEnvironment $Deployment $Mode $Port $Image
switch ($Action) {
    'config' { Invoke-TradingCompose @('config','--quiet') }
    'status' { Invoke-TradingCompose @('ps') }
    'stop'   { Invoke-TradingCompose @('stop') }
    'reload' {
        $container = Invoke-TradingCompose @('ps','--quiet','app')
        if (-not $container) { throw 'Start the selected stack before reloading its settings.' }
        $activeId = & docker inspect --format '{{.Image}}' $container
        if ($LASTEXITCODE -ne 0 -or $activeId -cnotmatch '^sha256:[0-9a-f]{64}$') { throw 'Cannot identify the current server image.' }
        $env:TRADING_IMAGE = 'kis-ai-trading-cache:sha-' + $activeId.Substring(7)
        & docker image tag $activeId $env:TRADING_IMAGE
        if ($LASTEXITCODE -ne 0) { throw 'Cannot preserve the current server image.' }
        Invoke-TradingCompose @('up','--no-build','--pull','never','--no-deps','--force-recreate','--detach','--wait','--wait-timeout','150','app')
    }
    'up' {
        if ($Image) {
            if ($Image -notmatch '^ghcr\.io/[a-z0-9_.-]+/[a-z0-9_.-]+@sha256:[0-9a-f]{64}$') {
                throw 'A deployed image must use its full immutable GHCR digest.'
            }
            Invoke-TradingCompose @('pull','app')
            Invoke-TradingCompose @('up','--detach','--no-build','--wait','--wait-timeout','150')
        } else {
            Invoke-TradingCompose @('up','--detach','--build','--wait','--wait-timeout','150')
        }
        Write-Host "Open http://127.0.0.1:$env:TRADING_PORT ($Deployment / $Mode)."
    }
    'check' {
        $response = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$env:TRADING_PORT/health" -TimeoutSec 8
        if ($response.StatusCode -ne 200) { throw 'The stack is not healthy.' }
        Invoke-TradingCompose @('exec','-T','db','pg_isready','-U','trading','-d','trading')
        Write-Host "Healthy on 127.0.0.1:$env:TRADING_PORT ($Deployment / $Mode)."
    }
}
