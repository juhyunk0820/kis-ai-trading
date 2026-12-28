$ErrorActionPreference = 'Stop'
$desktopDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$windowsDir = Join-Path $desktopDir 'windows'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (!(Test-Path -LiteralPath $vswhere)) { throw 'Install Visual Studio 2022 with Desktop development with C++.' }
$builder = & $vswhere -all -products '*' -version '[17.11,18.0)' -latest -find 'MSBuild\Current\Bin\amd64\MSBuild.exe' | Select-Object -First 1
if (!$builder) { throw 'Visual Studio 2022 v17.11+ and the v143 C++ toolset are required.' }
$kit = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots').KitsRoot10
$sdk = Get-ChildItem -LiteralPath (Join-Path $kit 'Include') -Directory |
    Where-Object { $_.Name -match '^10\.0\.\d+\.\d+$' -and [version]$_.Name -ge [version]'10.0.22621.0' } |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if (!$sdk) { throw 'Install Windows SDK 10.0.22621.0 or newer.' }
$solution = Join-Path $windowsDir 'TradingDesk.sln'
$project = Join-Path $windowsDir 'TradingDesk\TradingDesk.vcxproj'
# Windows PowerShell 5's native argument formatter leaves a trailing backslash
# unescaped before the closing quote when the workspace path contains spaces.
$solutionDirectoryArgument = $windowsDir + '\'
if ($PSVersionTable.PSVersion.Major -lt 7 -and $windowsDir -match '\s') {
  $solutionDirectoryArgument += '\'
}
Push-Location $desktopDir
try {
  $reactNative = Join-Path $desktopDir 'node_modules\.bin\react-native.cmd'
  & $reactNative autolink-windows --sln 'windows\TradingDesk.sln' --proj 'windows\TradingDesk\TradingDesk.vcxproj' --no-telemetry
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  & $builder $project /restore /m:2 /nologo /v:minimal /p:Configuration=Release /p:Platform=x64 /p:RestorePackagesConfig=true "/p:WindowsTargetPlatformVersion=$($sdk.Name)" "/p:TargetPlatformVersion=$($sdk.Name)" "/p:SolutionDir=$solutionDirectoryArgument" "/p:SolutionPath=$solution" /p:SolutionName=TradingDesk /p:SolutionFileName=TradingDesk.sln
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally { Pop-Location }
& (Join-Path $PSScriptRoot 'Build-DeskUpdater.ps1') -OutputPath (Join-Path $windowsDir 'x64\Release\Bundle\Updater\TradingDesk.Update.exe')
& (Join-Path $PSScriptRoot 'Build-DeskLauncher.ps1') -OutputPath (Join-Path $windowsDir 'x64\Release\Bundle\Launcher\TradingDesk.Launcher.exe')
