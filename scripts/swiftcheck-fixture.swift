// Fixture head for scripts/swiftcheck.
//
// The Runner cannot be typechecked directly off this machine: macos/Flutter/ephemeral has no
// FlutterMacOS.framework, so `import FlutterMacOS` fails before a single body is looked at and
// `swiftc -parse` never checks symbols — which is exactly how two openChat/openSettings
// definitions survived a commit. This stub declares the members the menu functions touch, so
// their real bodies can be typechecked: duplicate or stale definitions show up as
// "invalid redeclaration" here too.
import Cocoa

final class SwiftcheckChannel {
  func invokeMethod(_ name: String, arguments: Any?) {}
}

final class SwiftcheckSpeech {
  func cancel() {}
}

class SwiftcheckWindow: NSWindow {
  var channel: SwiftcheckChannel?
  var statusItem: NSStatusItem?
  var displayMode = "island"
  var expandedMode = false
  var dockedOrigin: NSPoint?
  var dockScreen: NSScreen?
  var chatReturnOrigin: NSPoint?
  let speechInput = SwiftcheckSpeech()

  func setExpandedMode(_ on: Bool) {}
  func clearDockClip() {}
  func placeIsland() {}

  // Extracted verbatim from macos/Runner/MainFlutterWindow.swift by scripts/swiftcheck.
}
