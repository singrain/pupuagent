#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/../dev-env.sh"
cd "$PUPU_ROOT"
/usr/bin/python3 - <<'PY'
from pathlib import Path
source = Path('macos/Runner/MainFlutterWindow.swift').read_text()
tracker = source[source.index('struct PupuHoldShortcut {'):source.index('class MainFlutterWindow: NSWindow')]
checks = '''
var hold = PupuHoldShortcut()
assert(hold.update(held: true, count: 0, time: 0) == 0)
assert(hold.update(held: true, count: 0, time: 0.44) == 0)
assert(hold.update(held: true, count: 0, time: 0.46) == 1)
assert(hold.update(held: true, count: 0, time: 1) == 0)
assert(hold.update(held: false, count: 0, time: 1.1) == -1)
assert(hold.update(held: false, count: 0, time: 1.2) == 0)
assert(hold.update(held: true, count: 0, time: 2) == 0)
assert(hold.update(held: true, count: 1, time: 2.1) == 0)
assert(hold.update(held: true, count: 1, time: 3) == 0)
assert(hold.update(held: false, count: 1, time: 3.1) == 0)
assert(hold.update(held: true, count: 1, time: 4) == 0)
assert(hold.update(held: false, count: 1, time: 4.1) == 0)
assert(hold.update(held: true, count: 1, time: 5) == 0)
assert(hold.update(held: true, count: 1, time: 5.5) == 1)
print("Voice hold: delay, one-shot, release, combination cancellation and quick taps passed")
'''
Path('.dev/tmp/voice-shortcut-test.swift').write_text('import Foundation\n' + tracker + checks)
PY
swift -module-cache-path "$SWIFT_MODULE_CACHE_PATH" "$PUPU_ROOT/.dev/tmp/voice-shortcut-test.swift"
