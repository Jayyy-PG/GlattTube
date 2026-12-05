param([ValidateSet('local', 'release')][string]$Mode = 'local')
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$build = node scripts/release-candidate/build.cjs $Mode
$build | Write-Host
$rootLine = $build | Where-Object { $_.StartsWith('NORMAL_BUILD_ROOT=') } | Select-Object -First 1
if (!$rootLine) { throw 'Build root missing' }
$env:GT_NORMAL_WINDOWS_ROOT = $rootLine.Substring('NORMAL_BUILD_ROOT='.Length)
node scripts/release-candidate/check.cjs
if ($env:GITHUB_OUTPUT) {
  $root = Join-Path $env:GT_NORMAL_WINDOWS_ROOT 'artifacts'
  $manifest = Get-Content -LiteralPath (Join-Path $root 'BUILD-MANIFEST.json') -Raw | ConvertFrom-Json
  "root=$env:GT_NORMAL_WINDOWS_ROOT" >> $env:GITHUB_OUTPUT
  "setup=$($manifest.setup)" >> $env:GITHUB_OUTPUT
}
