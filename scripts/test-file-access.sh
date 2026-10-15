#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/dev-env.sh"
cd "$PUPU_ROOT"
python3 - <<'PY'
from pathlib import Path
source = Path('macos/Runner/MainFlutterWindow.swift').read_text()
access = source[source.index('final class PupuFileAccess {'):source.index('enum PupuIslandGeometry {')]
checks = r'''
let fm = FileManager.default
let base = URL(fileURLWithPath: fm.currentDirectoryPath).appendingPathComponent(".dev/tmp/pupu-files-" + UUID().uuidString)
try fm.createDirectory(at: base, withIntermediateDirectories: true)
defer { try? fm.removeItem(at: base) }
let first = base.appendingPathComponent("first").path
let second = base.appendingPathComponent("second").path
let protected = base.appendingPathComponent("private").path
for path in [first, second, protected] { try fm.createDirectory(atPath: path, withIntermediateDirectories: true) }
let roots = [first, second]
_ = try PupuFileAccess.operation(["op": "write", "path": first + "/test.txt", "content": "test only"], roots: roots, protected: protected)
_ = try PupuFileAccess.operation(["op": "move", "path": first + "/test.txt", "to": second + "/moved.txt"], roots: roots, protected: protected)
let moved = try String(contentsOfFile: second + "/moved.txt", encoding: .utf8)
assert(moved == "test only")
func denied(_ path: String, roots: [String]) {
  do { _ = try PupuFileAccess.check(path, roots: roots, protected: protected); fatalError("Should reject " + path) }
  catch {}
}
denied(second + "-private/test.txt", roots: roots)
denied(protected + "/memory.json", roots: [base.path])
denied(second + "/moved.txt", roots: [first])
try fm.createSymbolicLink(atPath: first + "/escape", withDestinationPath: protected)
denied(first + "/escape/memory.json", roots: roots)
try fm.createSymbolicLink(atPath: first + "/dangling", withDestinationPath: protected + "/missing")
denied(first + "/dangling/file.txt", roots: roots)
print("Native file access: multiple roots, cross-root move, prefix, protected data, removed root and symlink checks passed")
'''
# No PupuFileAccess instance is constructed: real bookmarks/preferences are untouched.
Path('.dev/tmp/file-access-test.swift').write_text('import Foundation\n' + access + checks)
PY
swift -module-cache-path "$SWIFT_MODULE_CACHE_PATH" "$PUPU_ROOT/.dev/tmp/file-access-test.swift"
