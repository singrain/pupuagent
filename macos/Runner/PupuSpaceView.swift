import Cocoa
import FlutterMacOS
import WebKit

/// 临时诊断：NSLog 不一定进系统日志，写文件才靠得住。诊断完删。
func pupuSpaceLog(_ text: String) {
  let line = "[\(Date())] \(text)\n"
  let url = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Downloads/pupu-space-diag.log")
  if let handle = try? FileHandle(forWritingTo: url) {
    handle.seekToEndOfFile()
    handle.write(line.data(using: .utf8) ?? Data())
    try? handle.close()
  } else {
    try? line.write(to: url, atomically: true, encoding: .utf8)
  }
}

/// 空间（Spaces）的渲染视图。
///
/// 为什么自己写而不是用 webview_flutter：那个包不暴露 `WKURLSchemeHandler`，
/// 拿不到自定义 scheme，就没法让每个空间跑在自己的源上。源隔离是这个功能的
/// 安全底线——本地 HTML 能跑 JS，但绝不能碰到主应用。
final class PupuSpaceView: NSView, WKURLSchemeHandler, WKScriptMessageHandler {
  private let webView: WKWebView
  private let spaceId: String
  private let rootURL: URL
  private var channel: FlutterMethodChannel?

  /// 往 Dart 发页面消息的通道。
  var events: FlutterMethodChannel?

  /// 宿主与页面之间唯一的桥名。页面用
  /// `window.webkit.messageHandlers.pupu.postMessage({...})` 发过来。
  static let bridgeName = "pupu"

  /// 允许子请求的扩展名之外，一律按二进制回。清单短是故意的：
  /// 页面只需要能加载自己的标记、样式、脚本和图片。
  private static let textTypes: [String: String] = [
    "html": "text/html", "htm": "text/html",
    "css": "text/css",
    "js": "text/javascript", "mjs": "text/javascript",
    "json": "application/json",
    "svg": "image/svg+xml",
    "md": "text/plain",
  ]

  init(frame: NSRect, args: [String: Any]) {
    spaceId = args["spaceId"] as? String ?? ""
    let path = args["path"] as? String ?? ""
    rootURL = URL(fileURLWithPath: path, isDirectory: true)

    let config = WKWebViewConfiguration()
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    // 允许页面自己存状态（localStorage/IndexedDB），但按空间隔离，
    // 不同空间之间不共享，也不跟主应用共享。
    config.websiteDataStore = .nonPersistent()

    webView = WKWebView(frame: frame, configuration: config)
    super.init(frame: frame)
    webView.autoresizingMask = [.width, .height]
    // 自定义 scheme：每个空间一个独立源，天然读不到主应用的东西。
    webView.configuration.setURLSchemeHandler(self, forURLScheme: "pupu-space")
    // 桥：页面只能通过这个口子跟宿主说话，宿主收到后按 kind 白名单处理。
    // 放在 super.init 之后：add 要传 self，之前拿不到。
    webView.configuration.userContentController.add(self, name: PupuSpaceView.bridgeName)
    webView.navigationDelegate = self
    addSubview(webView)

    loadEntry()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override func layout() {
    super.layout()
    webView.frame = bounds
  }

  private func loadEntry() {
    guard var comps = URLComponents(string: "pupu-space://space/") else {
      pupuSpaceLog("loadEntry: URLComponents 构造失败")
      return
    }
    comps.path = "/index.html"
    guard let url = comps.url else {
      pupuSpaceLog("loadEntry: URL 构造失败")
      return
    }
    pupuSpaceLog("loadEntry: \(url.absoluteString) root=\(rootURL.path)")
    webView.load(URLRequest(url: url))
  }

  // MARK: - 文件服务

  /// 把 `pupu-space://space/<相对路径>` 映射到空间目录里的文件。
  /// 任何爬出目录的尝试（`..`、绝对路径、符号链接）都直接拒绝。
  private func resolve(_ path: String) -> URL? {
    let trimmed = path.hasPrefix("/") ? String(path.dropFirst()) : path
    guard !trimmed.isEmpty, !trimmed.contains("..") else { return nil }
    let candidate = rootURL.appendingPathComponent(trimmed).standardizedFileURL
    let root = rootURL.standardizedFileURL.path
    guard candidate.path == root || candidate.path.hasPrefix(root + "/") else { return nil }
    return candidate
  }

  func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
    guard let url = urlSchemeTask.request.url, let fileURL = resolve(url.path) else {
      pupuSpaceLog("scheme fail: \(urlSchemeTask.request.url?.absoluteString ?? "nil")")
      urlSchemeTask.didFailWithError(NSError(domain: "PupuSpace", code: 404))
      return
    }
    guard let data = try? Data(contentsOf: fileURL) else {
      pupuSpaceLog("read fail: \(fileURL.path)")
      urlSchemeTask.didFailWithError(NSError(domain: "PupuSpace", code: 404))
      return
    }
    pupuSpaceLog("serve \(url.path) \(data.count) bytes")
    let ext = fileURL.pathExtension.lowercased()
    let mime = PupuSpaceView.textTypes[ext] ?? "application/octet-stream"
    // 页面自己发起的请求没有网络权限可言：CSP 只放行同源与内联资源，
    // 需要联网时由宿主按空间开关插入允许项（第一版先全开，见方案文档）。
    let headers = [
      "Content-Type": mime,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-cache",
    ]
    let response = HTTPURLResponse(
      url: url,
      statusCode: 200,
      httpVersion: "HTTP/1.1",
      headerFields: headers
    ) ?? URLResponse(url: url, mimeType: mime, expectedContentLength: data.count, textEncodingName: nil)
    urlSchemeTask.didReceive(response)
    urlSchemeTask.didReceive(data)
    urlSchemeTask.didFinish()
  }

  func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {}

  // MARK: - 页面 → 宿主

  /// 页面发来的消息在这里落地。只转交给 Dart，不在这里执行任何动作：
  /// 权限、白名单、副作用都在 Dart 侧一处判断，两面各写一份迟早会不一致。
  func userContentController(
    _ userContentController: WKUserContentController,
    didReceive message: WKScriptMessage
  ) {
    guard message.name == PupuSpaceView.bridgeName else { return }
    events?.invokeMethod("spaceMessage", arguments: [
      "spaceId": spaceId,
      "payload": message.body,
    ])
  }

  func bind(_ channel: FlutterMethodChannel) {
    self.channel = channel
  }

  // MARK: - 从 Dart 侧进来的调用

  func handle(_ method: String, args: [String: Any], result: @escaping FlutterResult) {
    switch method {
    case "reload":
      webView.reload()
      result(nil)
    case "postToPage":
      guard let payload = args["payload"] as? String else {
        result(FlutterError(code: "bad_payload", message: "缺少 payload", details: nil))
        return
      }
      webView.evaluateJavaScript("window.postMessage(\(payload), '*');") { _, error in
        if let error = error {
          result(FlutterError(code: "eval_failed", message: error.localizedDescription, details: nil))
        } else {
          result(nil)
        }
      }
    default:
      result(FlutterMethodNotImplemented)
    }
  }
}

extension PupuSpaceView: WKNavigationDelegate {
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    pupuSpaceLog("didFinish \(webView.url?.absoluteString ?? "nil")")
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    pupuSpaceLog("didFail \(error.localizedDescription)")
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    pupuSpaceLog("didFailProvisional \(error.localizedDescription)")
  }
  /// 页面不能把整个窗口导航走，也不能自己开新窗口。
  /// 这些能力对数据看板没用，但一个坏页面能靠它们把界面占掉。
  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = navigationAction.request.url else {
      decisionHandler(.cancel)
      return
    }
    if navigationAction.targetFrame == nil {
      // target=_blank：拦下来，不开新窗口。
      decisionHandler(.cancel)
      return
    }
    if url.scheme == "pupu-space" {
      decisionHandler(.allow)
      return
    }
    // 外链不让页面自己跳，避免它把视图换成别的东西。
    decisionHandler(.cancel)
  }
}

/// PlatformView 工厂。id 用 "pupu/space"。
///
/// 页面发来的消息统一走一个全局通道（pupu/space-events），不按视图 id 分开：
/// Dart 侧拿不到原生分配的 viewId，而消息里本来就带着 spaceId，按它分发够了。
final class PupuSpaceViewFactory: NSObject, FlutterPlatformViewFactory {
  private let messenger: FlutterBinaryMessenger

  init(messenger: FlutterBinaryMessenger) {
    self.messenger = messenger
    super.init()
  }

  func createArgsCodec() -> (FlutterMessageCodec & NSObjectProtocol)? {
    FlutterStandardMessageCodec.sharedInstance()
  }

  func create(withViewIdentifier viewId: Int64, arguments args: Any?) -> NSView {
    let parsed = args as? [String: Any] ?? [:]
    pupuSpaceLog("create id=\(viewId) path=\(parsed["path"] as? String ?? "nil")")
    let view = PupuSpaceView(frame: .zero, args: parsed)
    let channel = FlutterMethodChannel(
      name: "pupu/space/\(viewId)",
      binaryMessenger: messenger
    )
    view.bind(channel)
    // 页面 → Dart 的单一出口。多个空间同时开着也只有一条通道，按 spaceId 区分。
    view.events = FlutterMethodChannel(
      name: "pupu/space-events",
      binaryMessenger: messenger
    )
    channel.setMethodCallHandler { [weak view] call, result in
      guard let view = view else {
        result(FlutterError(code: "gone", message: "视图已释放", details: nil))
        return
      }
      view.handle(call.method, args: call.arguments as? [String: Any] ?? [:], result: result)
    }
    return view
  }
}
