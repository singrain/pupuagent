#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/dev-env.sh"
cd "$PUPU_ROOT"
python3 - <<'PY'
from pathlib import Path
s=Path('macos/Runner/MainFlutterWindow.swift').read_text()
helper=s[s.index('enum PupuWindowIdentity {'):s.index('private final class PupuWindowOutline:')]
checks='''
func record(_ pid: Int, _ id: Int, _ layer: Int = 0) -> [String: Any] {
  [kCGWindowOwnerPID as String: pid, kCGWindowNumber as String: id,
   kCGWindowLayer as String: layer, kCGWindowName as String: " PUBLIC_WINDOW ",
   kCGWindowBounds as String: CGRect(x: -600, y: 100, width: 500, height: 300).dictionaryRepresentation,
   kCGWindowIsOnscreen as String: true]
}
assert(PupuWindowIdentity.metadata([record(42, 7)], pid: 43, windowId: 7) == nil)
assert(PupuWindowIdentity.metadata([record(42, 7)], pid: 42, windowId: 8) == nil)
assert(PupuWindowIdentity.metadata([record(42, 7, 3)], pid: 42, windowId: 7) == nil)
assert(PupuWindowIdentity.metadata([], pid: 42, windowId: 7) == nil)
let info = PupuWindowIdentity.metadata([record(42, 7)], pid: 42, windowId: 7)!
assert(info.0 == "PUBLIC_WINDOW" && info.2)
let frame = PupuWindowIdentity.frame(info.1, primaryTop: 900)
assert(frame == NSRect(x: -600, y: 500, width: 500, height: 300))
var noTitle = record(42, 7); noTitle.removeValue(forKey: kCGWindowName as String)
assert(PupuWindowIdentity.metadata([noTitle], pid: 42, windowId: 7)!.0.isEmpty)
var invalid = record(42, 7); invalid[kCGWindowBounds as String] = CGRect.zero.dictionaryRepresentation
assert(PupuWindowIdentity.metadata([invalid], pid: 42, windowId: 7) == nil)
print("Window identity: exact PID/ID, closed window, helper layer, missing title, bounds and multi-display coordinates passed")
'''
Path('.dev/tmp/desktop-window-identity.swift').write_text('import AppKit\n' + helper + checks)
PY
swift -module-cache-path "$SWIFT_MODULE_CACHE_PATH" .dev/tmp/desktop-window-identity.swift
