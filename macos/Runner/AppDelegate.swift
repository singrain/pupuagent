import Cocoa
import FlutterMacOS

@main
class AppDelegate: FlutterAppDelegate {
  /// 第二个实例启动时把自己让给已经在跑的那个。
  ///
  /// Info.plist 里的 LSMultipleInstancesProhibited 拦不住所有启动方式
  /// （通知点击就是一例），而两份 pupu 会抢同一个数据目录和端口——
  /// 轻则看到空会话，重则互相覆盖索引。所以这里再兜一道。
  override func applicationDidFinishLaunching(_ notification: Notification) {
    let me = ProcessInfo.processInfo.processIdentifier
    let others = NSRunningApplication
      .runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "")
      .filter { $0.processIdentifier != me && !$0.isTerminated }
    if let other = others.first {
      other.activate(options: [.activateIgnoringOtherApps])
      NSApp.terminate(nil)
      return
    }
    super.applicationDidFinishLaunching(notification)
  }

  override func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    // Hiding the companion is not quitting it: the status-bar item has to keep working so
    // the window can be brought back. Only the explicit 「退出 pupu」 menu item quits.
    return false
  }

  override func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool {
    return true
  }

  /// 退出时把 harness 子进程一起带走。
  ///
  /// 这个 node 进程的 stdout 连着本进程，但 ⌘Q 走的是快速退出，Dart 侧的
  /// dispose 不保证跑得到。残留的进程会一直占着 39431，下一次启动的
  /// 远程连接就报「设置未完成」——每次重启都会多留一个。
  override func applicationWillTerminate(_ notification: Notification) {
    // 退出前按真实形态记一次：这次启动是不是大窗，下次就按它恢复。
    if let window = NSApp.windows.first(where: { $0 is MainFlutterWindow }) as? MainFlutterWindow {
      window.persistExpandedState()
    }
    let task = Process()
    task.executableURL = URL(fileURLWithPath: "/usr/bin/pkill")
    task.arguments = ["-f", "pupu-harness/server.mjs"]
    try? task.run()
    task.waitUntilExit()
    super.applicationWillTerminate(notification)
  }

  /// 窗口被「关闭」藏起来之后，点 Dock 图标是唯一能把它找回来的入口，
  /// 默认实现什么也不做，所以得自己把伴侣唤回屏幕上。
  override func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !flag, let window = NSApp.windows.first(where: { $0 is MainFlutterWindow }) as? MainFlutterWindow {
      window.restoreCompanion()
    }
    return true
  }
}
