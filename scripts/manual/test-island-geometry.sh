#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/../dev-env.sh"
cd "$PUPU_ROOT"
python3 - <<'PY'
from pathlib import Path
source = Path('macos/Runner/MainFlutterWindow.swift').read_text()
geometry = source[source.index('enum PupuIslandGeometry {'):source.index('// Only observe aggregate modifier state')]
checks = '''
let screen = NSRect(x: -1512, y: 200, width: 1512, height: 982)
let compact = PupuIslandGeometry.frame(screen: screen, topInset: 32, notchWidth: 180, open: false)
let expanded = PupuIslandGeometry.frame(screen: screen, topInset: 32, notchWidth: 180, open: true)
assert(compact.maxY == screen.maxY && expanded.maxY == screen.maxY)
assert(compact.midX == screen.midX && expanded.midX == screen.midX)
assert(compact.width == 276 && compact.height == 32)
assert(expanded.width == 420 && expanded.height == 452)
let external = PupuIslandGeometry.frame(screen: NSRect(x: 0, y: 0, width: 1920, height: 1080), topInset: 0, notchWidth: 0, open: false)
assert(external.height == 24 && external.width == 148 && external.maxY == 1080)
print("Island geometry: notch, external display, negative origins and fixed top anchoring passed")
'''
Path('.dev/tmp/island-geometry-test.swift').write_text('import AppKit\n' + geometry + checks)
PY
swift -module-cache-path "$SWIFT_MODULE_CACHE_PATH" "$PUPU_ROOT/.dev/tmp/island-geometry-test.swift"
