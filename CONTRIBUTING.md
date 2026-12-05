# Contributing

Use Windows x64, Node.js 24, Git, PowerShell 7, Python 3, Visual Studio Build Tools (C++ desktop workload and Windows SDK) and the Windows .NET Framework C# compiler.

From a clean Git checkout, run:

```powershell
./scripts/release-candidate/ci-prepare.ps1
npm run typecheck
npm run test
./scripts/release-candidate/ci-package.ps1 local
```

The preparation script uses `npm ci`, installs the pinned Electron runtime, builds the SQLite binding and Windows process helper, and verifies the pinned FFmpeg archive and binaries. Before the pinned release assets are published, set `FFMPEG_RUNTIME_ARCHIVE` to the locally verified runtime ZIP described in [FFmpeg source and build](docs/FFMPEG_SOURCE.md). The package command prepares the pinned NSIS toolset, builds the MIT shell plug-in with the Visual Studio x86 C++ tools and builds from the Git snapshot, inspects the NSIS archive and prints its location and SHA-256. The local installer is accompanied by the pinned installer source bundle. See [installer components](docs/NSIS_NOTICES.md) for offline NSIS inputs. For an interactive development session use `npm run dev` in an isolated Windows account or VM with sample media. The development command opens the app.

Run `npm run test:unit` for unit and DOM checks and `npm run test:native` for the Electron ABI and SQLite suite. Use temporary directories and synthetic media in tests. Include the affected versions and a minimal reproduction in reports. Redact personal paths. See [Security](SECURITY.md) for vulnerability reporting.
