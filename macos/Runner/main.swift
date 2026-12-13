import Cocoa
import UserNotifications

final class PupuNotificationRelay: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  private let lock: PupuInstanceLock

  init(lock: PupuInstanceLock) { self.lock = lock }

  func applicationDidFinishLaunching(_ notification: Notification) {
    do { try lock.enqueue(sessionID: nil) }
    catch { NSLog("[pupu] instance activation handoff failed: %@", error.localizedDescription) }
    if let owner = lock.ownerPID, owner > 0, owner != getpid() {
      NSRunningApplication(processIdentifier: owner)?.activate(options: [])
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
      NSLog("[pupu] native notification relay exiting; Flutter was not initialized")
      exit(0)
    }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                              withCompletionHandler completionHandler: @escaping () -> Void) {
    if response.actionIdentifier != UNNotificationDismissActionIdentifier {
      do { try lock.enqueue(sessionID: response.notification.request.content.userInfo["sessionId"] as? String) }
      catch { NSLog("[pupu] notification handoff failed: %@", error.localizedDescription) }
    }
    completionHandler()
  }
}

do {
  let lock = try PupuInstanceLock(directory: PupuInstanceLock.defaultDirectory())
  if lock.isPrimary {
    NSLog("[pupu] primary instance locked before NSApplicationMain, pid=%d", getpid())
    let instance = PupuSingleInstance(lock: lock)
    PupuSingleInstance.shared = instance
    instance.start()
    _ = NSApplicationMain(CommandLine.argc, CommandLine.unsafeArgv)
  } else {
    NSLog("[pupu] duplicate launch: native relay only, pid=%d", getpid())
    let relay = PupuNotificationRelay(lock: lock)
    let application = NSApplication.shared
    application.setActivationPolicy(.prohibited)
    application.delegate = relay
    UNUserNotificationCenter.current().delegate = relay
    withExtendedLifetime(relay) { application.run() }
  }
} catch {
  NSLog("[pupu] refusing to start without instance lock: %@", error.localizedDescription)
  exit(1)
}
