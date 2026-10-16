#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/dev-env.sh"
PUPU_APP="$PUPU_ROOT/build/macos/Build/Products/Release/pupu.app"
PUPU_RESOURCES="$PUPU_APP/Contents/Resources"
mkdir -p "$PUPU_RESOURCES/pupu-harness" "$PUPU_RESOURCES/pupu-runtime"
cp "$PUPU_ROOT"/harness/*.mjs "$PUPU_ROOT/harness/character.json" "$PUPU_ROOT/harness/package.json" "$PUPU_RESOURCES/pupu-harness/"
mkdir -p "$PUPU_RESOURCES/pupu-harness/licenses"
cp "$PUPU_ROOT/harness/licenses/Node-LICENSE.txt" "$PUPU_RESOURCES/pupu-harness/licenses/"
# Use one embedded runtime, independent of the user's PATH or global PI install.
if [ ! -f "$PUPU_ROOT/.dev/node-runtime/node" ]; then
  mkdir -p "$PUPU_ROOT/.dev/node-runtime"
  /usr/bin/lipo "$(command -v node)" -thin "$(uname -m)" -output "$PUPU_ROOT/.dev/node-runtime/node"
  chmod +x "$PUPU_ROOT/.dev/node-runtime/node"
fi
cp "$PUPU_ROOT/.dev/node-runtime/node" "$PUPU_RESOURCES/pupu-runtime/node"
/usr/bin/rsync -a --delete "$PUPU_ROOT/harness/node_modules/" "$PUPU_RESOURCES/pupu-harness/node_modules/"
cat > "$PUPU_ROOT/.dev/node-runtime/inherit.entitlements" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>com.apple.security.app-sandbox</key><true/><key>com.apple.security.inherit</key><true/></dict></plist>
PLIST
/usr/bin/codesign --force --sign - --entitlements "$PUPU_ROOT/.dev/node-runtime/inherit.entitlements" "$PUPU_RESOURCES/pupu-runtime/node"
# Embed the existing Dart SDK with sandbox-inheriting executables. Do not re-sign
# the development SDK: that would break Flutter tools run outside the app.
PUPU_DART="$PUPU_RESOURCES/pupu-dart"
rm -rf "$PUPU_DART"
/bin/cp -cR "$PUPU_ROOT/.dev/flutter/bin/cache/dart-sdk" "$PUPU_DART"
# Only this generated bundle is touched; never remove quarantine from user SDKs.
for binary in dart dartvm dartaotruntime utils/gen_snapshot utils/wasm-opt; do
  /usr/bin/codesign --force --sign - --entitlements "$PUPU_ROOT/.dev/node-runtime/inherit.entitlements" "$PUPU_DART/bin/$binary"
done
/usr/bin/codesign --force --sign - --entitlements "$PUPU_ROOT/macos/Runner/Release.entitlements" "$PUPU_APP"
/usr/bin/codesign --verify "$PUPU_APP"
