# macOS 通知启动与单实例修复

任务：`single-instance-notification-20261213`。执行者：Codex。
范围：`Personal Agent-pupu`，`pupu/fixes`，2026-12-13。

## 三个问题的结论

### 1. willFinishLaunching 已晚于 main nib

本项目 `NSMainNibFile=MainMenu`，nib 同时包含 AppDelegate 和 MainFlutterWindow。
原来的 `@main` AppDelegate 使用 AppKit 的默认入口。相关顺序是：

```
默认 main → NSApplicationMain
  → 创建 NSApplication
  → 加载 MainMenu nib，反序列化对象并连接 outlets
  → MainFlutterWindow.awakeFromNib
      → FlutterViewController → engine / 插件 / Dart 启动
  → NSApplication.run → finishLaunching
      → applicationWillFinishLaunching
      → applicationDidFinishLaunching
```

Apple 的 NSApplicationMain 文档明确其先加载 main nib 再运行应用；
finishLaunching 文档明确 run 调用它，willFinish 在其开始时发送。
所以不是 FlutterAppDelegate 的 willFinish 不会被调用，而是它不是“Flutter 之前”的入口。
原生代码已经创建 engine；Dart/钥匙串操作是否已完成还取决于异步调度，不能依靠这段时间差。

AppDelegate 的初始化与 willFinish 不是同一个时机。按 nib 生命周期，先初始化对象并连接 outlets，
再调用 awakeFromNib；本项目 nib 中的自定义 delegate 若经 init 创建，则它早于当前窗口在
awakeFromNib 中创建 Flutter 的时刻，因此正确覆盖该初始化入口也可以更早拦截。
但不同 nib 对象类型可能走 init 或 init(coder:)，这仍不是整个 nib 加载前的门禁。
本次选择显式 main.swift：在调用 NSApplicationMain 之前拿锁，边界明确且无需依赖 nib 构造路径。

### 2. ad-hoc 不会天然禁用 runningApplications

Apple 对 runningApplications(withBundleIdentifier:) 的契约是按 bundle identifier 查询，
没有要求 Developer ID 或 TeamIdentifier。不能从 `TeamIdentifier=not set` 推导出无法枚举。
本次只读查询返回 fixes 应用 PID 31403、bundle ID `com.personalagent.pupu` 及其完整路径；
构建产物仍显示 `Signature=adhoc` / `TeamIdentifier=not set`。

但查询列表不是原子互斥：并发启动、启动中尚未登记的进程、不同副本/注册信息都不应
交给“先查再决定启动”处理。新方案只用 flock 决定主实例；PID 查询仅用于尽力激活，
真正的恢复窗口与会话操作由持锁进程自行完成，不依赖 bundle ID 枚举或 AppleScript。

### 3. 通知不必然创建新进程，但门禁必须能容忍它

不能认定系统对所有通知点击都必然新建进程。本次没有捕获到出问题那次点击的系统启动事件，
因此未确认具体是 LaunchServices 注册、副本、启动环境还是其他投递路径触发了重复启动。
另外，`didReceive` 并非仅适用于原本已运行的应用；它也用于通知导致的冷启动，前提是及时设置 delegate。

显式入口现在有两条路径：

- 主实例：持锁并记录 PID，启动交接队列轮询，再调用原来的 NSApplicationMain 加载 nib/Flutter。
- 次实例：不调用 NSApplicationMain，只创建无 Dock/无窗口的原生 NSApplication 与通知 delegate，
  运行原生事件循环接收冷启动通知，把 sessionId 写入主实例队列，最多 5 秒后退出。

次实例不会创建 MainFlutterWindow、FlutterViewController、插件、Dart 或 harness，
也不会进入 AppDelegate.applicationWillTerminate 去误杀主实例的 harness。
保留短暂原生进程是为了不丢掉系统发给该进程的 notification response；在 main 里直接 exit
虽然也能防第二个 Flutter，但会使“打开通知对应会话”失效。

## 为什么之前三种办法失败

1. `LSMultipleInstancesProhibited` 是 LaunchServices 的启动限制，不是内核进程锁。
   Apple 文档也说明它能拒绝同一会话的新实例，但它不能防止直接执行 Mach-O。
   `open -n` 被拒绝只验证了那条 LaunchServices 路径，不能解释实际通知点击为什么绕过/未匹配。
   该键保留为辅助保护，不把它的失效未经证据归因给 ad-hoc。
2. didFinish 查询/退出晚于 nib 与 Flutter 初始化，而且查列表再启动存在竞态。
3. willFinish 的 flock 同样晚于 nib；原代码 open 失败还会直接放行，并把所有 flock 错误都当成已有实例。
   另外脚本 dev-env.sh 设置 TMPDIR 与 CFFIXED_USER_HOME，通知系统启动不一定继承这些变量，
   NSTemporaryDirectory 可能产生两个锁路径。此项是有代码依据的风险，不是已重现的实际根因。
   当前旧实例 lsof 显示它锁住系统用户临时目录内的文件，未取得出问题次实例的旧锁路径。

## 实现细节

- 锁与交接目录固定为登录 UID 的 passwd home 下：
  `~/Library/Application Support/com.personalagent.pupu/Instance`。
  home 来自 getpwuid(getuid())，不依赖 HOME、TMPDIR、CFFIXED_USER_HOME 或 app 安装路径。
  适用于本项目当前非 Sandbox 配置，不把它宣称为未来 Sandbox/App Group 的实现。
- 文件锁保持 FD 到进程退出，设置 O_CLOEXEC / O_NOFOLLOW；不删除 lock 文件，避免出现双 inode 两把锁。
  锁目录/文件 I/O 或非竞争性 flock 错误均拒绝启动，不继续初始化 Flutter。
  崩溃由内核释放锁，旧 PID 文本不会成为永久死锁。
- sessionId 使用原子 JSON 文件交接，主实例每 250ms 扫描，处理后删除；
  不依赖可能在启动阶段漏收的 distributed notification。请求跨主实例重启保留。
- 原代码发送 notificationClicked 到 pupu/data，而 Dart 在 pupu/desktop 监听，是另一处会话跳转错误；
  现在统一通过 pupu/desktop。harness 初始化后发送 notificationHandlerReady，队列才投递非空 sessionId，
  避免冷启动时 Dart handler 或历史接口未准备好就丢掉跳转。
- 仅在收到 response 后才转发其会话，不扫描“最近一条已投递通知”来猜用户点击了哪条。

## 验证与边界

自动验证：

- `bash scripts/manual/test-single-instance.sh`：固定路径不受环境变量影响、12 个并发竞争者、
  PID、通知队列/就绪门禁、消费不重复、损坏请求、SIGKILL 释放锁、旧 PID、符号链接与 I/O 拒绝启动。
  最终代码运行结果：PASS。
- `flutter test --no-pub test/notification_handoff_test.dart test/session_search_test.dart`：
  harness ready 握手、desktop 通道通知打开对应会话，以及既有会话搜索回归。
  运行结果：5 tests passed。
- `./scripts/flutterw build macos --release --no-pub`：构建 release app。
  fixes 的 `.dev/flutter` 原本指向 main 内 SDK；本次在 fixes 下 APFS 克隆出隔离 SDK 执行，
  构建后恢复原 symlink，未要求更换证书、未执行手工 codesign 或 bundle-harness 重签脚本。
  Xcode 正常构建自身的 ad-hoc 签名步骤不变。
  最终代码构建成功；`codesign --verify --deep --strict` 只读校验通过。

必须区分：构建/锁测试通过不等于真实通知点击链路已经验收。
尚未实际退出用户正在运行的旧进程或点击通知；既有运行进程不会因磁盘产物更新而自动获得新门禁。
5 秒是次实例等待系统 response 的有界窗口；Apple 未承诺投递最长期限，超时/系统未投递时会话跳转
不能保证，但仍不会创建第二个 Flutter。磁盘写入失败会记录错误而不是假称交接成功。
队列删除代表原生已分发给 Dart，不是用户已看到会话的端到端确认。

人工验收（用户/Pupu 执行）：

1. 明确退出全部旧版本，再从 fixes 的 release 路径启动新包，不要用 main 的包。
2. 先直接运行同一个 `pupu.app/Contents/MacOS/pupu` 测重复启动，不用仅凭 open -n 判定通过。
   应只有原主实例出现 `primary MainFlutterWindow.awakeFromNib`；次实例只记 native relay 日志且约 5 秒退出。
3. 主窗口隐藏/后台时，在明确会话中产生一条新通知并点击，确认原窗口恢复、该会话及历史可见，
   没有第二个窗口/欢迎页/钥匙串请求。再测彻底退出后的通知冷启动与连续点击。
4. 若仍有新窗口，用 `ps -axo pid,ppid,comm`、上述入口日志和 `lsof -p PID` 对照：
   是否启动了未更新的另一份包、锁路径是否相同、重复进程是否真的进入 awakeFromNib。
   不要删除一个正在持有的 lock 文件来“清锁”。

## 官方资料

- [NSApplicationMain](https://developer.apple.com/documentation/appkit/nsapplicationmain(_:_:))
- [finishLaunching](https://developer.apple.com/documentation/appkit/nsapplication/finishlaunching())
- [Nib Files: loading lifecycle](https://developer.apple.com/library/archive/documentation/Cocoa/Conceptual/LoadingResources/CocoaNibs/CocoaNibs.html)
- [runningApplications(withBundleIdentifier:)](https://developer.apple.com/documentation/appkit/nsrunningapplication/runningapplications(withbundleidentifier:))
- [User Notification delegate timing](https://developer.apple.com/documentation/usernotifications/unusernotificationcenter/delegate)
- [Launch Services keys](https://developer.apple.com/library/archive/documentation/General/Reference/InfoPlistKeyReference/Articles/LaunchServicesKeys.html)
- [FlutterAppDelegate source](https://api.flutter.dev/macos-embedder/_flutter_app_delegate_8mm_source.html)
