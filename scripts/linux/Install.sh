#!/usr/bin/env bash
# Entry point at the root of the Linux release archive.
set -euo pipefail
cd "$(dirname "$0")"
for bin in uv ffmpeg ffprobe systemctl flatpak; do
    command -v "$bin" > /dev/null || { echo "$bin 설치가 필요합니다." >&2; exit 1; }
done
uv sync --frozen --no-dev
exec ./scripts/finish-install --with-obs "$@"
