$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
New-Item -ItemType Directory -Path '.superpowers' -Force | Out-Null
npm ci --ignore-scripts
node node_modules/electron/install.js
npm run runtime:media-runner
npm run runtime:sqlite
npm run runtime:ffmpeg
node -e "require('./scripts/release-preflight.cjs').releasePreflight()"
