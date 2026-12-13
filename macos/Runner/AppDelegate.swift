import Cocoa
import FlutterMacOS

@main
class AppDelegate: FlutterAppDelegate {
  /// 单实例锁。拿不到就说明已经有一个在跑。
  ///
  /// 不用 NSRunningApplication 判断：ad-hoc 签名下它不一定能查到另一个实例，
  /// 而文件锁只看这个文件被谁拿着，跟签名无关。也不用 Info.plist 那个键，
  /// 它拦不住所有启动方式——通知点击就是漏网的那种。
  private var instanceLock: Int32 = -1

  override func applicationWillFinishLaunching(_ notification: Notification) {
    // 趁窗口和 Flutter 都还没起来就判断：晚一步就会看到“第二个 pupu
    // 已经打开欢迎页、正在要钥匙串密码”，那时再退出已经晚了。
    let path = (NSTemporaryDirectory() as NSString).appendingPathComponent("com.personalagent.pupu.instance.lock")
    instanceLock = open(path, O_CREAT | O_RDWR, 0o600)
    if instanceLock >= 0, flock(instanceLock, LOCK_EX | LOCK_NB) != 0 {
      // 已经有一个在跑：把它叫到前面来，自己退下。
      let me = ProcessInfo.processInfo.processIdentifier
      if let running = NSRunningApplication
        .runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "")
        .first(where: { $0.processIdentifier != me && !$0.isTerminated }) {
        running.activate(options: [.activateIgnoringOtherApps])
      }
      NSLog("[pupu] another instance is running; stepping aside")
      NSApp.terminate(nil)
      // 这时应用刚启动，没有任何要保存的状态，所以就算 terminate 排不上队
      // 直接退出也是安全的。宁可硬退，也不要醒着去抢同一个数据目录。
      exit(0)
      return
    }
    super.applicationWillFinishLaunching(notification)
  }

  override func applicationDidFinishLaunching(_ notification: Notification) {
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
