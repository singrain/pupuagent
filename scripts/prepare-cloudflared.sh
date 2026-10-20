#!/bin/bash
# Official, pinned connector; downloads and extracted files stay in the checkout's ignored .dev.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
version=2026.10.1
case "$(uname -m)" in
  arm64) arch=arm64; digest=647615df99d49cd179ea5e13ef760b9bbfb33630f6ae62f87e33dfadda60adcc ;;
  x86_64) arch=amd64; digest=3b0dbaf378337e9d7fb6cd235a76d1d6a7dee434c2d8edf9281164fb6a3837ab ;;
  *) echo 'Unsupported cloudflared architecture' >&2; exit 1 ;;
esac
work="$root/.dev/cloudflare"
mkdir -p "$work"
archive="$work/cloudflared-$version-$arch.tgz"
if [[ ! -f "$archive" ]]; then
  curl -fsSL --retry 2 "https://github.com/cloudflare/cloudflared/releases/download/$version/cloudflared-darwin-$arch.tgz" -o "$archive.part"
  mv "$archive.part" "$archive"
fi
actual="$(shasum -a 256 "$archive" | cut -d ' ' -f 1)"
[[ "$actual" == "$digest" ]] || { echo 'cloudflared checksum mismatch' >&2; exit 1; }
tar -xzf "$archive" -C "$work" cloudflared
chmod +x "$work/cloudflared"
