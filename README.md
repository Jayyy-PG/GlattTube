<img src="resources/icon.svg" alt="GlattTube logo" width="64">

# GlattTube

GlattTube brings the videos, photos and audio you already have into one Windows media library. Browse folders on your PC, an external drive or a Windows network share, then play and organise the files where they are.

[![Windows CI](https://github.com/Jayyy-PG/GlattTube/actions/workflows/windows-ci.yml/badge.svg?branch=main&event=push)](https://github.com/Jayyy-PG/GlattTube/actions/workflows/windows-ci.yml)

**[Download GlattTube for Windows x64](https://github.com/Jayyy-PG/GlattTube/releases/latest)**

[Deutsch](README.de.md) · [Changelog](CHANGELOG.md)

![GlattTube library with a grid of video, photo and audio thumbnails](docs/screenshots/library.webp)

## Download

From the latest stable release, choose `GlattTube-Setup-<version>.exe` under **Assets**. [Release history](https://github.com/Jayyy-PG/GlattTube/releases) · [SHA-256 checksums](https://github.com/Jayyy-PG/GlattTube/releases/latest/download/SHA256SUMS.txt)

The installer is distributed without an Authenticode signature. Windows may show an unknown-publisher or SmartScreen warning, and device policy may block installation. Verify the SHA-256 checksum before running the installer. [Verification instructions and SmartScreen details](CODE_SIGNING.md)

The supported target is **Windows 11 x64**. Allow disk space for the application, thumbnail cache and any exports. Your Windows account needs access to the media folders you add. Playback depends on the format and the streams inside the file.

## Features

### Library and categories

Browse by folder, media type or category. Search titles and tags, mark favourites and create playlists. GlattTube can derive categories from folder names, and you can rename or merge them as your library evolves. The background tasks panel reports scan progress and files that need attention.

![GlattTube category cards for architecture, landscapes, music, nature, travel and vehicles](docs/screenshots/categories.webp)

### Playback

Open a video or image directly from the grid. The built-in player supports seeking and alternate audio tracks in supported files. The separate audio view gives music and other recordings their own list.

![GlattTube playing a winter landscape from the Absaroka Range](docs/screenshots/player.webp)

<details>
<summary>Audio view</summary>

![GlattTube audio library showing five demo tracks](docs/screenshots/audio.webp)

</details>

### Profiles and settings

Keep your everyday library and an archive in separate profiles. Each profile has its own SQLite database, folder list and appearance options. Archive profiles are updated by manual scans. Settings let you manage the library's folders, visibility and maintenance.

![GlattTube profile menu showing the four demo profiles](docs/screenshots/profiles.webp)

![GlattTube settings dialog showing the folder and category controls](docs/screenshots/settings.webp)

### Edit mode

Enable edit mode to trim or compress supported media and to rename, move or copy files. File operations act on the files shown in the library.

<details>
<summary>Edit controls</summary>

![GlattTube edit mode toolbar with trim, compress, move and copy controls](docs/screenshots/editmode.webp)

</details>

## Build from source

Use Windows x64, Node.js 24, Git, PowerShell 7, Python 3, and Visual Studio Build Tools with the C++ desktop workload and a Windows SDK. The build also uses the Windows .NET Framework C# compiler. Run these commands in a clean checkout.

```powershell
./scripts/release-candidate/ci-prepare.ps1
npm run typecheck
./scripts/release-candidate/ci-package.ps1 local
```

The first script installs locked dependencies, builds the native components and verifies the pinned media tools. To supply the FFmpeg runtime locally, set `FFMPEG_RUNTIME_ARCHIVE` to the verified runtime ZIP. The packaging script prints the location and checksum of the local installer. See [Contributing](CONTRIBUTING.md) for development and testing and [FFmpeg source](docs/FFMPEG_SOURCE.md) for the runtime build.

## Architecture

The interface uses **React, TypeScript, Tailwind CSS and Zustand**. A typed Electron preload bridge connects the sandboxed renderer to the main process. The main process handles SQLite through **better-sqlite3**, coordinates scans and file operations, and runs the separate **FFmpeg and FFprobe** tools for previews and media processing. **electron-vite** builds the app and **electron-builder with NSIS** packages it. [Architecture notes](ARCHITECTURE.md)

## Updates and privacy

Update checks have been confirmed in the installed public release. GlattTube verifies the Ed25519 signature on the update manifest and checks the complete installer against the signed SHA-512 checksum before installation. Download and installation require confirmation. End-to-end verification of an automatic upgrade between public releases is pending. [Update signing policy](CODE_SIGNING.md)

Profiles, settings, playback history and thumbnails are stored locally under `%APPDATA%\glatttube`. GlattTube accesses the folders you choose. An enabled update channel contacts GitHub for release metadata and requested downloads. [Privacy details](PRIVACY.md)

## License

GlattTube's own source code is available under the [MIT License](LICENSE). Bundled dependencies, including the standalone FFmpeg tools, have their own terms. The screenshots use documented demo media. [Third-party notices](THIRD_PARTY_NOTICES.md) · [Screenshot media credits](docs/demo-library/SOURCES.md)
