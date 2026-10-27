#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/dev-env.sh"
PUPU_APP="${PUPU_APP:-$PUPU_ROOT/build/macos/Build/Products/Release/pupu.app}"
[[ "$PUPU_APP" = /* && -d "$PUPU_APP/Contents/MacOS" ]] || { echo 'Expected an existing absolute application bundle path' >&2; exit 1; }
PUPU_RESOURCES="$PUPU_APP/Contents/Resources"
mkdir -p "$PUPU_RESOURCES/pupu-harness" "$PUPU_RESOURCES/pupu-runtime"
cp "$PUPU_ROOT"/harness/*.mjs "$PUPU_ROOT/harness/character.json" "$PUPU_ROOT/harness/package.json" "$PUPU_RESOURCES/pupu-harness/"
/usr/bin/rsync -a --delete "$PUPU_ROOT/harness/remote-web/" "$PUPU_RESOURCES/pupu-harness/remote-web/"
mkdir -p "$PUPU_RESOURCES/pupu-harness/licenses"
cp "$PUPU_ROOT/harness/licenses/cloudflared-LICENSE.txt" "$PUPU_RESOURCES/pupu-harness/licenses/"
cp "$PUPU_ROOT/harness/licenses/Node-LICENSE.txt" "$PUPU_RESOURCES/pupu-harness/licenses/"
cp "$PUPU_ROOT/harness/licenses/computer-use-runtime.json" "$PUPU_RESOURCES/pupu-harness/licenses/"
# Native privacy prompts use the same product translations as Flutter and web.
for pupu_locale_dir in "$PUPU_ROOT"/macos/Runner/Localization/*.lproj; do
  /usr/bin/rsync -a "$pupu_locale_dir" "$PUPU_RESOURCES/"
done
# Use one embedded runtime, independent of the user's PATH or global PI install.
if [ ! -f "$PUPU_ROOT/.dev/node-runtime/node" ]; then
  mkdir -p "$PUPU_ROOT/.dev/node-runtime"
  /usr/bin/lipo "$(command -v node)" -thin "$(uname -m)" -output "$PUPU_ROOT/.dev/node-runtime/node"
  chmod +x "$PUPU_ROOT/.dev/node-runtime/node"
fi
cp "$PUPU_ROOT/.dev/node-runtime/node" "$PUPU_RESOURCES/pupu-runtime/node"
"$PUPU_ROOT/scripts/prepare-cloudflared.sh"
cp "$PUPU_ROOT/.dev/cloudflare/cloudflared" "$PUPU_RESOURCES/pupu-runtime/cloudflared"
/usr/bin/codesign --force --sign - "$PUPU_RESOURCES/pupu-runtime/cloudflared"
/usr/bin/rsync -a --delete "$PUPU_ROOT/harness/node_modules/" "$PUPU_RESOURCES/pupu-harness/node_modules/"
cat > "$PUPU_ROOT/.dev/node-runtime/inherit.entitlements" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>
PLIST
/usr/bin/codesign --force --sign - --entitlements "$PUPU_ROOT/.dev/node-runtime/inherit.entitlements" "$PUPU_RESOURCES/pupu-runtime/node"
# Remove the previous generated SDK copy; use authorized external toolchains.
rm -rf "$PUPU_RESOURCES/pupu-dart"
/usr/bin/codesign --force --sign - --entitlements "$PUPU_ROOT/macos/Runner/Release.entitlements" "$PUPU_APP"
/usr/bin/codesign --verify "$PUPU_APP"
