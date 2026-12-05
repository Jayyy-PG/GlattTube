$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
node -e "require('./scripts/release-candidate/release-inputs.cjs').requireReleaseOrigin()"
$artifacts = Join-Path $env:GT_NORMAL_WINDOWS_ROOT 'artifacts'
$manifestPath = Join-Path $artifacts 'BUILD-MANIFEST.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if ($manifest.commit -cne $env:GITHUB_SHA -or $manifest.mode -ne 'release') {
  throw 'Unexpected build origin'
}
$name = "GlattTube-Setup-$($manifest.version).exe"
if ((Split-Path -Leaf $manifest.setup) -cne $name) { throw 'Unexpected installer filename' }
if ((Get-FileHash -LiteralPath $manifest.setup -Algorithm SHA256).Hash -ne $manifest.sha256) {
  throw 'The build artifact changed before manifest signing'
}

try {
  node scripts/release-candidate/final-update-metadata.cjs
} finally {
  Remove-Item Env:GT_RELEASE_MANIFEST_KEY -ErrorAction SilentlyContinue
}
node scripts/release-candidate/check.cjs --final-release
New-Item -ItemType Directory -Path 'release-artifacts' | Out-Null
foreach ($file in @($name, "$name.blockmap", 'latest.yml', 'latest.yml.sig', 'installer-sources.tar.gz')) {
  Copy-Item -LiteralPath (Join-Path $artifacts $file) -Destination 'release-artifacts'
}
foreach ($file in @('THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_LICENSES.txt')) {
  Copy-Item -LiteralPath (Join-Path $artifacts "win-unpacked/resources/$file") -Destination 'release-artifacts'
}
Copy-Item -LiteralPath 'LICENSE','CODE_SIGNING.md' -Destination 'release-artifacts'
Copy-Item -LiteralPath 'docs/RELEASE_1_0_NOTES.md' -Destination 'release-artifacts/release-notes.md'
$files = @(Get-ChildItem -LiteralPath 'release-artifacts' -File | Sort-Object Name)
if (($files | Measure-Object -Property Length -Sum).Sum -gt 240MB) {
  throw 'Release handoff exceeds the transient storage limit'
}
$files += Get-Item -LiteralPath 'resources/release/ffmpeg-corresponding-source.tar.xz'
$files | ForEach-Object {
  (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + $_.Name
} | Set-Content -LiteralPath 'release-artifacts/SHA256SUMS.txt' -Encoding ascii
