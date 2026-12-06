import Cocoa
import FlutterMacOS

@main
class AppDelegate: FlutterAppDelegate {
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
