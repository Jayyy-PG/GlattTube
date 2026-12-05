<p align="center"><img src="resources/icon.svg" width="84" alt="GlattTube logo"></p>

# GlattTube

GlattTube is a Windows desktop app for browsing, organising and playing media on your PC, external drives and accessible Windows network shares. Add the folders you already use and browse them in one library. Each profile has its own SQLite database, so a daily library and an archive can stay separate.

[Deutsch](README.de.md) · [Changelog](CHANGELOG.md) · [Code signing policy](CODE_SIGNING.md)

## Download

**GlattTube 1.0.0 · Windows x64.** Approved installers and checksums will appear on the [GitHub Releases page](https://github.com/Jayyy-PG/GlattTube/releases). The first public installer is pending completion of the bundled software notices and corresponding sources. Use the [manual verification steps](CODE_SIGNING.md) when downloading an installer.

## Features

- Browse videos, images and audio with previews, folder navigation and search.
- Organise media with categories, tags, favourites and playlists.
- Keep libraries separate with profiles. Start scans and follow their progress in the background tasks panel.
- Play video and audio, view images and trim supported media locally.

See the [screenshot plan](docs/SCREENSHOTS.md).

## Install and get started

1. Use Windows 11 x64 with free space for the application, thumbnails and exports. Your Windows account needs access to any network folders you add.
2. Verify the installer against the release SHA-256, then run it and choose the installation location.
3. Open GlattTube, choose or create a profile, and add folders. The initial scan appears in the background tasks panel.
4. If you used the earlier 4.0.1 build, follow the [manual migration procedure](docs/RELEASING.md). Windows keeps application data under `%APPDATA%\glatttube`.

## Updates and privacy

**Settings → Updates & Help** shows the installed version and update status. An enabled release channel checks for stable releases. Downloads and installation require confirmation. GlattTube verifies the Ed25519-signed manifest and checks the complete installer against its signed SHA-512 digest before installing. Windows can display an unknown publisher warning for the unsigned installer. See the [update signing policy](CODE_SIGNING.md). Builds with the channel disabled use the Releases page for upgrades.

Library data, preferences and thumbnails are stored locally. An enabled update channel contacts GitHub. See the [privacy policy](PRIVACY.md) for storage, traffic and data removal.

## Development

Electron hosts a sandboxed React renderer and a TypeScript main process. A typed preload bridge connects the UI to profile-bound handlers. The main process coordinates SQLite, scanning, file operations and supervised FFmpeg/FFprobe processes. The build uses electron-vite and electron-builder with NSIS.

Use Windows x64, Node.js 24, Python 3 and Visual Studio Build Tools with the C++ desktop workload and a Windows SDK. See [Contributing](CONTRIBUTING.md) for the locked dependency install, tests and installer build, and [Architecture](ARCHITECTURE.md) for process and data boundaries.

## Known limitations

Media support depends on the streams in a file and the Windows environment. Ambiguous MPEG files can be rechecked or assigned a type from the media menu. Unavailable drives or shares can be scanned when they return. Windows on ARM, macOS and Linux are outside the verified build targets.

## License

The original GlattTube source code is licensed under the [MIT License](LICENSE). Bundled components, including the separate FFmpeg tools, retain their own terms. See [third-party notices](THIRD_PARTY_NOTICES.md).
