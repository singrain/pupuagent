#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/dev-env.sh"
cd "$PUPU_ROOT"
pupu_locale_node="$PUPU_ROOT/.dev/node-runtime/node"
if [ ! -x "$pupu_locale_node" ]; then pupu_locale_node="$(command -v node)"; fi
"$pupu_locale_node" "$PUPU_ROOT/scripts/check-localization.mjs"
"$PUPU_ROOT/scripts/flutterw" build macos --release --no-pub
"$PUPU_ROOT/scripts/bundle-harness.sh"
# Only clean after a successful build. Failed builds retain their diagnostics.
/usr/bin/python3 "$PUPU_ROOT/scripts/clean-build.py"
