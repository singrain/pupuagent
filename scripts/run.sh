#!/bin/bash
set -euo pipefail
PUPU_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PUPU_ROOT"
if [[ ! -d "$PUPU_ROOT/build/macos/Build/Products/Release/pupu.app" ]]; then
  "$PUPU_ROOT/scripts/build.sh"
fi
# LaunchServices manages the runtime normally; only build tools need the isolated env.
exec /usr/bin/open -g -a "$PUPU_ROOT/build/macos/Build/Products/Release/pupu.app"
