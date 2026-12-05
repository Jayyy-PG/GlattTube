# Third-party notices

GlattTube's own source code is licensed under MIT. The components listed here retain their own terms. Review the rights to the GT logo, the SVG and ICO assets and any material added to screenshots before granting it. This inventory describes the Windows x64 package and records the remaining redistribution gaps.

| Component | Exact package or source | Licence and evidence |
| --- | --- | --- |
| Electron, Chromium, Node, and runtime dependencies | Electron 45.2.1 Windows x64, including the separate Chromium `ffmpeg.dll`, SwiftShader/Vulkan libraries, ICU and DX shader libraries | Electron uses MIT. Preserve all notices in the distributor's `LICENSE.electron.txt` and `LICENSES.chromium.html`. Review individual Chromium/runtime entries for source and other obligations. [Electron release](https://github.com/electron/electron/releases/tag/v45.2.1) |
| SQLite | 3.53.4, amalgamation from `better-sqlite3` 13.0.3 | [SQLite public-domain dedication](https://www.sqlite.org/copyright.html). Preserve the binding's separate MIT notice. Build from locked source for the pinned Electron ABI. |
| React | `react` and `react-dom` 18.3.1, `scheduler` 0.23.2 | MIT. Bundled into the renderer. |
| File watcher, UI state and updater | `chokidar` 3.6.0, `zustand` 4.5.7 and `electron-updater` 6.8.11 | MIT, with their transitive modules below. |
| Installer | NSIS `nsis-3.0.4.1`, electron-builder `nsis-resources-3.4.1` and its installer plugins. Also packages the upstream `elevate.exe` helper. | [NSIS licensing terms](https://nsis.sourceforge.io/License) have distinct entries for the installer core, compression modules and plugins. See the [matched plugin hashes, source links and outstanding redistribution terms](docs/NSIS_NOTICES.md). [NSIS binary origin](https://github.com/electron-userland/electron-builder-binaries/releases/tag/nsis-3.0.4.1) · [Plugin binary origin](https://github.com/electron-userland/electron-builder-binaries/releases/tag/nsis-resources-3.4.1) |
| Standalone media tools | GlattTube source build of FFmpeg and FFprobe `9.1-glatttube1` for Windows x64 | GPL-3.0-or-later. The runtime, source archive and executables are pinned together. Individual component notices are included. [FFmpeg source and build](docs/FFMPEG_SOURCE.md) |
| Artwork, icons and fonts | GT mark and PNG/SVG/ICO assets in this tree, repository SVG icon definitions, Windows system font stack | No font files or icon package detected in the installed application bundle. The credits and ownership of the supplied logo and artwork await rights-holder confirmation. Windows fonts are selected from the system by name. |

## npm modules present in the package

The package build collects installed licence and notice text into `resources/THIRD_PARTY_LICENSES.txt`. The package inventory was cross-checked with `app.asar` and the renderer bundle. Refer to the lockfile for integrity pins and to the individual notices for exact terms.

| Declared licence | Modules and versions |
| --- | --- |
| MIT | better-sqlite3 13.0.3, binary-extensions 2.3.0, braces 3.0.3, builder-util-runtime 9.7.0, chokidar 3.6.0, debug 4.4.3, electron-updater 6.8.11, fill-range 7.1.1, fs-extra 10.1.0, is-number 7.0.0, js-tokens 4.0.0, js-yaml 4.3.2, jsonfile 6.2.1, lodash.escaperegexp 4.1.2, lodash.isequal 4.5.0, loose-envify 1.4.0, ms 2.1.3, node-addon-api 8.9.2, normalize-path 3.0.0, picomatch 2.3.2, react 18.3.1, react-dom 18.3.1, readdirp 3.6.0, scheduler 0.23.2, tiny-typed-emitter 2.1.0, to-regex-range 5.0.1, universalify 2.0.1, use-sync-external-store 1.7.0, zustand 4.5.7 |
| ISC | anymatch 3.1.3, glob-parent 5.1.2, graceful-fs 4.2.11, is-binary-path 2.1.0, is-extglob 2.1.1, is-glob 4.0.3, semver 7.7.4 |
| Python-2.0 | argparse 2.0.1 |
| BlueOak-1.0.0 | sax 1.6.1 |
| MIT declared in versioned package | lazy-val 1.0.5. GlattTube preserves the archive's author attribution and includes the standard text of its declared SPDX licence in a [version-pinned notice](resources/licenses/lazy-val-1.0.5.txt). The archive contains no separate copyright or licence file. [Upstream](https://github.com/develar/lazy-val) |

The generated notices also include applicable type-package notices from the dependency install. Before publication review the exact installer inventory, preserve all upstream copyright texts and resolve the gaps above.
