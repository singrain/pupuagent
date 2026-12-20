import Cocoa
import FlutterMacOS

class AppDelegate: FlutterAppDelegate {
  override func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    // Hiding the companion is not quitting it: the status-bar item has to keep working so
    // the window can be brought back. Only the explicit "Quit pupu" menu item quits.
    return false
  }

  override func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool {
    return true
  }

  // Process exit closes this instance's stdin pipe. The harness owns its shutdown.
  override func applicationWillTerminate(_ notification: Notification) {
    // Record the real window form before quitting, so the next launch restores it.
    if let window = NSApp.windows.first(where: { $0 is MainFlutterWindow }) as? MainFlutterWindow {
      window.persistExpandedState()
    }
    super.applicationWillTerminate(notification)
  }

  /// After Close hides the window, the Dock icon is the only way back;
  /// the default does nothing, so bring the companion back on screen.
  override func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !flag, let window = NSApp.windows.first(where: { $0 is MainFlutterWindow }) as? MainFlutterWindow {
      window.restoreCompanion()
    }
    return true
  }
}
