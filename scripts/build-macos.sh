#!/bin/bash
#
# Build the macOS app: one-stop and self-tests go through here.
#
# Flags live here because --release alone can forget --no-tree-shake-icons
# (Chip's delete icon becomes a ? box).
#
# Delete App.framework inside the bundle and intermediates first: flutter build
# may relink only.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# First check both sides match: Dart channel calls vs Swift registrations
# (compiles fine, _native swallows at runtime).
node scripts/check-channels.mjs

rm -rf build/macos/Build/Products/Release/App.framework
rm -rf build/macos/Build/Products/Release/pupu.app/Contents/Frameworks/App.framework

./scripts/flutterw build macos --release --no-pub --no-tree-shake-icons

# Dart output timestamp and icon font integrity are checked here.
./scripts/check-build.sh
