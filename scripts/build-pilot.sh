#!/bin/bash
# Independent pilot build: never replace or launch the normal development app.
set -euo pipefail
source "$(dirname "$0")/dev-env.sh"
cd "$PUPU_ROOT"
[[ "$(uname -m)" == arm64 ]] || { echo 'Pilot requires an Apple Silicon build host' >&2; exit 1; }
[[ -z "$(git status --porcelain)" ]] || { echo 'Commit the reviewed source before freezing a pilot' >&2; exit 1; }
pilot_sha="$(git rev-parse --short=12 HEAD)"
pilot_version="$(sed -n 's/^version: *//p' pubspec.yaml | cut -d+ -f1)"
pilot_name="Pupu-${pilot_version}-${pilot_sha}-arm64-macOS15"
pilot_work="$PUPU_ROOT/.dev/pilot/$pilot_name"
[[ ! -e "$pilot_work" ]] || { echo 'Pilot output already exists; choose a new source revision' >&2; exit 1; }
mkdir -p "$pilot_work/staging" "$pilot_work/delivery"
"$PUPU_ROOT/.dev/node-runtime/node" scripts/check-localization.mjs
/usr/bin/xcodebuild -workspace macos/Runner.xcworkspace -scheme Runner -configuration Release \
  -derivedDataPath "$pilot_work/derived" -destination 'platform=macOS,arch=arm64' \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES MACOSX_DEPLOYMENT_TARGET=15.0 \
  SWIFT_SERIALIZE_DEBUGGING_OPTIONS=NO \
  "OTHER_SWIFT_FLAGS=\$(inherited) -file-prefix-map \"$PUPU_ROOT=/pupu\" -debug-prefix-map \"$PUPU_ROOT=/pupu\"" \
  FLUTTER_BUILD_DIR="$pilot_work/flutter" \
  > "$pilot_work/build.log" 2>&1
export PUPU_APP="$pilot_work/derived/Build/Products/Release/pupu.app"
# Preserve matching dSYM files in private derived output, outside the DMG.
# Debug symbol table entries retain object paths even with prefix mapping.
/usr/bin/strip -S -x "$PUPU_APP/Contents/MacOS/pupu"
"$PUPU_ROOT/scripts/bundle-harness.sh" > "$pilot_work/bundle.log" 2>&1
/usr/bin/codesign --verify --deep --strict "$PUPU_APP"
/usr/bin/python3 scripts/verify-pilot.py "$PUPU_APP" "$pilot_work/delivery/manifest.json"
/usr/bin/ditto "$PUPU_APP" "$pilot_work/staging/Pupu.app"
ln -s /Applications "$pilot_work/staging/Applications"
cp docs/PILOT-GUIDE.md "$pilot_work/staging/READ-ME-FIRST.md"
cp "$pilot_work/delivery/manifest.json" "$pilot_work/staging/manifest.json"
# bzip2 (UDBZ) instead of zlib (UDZO): same contents, roughly 11% smaller
# image, a few extra minutes of packing. Verified on 442M of resources.
/usr/bin/hdiutil create -volname "Pupu Pilot $pilot_version" -srcfolder "$pilot_work/staging" \
  -format UDBZ -ov "$pilot_work/delivery/$pilot_name.dmg"
/usr/bin/hdiutil verify "$pilot_work/delivery/$pilot_name.dmg"
cp docs/PILOT-GUIDE.md "$pilot_work/delivery/READ-ME-FIRST.md"
(cd "$pilot_work/delivery" && /usr/bin/shasum -a 256 "$pilot_name.dmg" manifest.json READ-ME-FIRST.md > SHA256SUMS.txt)

# Delete the built .app, keep only the DMG.
#
# Same bundle id as the dev build: LaunchServices may pick this older copy
# when a notification is clicked (observed: two windows). dSYM is kept.
rm -rf "$pilot_work/derived/Build/Products/Release/pupu.app"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister \
  -u "$pilot_work/derived/Build/Products/Release/pupu.app" 2>/dev/null || true

echo "Pilot delivery: $pilot_work/delivery"
