#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/dev-env.sh"
PUPU_APP="${PUPU_APP:-$PUPU_ROOT/build/macos/Build/Products/Release/pupu.app}"
[[ "$PUPU_APP" = /* && -d "$PUPU_APP/Contents/MacOS" ]] || { echo 'Expected an existing absolute application bundle path' >&2; exit 1; }
PUPU_RESOURCES="$PUPU_APP/Contents/Resources"
mkdir -p "$PUPU_RESOURCES/pupu-harness" "$PUPU_RESOURCES/pupu-runtime"
cp "$PUPU_ROOT"/harness/*.mjs "$PUPU_ROOT/harness/character.json" "$PUPU_ROOT/harness/package.json" "$PUPU_RESOURCES/pupu-harness/"
# Copy every harness subdirectory that ships code, instead of naming them one by one:
# a new group must never be able to silently drop out of the package.
for pupu_dir in "$PUPU_ROOT"/harness/*/; do
  pupu_name=$(basename "$pupu_dir")
  case "$pupu_name" in
    test|node_modules|licenses) continue ;;
  esac
  /usr/bin/rsync -a --delete "$pupu_dir" "$PUPU_RESOURCES/pupu-harness/$pupu_name/"
done

mkdir -p "$PUPU_RESOURCES/pupu-harness/licenses"
cp "$PUPU_ROOT/harness/licenses/cloudflared-LICENSE.txt" "$PUPU_RESOURCES/pupu-harness/licenses/"
cp "$PUPU_ROOT/harness/licenses/Node-LICENSE.txt" "$PUPU_RESOURCES/pupu-harness/licenses/"
cp "$PUPU_ROOT/harness/licenses/computer-use-runtime.json" "$PUPU_RESOURCES/pupu-harness/licenses/"
cp "$PUPU_ROOT/harness/licenses/freefall-LICENSE.txt" "$PUPU_RESOURCES/pupu-harness/licenses/"
# Don't bundle if ability guides mismatch: a build error is more reliable
# than remembering.
node "$PUPU_ROOT/scripts/check-skills.mjs"

# Native privacy prompts use the same product translations as Flutter and web.
for pupu_locale_dir in "$PUPU_ROOT"/macos/Runner/Localization/*.lproj; do
  /usr/bin/rsync -a "$pupu_locale_dir" "$PUPU_RESOURCES/"
done
# Use one embedded runtime, independent of the user's PATH or global PI install.
pupu_node="$(command -v node)"
pupu_cached="$PUPU_ROOT/.dev/node-runtime/node"
pupu_arch="$(uname -m)"
if [[ ! -x "$pupu_cached" ]] || ! /usr/bin/lipo -verify_arch "$pupu_arch" "$pupu_cached" ||
   [[ "$("$pupu_cached" --version)" != "$("$pupu_node" --version)" ]]; then
  mkdir -p "$PUPU_ROOT/.dev/node-runtime"
  if [[ "$(/usr/bin/lipo -archs "$pupu_node")" == "$pupu_arch" ]]; then
    cp "$pupu_node" "$pupu_cached.tmp"
  else
    /usr/bin/lipo "$pupu_node" -thin "$pupu_arch" -output "$pupu_cached.tmp"
  fi
  chmod +x "$pupu_cached.tmp"
  mv "$pupu_cached.tmp" "$pupu_cached"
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
# A missing import directory is a dead backend, not a cosmetic gap: fail here instead of
# shipping an app that starts and immediately dies.
for pupu_required in server.mjs process-lock.mjs store.mjs tool-result.mjs agent/pi-engine.mjs store/history.mjs store/host-path.mjs store/documents.mjs tool/scheduled-policy.mjs scheduler/scheduler.mjs scheduler/task-records.mjs computer/computer-use.mjs tool/commands.mjs channels/gateway.mjs remote/remote.mjs remote/remote-http.mjs remote/boards.mjs remote/board-agent.mjs remote/remote-web/app.js remote/remote-web/markdown.js remote/remote-web/space-actions.js remote/remote-web/boards.html remote/remote-web/boards.css remote/remote-web/boards-theme.js remote/remote-web/boards.js skills/mcp.md skills/spaces.md skills/boards.md skills/plan.md skills/skill.md skills/dream.md skills/helper.md skills/codex.md skills/commands.md skills/desktop.md skills/scheduler.md ability-search.mjs skills-registry.mjs store/skills.mjs dream.mjs store/ui-prefs.mjs judge.mjs skills/judge.md skills/live.md live/background-jobs.mjs live/realtime/provider.mjs live/realtime/registry.mjs live/realtime/openai.mjs live/realtime/gemini.mjs live/realtime/qwen.mjs; do
  [ -f "$PUPU_RESOURCES/pupu-harness/$pupu_required" ] || { echo "Missing harness file: $pupu_required" >&2; exit 1; }
done
/usr/bin/codesign --force --sign - --entitlements "$PUPU_ROOT/macos/Runner/Release.entitlements" "$PUPU_APP"
/usr/bin/codesign --verify "$PUPU_APP"
