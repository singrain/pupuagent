#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/pupu-instance-test.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
swiftc -module-cache-path "$ROOT/.dev/cache/swift" \
  "$ROOT/macos/Runner/SingleInstance.swift" \
  "$ROOT/scripts/manual/single-instance-tests.swift" -o "$WORK/tests"
"$WORK/tests" "$WORK"
