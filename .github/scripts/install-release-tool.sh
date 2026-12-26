#!/usr/bin/env bash
# Install one binary from a pinned release tarball into /usr/local/bin.
# The tarball lives in ~/.cache/ci-tools, which callers restore with
# actions/cache. Its digest decides whether to download, so a partial or
# tampered cache entry is fetched again rather than installed.
# Usage: install-release-tool.sh URL SHA256 BINARY
set -euo pipefail

url="$1"
sha256="$2"
binary="$3"

cache_dir="$HOME/.cache/ci-tools"
tarball="$cache_dir/$(basename "$url")"
mkdir -p "$cache_dir" && [[ -d "$cache_dir" ]]

if ! sha256sum --check --status <<<"$sha256  $tarball" 2>/dev/null; then
  curl --proto '=https' -fsSL --retry 6 --retry-all-errors --retry-delay 15 \
    --connect-timeout 30 --max-time 120 -o "$tarball" "$url"
  sha256sum --check <<<"$sha256  $tarball"
fi

sudo tar -xzf "$tarball" -C /usr/local/bin "$binary"
