#!/bin/bash
# Exercise the native grant fingerprint using the exact production source.
set -euo pipefail
source "$(dirname "$0")/../dev-env.sh"
source_file="$PUPU_ROOT/macos/Runner/MainFlutterWindow.swift"
fixture="$PUPU_ROOT/.dev/tmp/operation-trust-test.swift"
printf 'import Foundation\nimport CryptoKit\n' > "$fixture"
cat >> "$fixture" <<'SWIFT'
enum PupuNative {
  static let systemLocale = "zh-Hans"
  static func resolve(_ raw: String) -> String { raw }
  static func text(_ source: String, _ args: [String] = [], locale: String = systemLocale) -> String {
    var result = source
    for (index, value) in args.enumerated() { result = result.replacingOccurrences(of: "{\(index)}", with: value) }
    return result
  }
}
SWIFT
sed -n '/^\/\/ BEGIN_OPERATION_TRUST_SCOPE$/,/^\/\/ END_OPERATION_TRUST_SCOPE$/p' "$source_file" >> "$fixture"
cat >> "$fixture" <<'SWIFT'
assert(PupuRecoveryAuthority.valid(expected: "fixture", current: "fixture", sessionAvailable: true, locked: false))
assert(!PupuRecoveryAuthority.valid(expected: "fixture", current: "revoked", sessionAvailable: true, locked: false))
assert(!PupuRecoveryAuthority.valid(expected: "fixture", current: "fixture", sessionAvailable: true, locked: true))
assert(!PupuRecoveryAuthority.valid(expected: nil, current: "fixture", sessionAvailable: true, locked: false))
assert(!PupuRecoveryAuthority.valid(expected: "fixture", current: "fixture", sessionAvailable: false, locked: false))
func key(_ args: [String: Any], _ title: String = "Host command") -> String {
  guard let value = PupuOperationTrustScope.key(title, args: args) else { fatalError("Missing key") }
  return value
}
let command: [String: Any] = ["command": "git status", "cwd": "/fixture/a", "execution": "host", "requestId": "first"]
var same = command
same["requestId"] = "next"; same["_remoteContext"] = "phone"; same["reason"] = "A different description"
assert(key(command) == key(same))
assert(key(command).count == 64)
for (field, value) in [("command", "git push"), ("cwd", "/fixture/b"), ("execution", "sandbox")] {
  var changed = command; changed[field] = value
  assert(key(command) != key(changed), field)
}
assert(key(command) != key(command, "Different operation"))
let action: [String: Any] = ["name": "click", "arguments": ["element": "button"], "_validatedTargets": [["pid": 1, "windowId": 2, "bundleId": "example.fixture"]]]
var changed = action; changed["arguments"] = ["element": "delete"]
assert(key(action) != key(changed))
changed = action; changed["_validatedTargets"] = [["pid": 1, "windowId": 3, "bundleId": "example.fixture"]]
assert(key(action) != key(changed))
changed = action; changed["_validatedTargets"] = [["pid": 2, "windowId": 2, "bundleId": "example.fixture"]]
assert(key(action) != key(changed))
let ordered: [String: Any] = ["b": ["z": 2, "a": 1], "a": true]
let reordered: [String: Any] = ["a": true, "b": ["a": 1, "z": 2]]
assert(key(ordered) == key(reordered))
assert(PupuOperationTrustScope.key("invalid", args: ["invalid": Date()]) == nil)
let project = PupuPersistentGrant.project("/fixture/a")
assert(project.key != PupuPersistentGrant.project("/fixture/b").key)
assert(project.key != key(command))
let app = PupuPersistentGrant.application(bundle: "example.a", path: "/Applications/A.app", provider: "fixture", images: false)
assert(app.key != PupuPersistentGrant.application(bundle: "example.a", path: "/Applications/B.app", provider: "fixture", images: false).key)
assert(app.key != PupuPersistentGrant.application(bundle: "example.a", path: "/Applications/A.app", provider: "fixture", images: true).key)
assert(app.key != PupuPersistentGrant.application(bundle: "example.a", path: "/Applications/A.app", provider: "other", images: false).key)
let existing: [String: [String: Any]] = [project.key: project.metadata, app.key: app.metadata]
assert(PupuPersistentGrant.retained(existing, roots: []).count == 1)
assert(PupuPersistentGrant.retained(existing, roots: ["/fixture/a"]).count == 2)
assert(PupuPersistentGrant.matchingProjectRoot("/fixture/a/child", roots: ["/fixture/a", "/fixture/a/child"], grants: existing) == "/fixture/a")
assert(PupuPersistentGrant.matchingProjectRoot("/fixture/another", roots: ["/fixture/a"], grants: existing) == nil)
assert(PupuPersistentGrant.matchingProjectRoot("/fixture/a/file", roots: ["/fixture/a/file"], grants: existing) == nil)
let group = PupuPersistentGrant.projects(["/fixture/a", "/fixture/b"])
assert(group.key == PupuPersistentGrant.projects(["/fixture/b", "/fixture/a", "/fixture/a"]).key)
let groups = [group.key: group.metadata]
assert(PupuPersistentGrant.matchingProjects("/fixture/b/sub", roots: ["/fixture/a", "/fixture/b", "/fixture/new"], grants: groups)?.key == group.key)
assert(PupuPersistentGrant.matchingProjects("/fixture/new", roots: ["/fixture/a", "/fixture/b", "/fixture/new"], grants: groups) == nil)
assert(PupuPersistentGrant.matchingProjects("/fixture/another", roots: ["/fixture/a", "/fixture/b"], grants: groups) == nil)
assert(PupuPersistentGrant.retained(groups, roots: ["/fixture/b"]).isEmpty)
assert(PupuPersistentGrant.matchingProjects("/fixture/b", roots: ["/fixture/b"], grants: groups) == nil)
let visual = PupuPersistentGrant.application(bundle: "example.a", path: "/Applications/A.app", provider: "fixture", images: true)
assert(PupuPersistentGrant.saved(app, in: [visual.key: visual.metadata]) != nil)
assert(PupuPersistentGrant.saved(visual, in: [app.key: app.metadata]) == nil)
let otherProvider = PupuPersistentGrant.application(bundle: "example.a", path: "/Applications/A.app", provider: "other", images: true)
assert(PupuPersistentGrant.saved(otherProvider, in: [visual.key: visual.metadata]) != nil)
assert(PupuPersistentGrant.saved(app, in: [otherProvider.key: otherProvider.metadata]) != nil)
assert(PupuPersistentGrant.saved(otherProvider, in: [app.key: app.metadata]) == nil)
assert(PupuPersistentGrant.routine("run_steps", ["steps": [["click": ["pid": 42]], ["tool": "type_text", "args": ["pid": 42, "text": "PUBLIC"]]]]))
assert(PupuPersistentGrant.routine("run_steps", ["steps": [["tool": "get_window_state", "args": ["pid": 42]], ["tool": "verify_state", "args": ["pid": 42]]]]))
assert(!PupuPersistentGrant.routine("run_steps", ["steps": [["tool": "run_script", "args": ["script": "return 1"]]]]))
for tool in ["run_script", "install_extension", "kill_app", "clipboard_read", "page"] {
  assert(!PupuPersistentGrant.routine(tool, ["pid": 42]))
  assert(!PupuPersistentGrant.routine("run_steps", ["steps": [[tool: ["pid": 42]]]]))
  assert(!PupuPersistentGrant.routine("run_steps", ["steps": [["tool": tool, "args": ["pid": 42]]]]))
}
assert(!PupuPersistentGrant.routine("run_steps", ["steps": [["tool": "click", "args": ["pid": 42], "run_script": ["script": "PUBLIC"]]]]))
assert(!PupuPersistentGrant.routine("run_steps", ["steps": [["click": ["target": ["kind": "desktop"]]]]]))
assert(!PupuPersistentGrant.routine("run_steps", ["steps": []]))
assert(!PupuPersistentGrant.routine("list_windows", [:]))
assert(PupuPersistentGrant.routine("list_windows", ["app": "Fixture"]))
print("Native operation grant scope: passed")
SWIFT
swift -module-cache-path "$SWIFT_MODULE_CACHE_PATH" "$fixture"
