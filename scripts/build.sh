#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/dev-env.sh"
cd "$PUPU_ROOT"
"$PUPU_ROOT/scripts/flutterw" build macos --release --no-pub
"$PUPU_ROOT/scripts/bundle-harness.sh"
# Only clean after a successful build. Failed builds retain their diagnostics.
/usr/bin/python3 "$PUPU_ROOT/scripts/clean-build.py"
