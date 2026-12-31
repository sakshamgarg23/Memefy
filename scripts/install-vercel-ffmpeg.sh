#!/bin/sh
set -eu

release=autobuild-2026-12-31-12-43
archive=ffmpeg-n8.1.4-54-gc9f829d653-linux64-gpl-8.1.tar.xz
sha256=6c59f665cfd0ecb0c02bb6946464ce1f8b197899480c6de2a39073e5346a1832
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

curl --fail --silent --show-error --location --retry 3 --max-time 120 \
  --output "$work/$archive" "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/$release/$archive"
printf '%s  %s\n' "$sha256" "$work/$archive" | sha256sum -c -
mkdir -p apps/api/bin
tar -xJOf "$work/$archive" "${archive%.tar.xz}/bin/ffmpeg" > "$work/ffmpeg"
chmod 0755 "$work/ffmpeg"
"$work/ffmpeg" -version > "$work/version"
sed -n '1p' "$work/version"
gzip -n -c "$work/ffmpeg" > apps/api/bin/ffmpeg.gz
