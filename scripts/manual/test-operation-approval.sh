#!/bin/bash
# Run the production approval helper with a fake remote response, never show a sheet.
set -euo pipefail
source "$(dirname "$0")/../dev-env.sh"
source_file="$PUPU_ROOT/macos/Runner/MainFlutterWindow.swift"
fixture="$PUPU_ROOT/.dev/tmp/operation-approval-test.swift"
printf 'import Cocoa\nimport CryptoKit\n' > "$fixture"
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
final class PupuWindowChoice {
  var approvedWindowId: Int? = 9
  func remoteOptions() -> [[String: Any]] { [["windowId": 9, "title": "Fixture"]] }
  func selectRemote(_ id: Int) -> Bool { id == 9 }
  func refresh() {}
}
final class FixtureWindow: NSWindow {
  let suite = "pupu.fixture.operation-approval.\(UUID().uuidString)"
  lazy var fixtureDefaults = UserDefaults(suiteName: suite)!
  struct FixtureAccess { var paths: [String] = [] }
  let fileAccess = FixtureAccess()
  var taskDeferredReplies: [String: [String: Any]] = [:]
  var desktopCancelled = Set<String>()
  var desktopAlerts: [String: NSAlert] = [:]
  var answer: [String: Any] = [:]
  var asked = 0
  var cancelledDuringPrompt = false
  private func remoteAlert(_ alert: NSAlert, args: [String: Any], windows: [[String: Any]], trustLabel: String?, trustScope: String?, completion: @escaping ([String: Any]) -> Void) {
    asked += 1
    assert(trustLabel?.hasPrefix("始终允许") == true)
    if cancelledDuringPrompt { desktopCancelled.insert(args["requestId"] as! String) }
    completion(answer)
  }
SWIFT
# Only preference storage is substituted. Approval, scope, cancellation and response mapping
# are verbatim production code; the fixture has no Flutter channel or real approval UI.
sed -n '/^  private var operationTrust:/,/^  private var commandAlerts:/p' "$source_file" | sed '$d;s/UserDefaults.standard/fixtureDefaults/g' >> "$fixture"
cat >> "$fixture" <<'SWIFT'
  func check() {
    let scheduled: [String: Any] = ["requestId": "scheduled-fixture", "_scheduledTask": ["id": "fixture", "version": "v1"], "_operation": "fixture-scheduled", "command": "true", "cwd": "/fixture"]
    func probe(_ args: [String: Any], trusted: Bool = false) -> NSApplication.ModalResponse {
      let alert = NSAlert(); alert.messageText = "Fixture scheduled"
      var response: NSApplication.ModalResponse = .cancel
      showDesktopAlert(alert, args: args, scheduledTrusted: trusted) { response = $0 }
      return response
    }
    assert(probe(scheduled) == .cancel)
    let pending = taskDeferredReplies.removeValue(forKey: "scheduled-fixture")!
    assert(pending["alreadyApproved"] as? Bool == false)
    var approved = scheduled
    approved["_taskDecision"] = ["scopeKey": pending["scopeKey"]!, "basis": "user", "approved": true]
    assert(probe(approved) == .alertSecondButtonReturn)
    assert(operationTrust.isEmpty); assert(asked == 0)
    assert(probe(scheduled, trusted: true) == .cancel)
    let trusted = taskDeferredReplies.removeValue(forKey: "scheduled-fixture")!
    assert(trusted["alreadyApproved"] as? Bool == true)
    approved["_taskDecision"] = ["scopeKey": trusted["scopeKey"]!, "basis": "trusted", "approved": true]
    assert(probe(approved, trusted: false) == .cancel) // revoked between probe and dispatch
    taskDeferredReplies.removeAll()

    var request: [String: Any] = ["requestId": "one", "_remoteContext": "fixture", "command": "true", "cwd": "/fixture", "execution": "host"]
    func approve(_ trust: PupuPersistentGrant? = nil) -> NSApplication.ModalResponse {
      let alert = NSAlert(); alert.messageText = "Host command"
      alert.addButton(withTitle: "Cancel"); alert.addButton(withTitle: "Allow once")
      var value: NSApplication.ModalResponse?
      showDesktopAlert(alert, args: request, trust: trust) { value = $0 }
      return value!
    }
    answer = ["approved": true]
    assert(approve() == .alertSecondButtonReturn); assert(operationTrust.isEmpty)
    answer = ["approved": false, "trust": true]
    assert(approve() == .cancel); assert(operationTrust.isEmpty)
    answer = ["approved": true, "trust": true]
    assert(approve() == .alertSecondButtonReturn); assert(operationTrust.count == 1)
    let prompts = asked
    request["requestId"] = "next"; request["_remoteContext"] = "another-device"
    assert(approve() == .alertSecondButtonReturn); assert(asked == prompts)
    // Revoking the exact same persisted entry restores the prompt on both transports.
    operationTrust = [:]
    answer = ["approved": false]
    assert(approve() == .cancel); assert(asked == prompts + 1)
    answer = ["approved": true, "trust": true]; cancelledDuringPrompt = true
    assert(approve() == .cancel); assert(operationTrust.isEmpty)
    cancelledDuringPrompt = false
    desktopCancelled.insert("next")
    let beforeCancel = asked
    assert(approve() == .cancel); assert(asked == beforeCancel)
    // A v1 exact grant is not silently widened by the new project option.
    operationTrust = [:]
    answer = ["approved": true, "trust": true]
    assert(approve() == .alertSecondButtonReturn)
    request["command"] = "git diff"
    let legacyCount = asked
    answer = ["approved": false]
    let project = PupuPersistentGrant.project("/fixture")
    assert(approve(project) == .cancel); assert(asked == legacyCount + 1)
    answer = ["approved": true, "trust": true]
    assert(approve(project) == .alertSecondButtonReturn)
    assert(operationTrust[project.key]?["kind"] as? String == "host-project")
    request["command"] = "git status --short"; request["cwd"] = "/fixture/subfolder"
    request["requestId"] = "later"; request["_remoteContext"] = "phone"
    let broadCount = asked
    assert(approve(project) == .alertSecondButtonReturn); assert(asked == broadCount)
    answer = ["approved": false]
    assert(approve(.project("/another-project")) == .cancel); assert(asked == broadCount + 1)
    operationTrust.removeValue(forKey: project.key)
    assert(approve(project) == .cancel); assert(asked == broadCount + 2)
    // App trust covers changing routine parameters, process and windows, but not other apps.
    // The same app identity stays trusted when the active model provider changes.
    operationTrust = [:]
    let app = PupuPersistentGrant.application(bundle: "example.fixture", path: "/Applications/Fixture.app", provider: "fixture", images: false)
    request = ["requestId": "app-one", "_remoteContext": "phone", "name": "click", "arguments": ["pid": 1, "window_id": 2, "element_token": "old"]]
    answer = ["approved": true, "trust": true]
    assert(approve(app) == .alertSecondButtonReturn)
    let appCount = asked
    request["requestId"] = "app-next"; request["name"] = "type_text"
    request["arguments"] = ["pid": 9, "window_id": 10, "text": "different", "element_token": "new"]
    assert(approve(app) == .alertSecondButtonReturn); assert(asked == appCount)
    answer = ["approved": false]
    assert(approve() == .cancel); assert(asked == appCount + 1) // no descriptor = still exact, e.g. scripts
    assert(approve(.application(bundle: "example.other", path: "/Applications/Other.app", provider: "fixture", images: false)) == .cancel)
    assert(asked == appCount + 2)
    assert(approve(.application(bundle: "example.fixture", path: "/Applications/Fixture.app", provider: "other", images: false)) == .alertSecondButtonReturn)
    assert(asked == appCount + 2)
    // The phone offers the exact same immutable folder snapshot and revocation key.
    operationTrust = [:]
    let group = PupuPersistentGrant.projects(["/fixture/a", "/fixture/b"])
    request = ["requestId": "group-one", "_remoteContext": "phone", "command": "git status", "cwd": "/fixture/a"]
    answer = ["approved": true, "trust": true]
    assert(approve(group) == .alertSecondButtonReturn)
    let groupCount = asked
    request["cwd"] = "/fixture/b/sub"; request["command"] = "git diff"; request["requestId"] = "group-next"
    assert(approve(group) == .alertSecondButtonReturn); assert(asked == groupCount)
    operationTrust.removeValue(forKey: group.key)
    answer = ["approved": false]
    assert(approve(group) == .cancel); assert(asked == groupCount + 1)
    // Image consent is a superset of text consent for the same app identity.
    let visual = PupuPersistentGrant.application(bundle: "example.fixture", path: "/Applications/Fixture.app", provider: "fixture", images: true)
    operationTrust = [visual.key: visual.metadata]
    let imageCount = asked
    assert(approve(app) == .alertSecondButtonReturn); assert(asked == imageCount)
    operationTrust = [app.key: app.metadata]
    assert(approve(visual) == .cancel); assert(asked == imageCount + 1)
    fixtureDefaults.removePersistentDomain(forName: suite)
    print("Native operation approval and cancellation: passed")
  }
}
let app = NSApplication.shared
let fixture = FixtureWindow(contentRect: NSRect(x: 0, y: 0, width: 10, height: 10), styleMask: [], backing: .buffered, defer: true)
fixture.check()
SWIFT
swift -module-cache-path "$SWIFT_MODULE_CACHE_PATH" "$fixture"
