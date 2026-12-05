# FFmpeg 9.1 for GlattTube on Windows

GlattTube uses its own Windows x64 builds of FFmpeg and FFprobe. The tools run as separate processes. Chromium's `ffmpeg.dll` is part of the separate Electron distribution.

The build follows the [checked source recipe](../scripts/ffmpeg/build-win64.sh) and [source archive hashes](../scripts/ffmpeg/SOURCE-SHA256SUMS). It uses the official FFmpeg 9.1 release plus x264, LAME, libvpx, Opus, libvorbis, libogg and zlib. These libraries support the existing H.264 export and the application's tested video and audio formats. FFmpeg's native media decoders remain available. Network protocols and hardware device inputs are disabled. Lavfi stays available for synthetic test fixtures. This static build uses GPL-3.0-or-later, with component notices included.

The [runtime manifest](../resources/ffmpeg-runtime.json) pins the runtime ZIP, matching corresponding-source archive and each Windows executable by SHA-256. The corresponding-source archive contains the original source tarballs for all eight components, FFmpeg's upstream signature and public key, build script, toolchain information, licences and the hashes of the actual executables. FFmpeg's previous iterative encryption-list cleanup and libssh host-key check are present in the 9.1 source. GlattTube applies no separate patches to that release. [FFmpeg releases and signatures](https://ffmpeg.org/download.html)

To rebuild, extract the source archive in a temporary directory and follow its `BUILD.md`. The recorded build uses the portable MSYS2 2026-11-20 environment with GNU Make, pkgconf and diffutils, and the x64 Strawberry Perl 5.42.2.1 toolchain with GCC 13.2.0, NASM 2.16.01 and Yasm 1.3.0. A byte-identical rebuild across different toolchains or directory layouts has not been established.

For a local application build before the GitHub assets are available, set `FFMPEG_RUNTIME_ARCHIVE` to the path of the corresponding runtime ZIP. Provisioning verifies it against the pinned hash before extracting either executable.

For release, publish the runtime ZIP and corresponding-source archive together on the non-stable release named by `sourceReleaseTag` in the runtime manifest. The main installer release attaches the same source archive. Keep the archive, notices and build recipe available to the same recipients as the binaries. The earlier Gyan vendor build remains historical evidence and is outside this release.
