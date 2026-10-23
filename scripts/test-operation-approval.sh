#!/bin/bash
# Run the production approval helper with a fake remote response, never show a sheet.
set -euo pipefail
source "$(dirname "$0")/dev-env.sh"
source_file="$PUPU_ROOT/macos/Runner/MainFlutterWindow.swift"
fixture="$PUPU_ROOT/.dev/tmp/operation-approval-test.swift"
printf 'import Cocoa\nimport CryptoKit\n' > "$fixture"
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
  var desktopCancelled = Set<String>()
  var desktopAlerts: [String: NSAlert] = [:]
  var answer: [String: Any] = [:]
  var asked = 0
  var cancelledDuringPrompt = false
  private func remoteAlert(_ alert: NSAlert, args: [String: Any], windows: [[String: Any]], trustLabel: String?, trustScope: String?, completion: @escaping ([String: Any]) -> Void) {
    asked += 1
    assert(trustLabel == "始终允许此操作")
    if cancelledDuringPrompt { desktopCancelled.insert(args["requestId"] as! String) }
    completion(answer)
  }
SWIFT
# Only preference storage is substituted. Approval, scope, cancellation and response mapping
# are verbatim production code; the fixture has no Flutter channel or real approval UI.
sed -n '/^  private var operationTrust:/,/^  private var commandAlerts:/p' "$source_file" | sed '$d;s/UserDefaults.standard/fixtureDefaults/g' >> "$fixture"
cat >> "$fixture" <<'SWIFT'
  func check() {
    var request: [String: Any] = ["requestId": "one", "_remoteContext": "fixture", "command": "true", "cwd": "/fixture", "execution": "host"]
    func approve() -> NSApplication.ModalResponse {
      let alert = NSAlert(); alert.messageText = "Host command"
      alert.addButton(withTitle: "Cancel"); alert.addButton(withTitle: "Allow once")
      var value: NSApplication.ModalResponse?
      showDesktopAlert(alert, args: request) { value = $0 }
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
    fixtureDefaults.removePersistentDomain(forName: suite)
    print("Native operation approval and cancellation: passed")
  }
}
let app = NSApplication.shared
let fixture = FixtureWindow(contentRect: NSRect(x: 0, y: 0, width: 10, height: 10), styleMask: [], backing: .buffered, defer: true)
fixture.check()
SWIFT
swift -module-cache-path "$SWIFT_MODULE_CACHE_PATH" "$fixture"
