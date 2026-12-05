#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH=1795132800
root=$(cd -- "$(dirname -- "$0")" && pwd)
sources="$root/src"
prefix="$sources/prefix"
mkdir -p "$sources" "$prefix/include" "$prefix/lib" "$root/bin"
export PATH="/c/Strawberry/c/bin:/c/Strawberry/perl/bin:/usr/bin:$PATH"
export CC=x86_64-w64-mingw32-gcc AR=ar RANLIB=ranlib STRIP=strip
export CFLAGS="-O2 -g0"
prefix_win=$(cygpath -m "$prefix")
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
host=x86_64-w64-mingw32
jobs=${GT_FFMPEG_JOBS:-4}

fetch_source() {
  local archive=$1
  ( cd "$root/downloads"; grep -F "  $archive" ../SOURCE-SHA256SUMS | sha256sum -c -; )
  if [[ ! -e "$sources/$2" ]]; then tar -xf "$root/downloads/$archive" -C "$sources"; fi
}

x264=b35605ace3ddf7c1a5d67a2eb553f034aef41d55
fetch_source x264.tar.gz "x264-$x264"
fetch_source libogg-1.3.6.tar.gz libogg-1.3.6
fetch_source libvorbis-1.3.7.tar.gz libvorbis-1.3.7
fetch_source opus-1.6.1.tar.gz opus-1.6.1
fetch_source libvpx-1.17.0.tar.gz libvpx-1.17.0
fetch_source lame-4.0.tar.gz lame-4.0
fetch_source zlib-1.4.tar.gz zlib-1.4
fetch_source ffmpeg-9.1.tar.xz ffmpeg-9.1

(
  cd "$sources/x264-$x264"
  ./configure --prefix="$prefix_win" --host="$host" --enable-static --disable-cli --disable-opencl
  make -j"$jobs" && make install
)

build_autotools() {
  local name=$1; shift
  (
    cd "$sources/$name"
    ./configure --prefix="$prefix_win" --host="$host" --disable-shared --enable-static "$@"
    make -j"$jobs" && make install
  )
}
build_autotools libogg-1.3.6
CPPFLAGS="-I$prefix_win/include" LDFLAGS="-L$prefix_win/lib" build_autotools libvorbis-1.3.7
build_autotools opus-1.6.1 --disable-examples
build_autotools lame-4.0 --disable-frontend --disable-decoder

(
  cd "$sources/libvpx-1.17.0"
  CROSS="$host-" ./configure --prefix="../prefix" --target=x86_64-win64-gcc --disable-shared --disable-examples --disable-tools --disable-docs --disable-unit-tests --enable-vp9-highbitdepth
  make -j"$jobs" && make install
)
(
  cd "$sources/zlib-1.4"
  make -f win32/Makefile.gcc CC="$CC" AR="$AR" RANLIB="$RANLIB" -j"$jobs" libz.a
  cp libz.a "$prefix/lib/"
  cp zlib.h zconf.h "$prefix/include/"
)
(
  cd "$sources/ffmpeg-9.1"
  ./configure --prefix=/glatttube/ffmpeg --target-os=mingw32 --arch=x86_64 --cc="$CC" --ar="$AR" --ranlib="$RANLIB" \
    --disable-autodetect --enable-gpl --enable-version3 --enable-static --disable-shared \
    --disable-network --disable-ffplay --disable-doc --disable-debug --disable-pthreads --enable-w32threads \
    --disable-indevs --enable-indev=lavfi --disable-outdevs \
    --disable-protocols --enable-protocol=file,crypto,data,pipe \
    --enable-libx264 --enable-libmp3lame --enable-libvpx --enable-libopus --enable-libvorbis --enable-zlib \
    --pkg-config-flags=--static --extra-cflags="-I../prefix/include" --extra-ldflags="-L../prefix/lib -static" \
    --extra-version=glatttube1
  make -j"$jobs" ffmpeg.exe ffprobe.exe
  for bin in ffmpeg.exe ffprobe.exe; do
    strip --strip-all "$bin" -o "$root/bin/$bin"
  done
)
