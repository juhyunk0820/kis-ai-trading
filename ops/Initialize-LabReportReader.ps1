#requires -Version 5.1
[CmdletBinding()]
param()

. (Join-Path $PSScriptRoot 'Host.ps1')

$paths = Initialize-TradingState production paper
$tokenFile = Join-Path $paths.Data 'lab-report-token'
if (-not [IO.File]::Exists($tokenFile)) {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
        $token = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
        try { Write-PrivateText $tokenFile $token -CreateOnly }
        catch [IO.IOException] { if (-not [IO.File]::Exists($tokenFile)) { throw } }
    } finally {
        $rng.Dispose()
        [Array]::Clear($bytes, 0, $bytes.Length)
        Remove-Variable token -ErrorAction SilentlyContinue
    }
}
$file = Get-Item -LiteralPath $tokenFile -Force
if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -ne 64 -or
    [IO.File]::ReadAllText($tokenFile) -cnotmatch '\A[0-9a-f]{64}\z') {
    throw 'Invalid Lab report credential. Check the protected local file before enabling the reader.'
}
Write-Output 'Lab report reader credential is ready for production paper.'
