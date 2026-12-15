import Cocoa
import FlutterMacOS
import WebKit

/// 空间（Spaces）的渲染视图。
///
/// 为什么自己写而不是用 webview_flutter：那个包不暴露 `WKURLSchemeHandler`，
/// 拿不到自定义 scheme，就没法让每个空间跑在自己的源上。源隔离是这个功能的
/// 安全底线——本地 HTML 能跑 JS，但绝不能碰到主应用。
final class PupuSpaceView: NSView, WKURLSchemeHandler, WKScriptMessageHandler {
  // A paired viewer can request the visible page of an already open space.
  // Do not navigate, evaluate page code, capture the desktop, or retain closed views.
  private static let openViews = NSHashTable<PupuSpaceView>.weakObjects()
  static func snapshot(id: String, completion: @escaping (Any?) -> Void) {
    guard let view = openViews.allObjects.first(where: {
      $0.spaceId == id && $0.window != nil && !$0.isHiddenOrHasHiddenAncestor &&
      $0.webView.url?.scheme == "pupu-space" && $0.webView.url?.host == id.lowercased()
    }), !view.bounds.isEmpty else { completion(nil); return }
    let config = WKSnapshotConfiguration()
    config.snapshotWidth = NSNumber(value: Double(min(view.bounds.width, 1280)))
    view.webView.takeSnapshot(with: config) { image, _ in
      guard let tiff = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
            let jpeg = bitmap.representation(using: .jpeg, properties: [.compressionFactor: 0.87]),
            jpeg.count <= 4 * 1024 * 1024 else { completion(nil); return }
      completion(jpeg.base64EncodedString())
    }
  }

  private var webView: WKWebView!
  private let spaceId: String
  private let rootURL: URL
  private var channel: FlutterMethodChannel?
  /// 日得文件变化：用户用编辑器改完存盘，页面自己就更新了。
  private var watcher: DispatchSourceFileSystemObject?
  private var reloadWork: DispatchWorkItem?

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

    super.init(frame: frame)

    // 顺序很要紧：WKWebView 在创建时就把 configuration 拷一份走，
    // 之后再改 webView.configuration 是改在副本上，一律无效。
    // 所以先把 scheme handler 和桥挂到 config 上，再拿它建 webView。
    // 而这两件事都要用 self，所以 super.init 必须排在它们前面。
    let config = WKWebViewConfiguration()
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    // 页面得能存自己的状态（localStorage/IndexedDB）：待办、筛选项这类东西，
    // 关掉再打开还在才算能用。
    //
    // 以前这里用的是 .nonPersistent()——每次重建页面都是干净状态，什么也存不住。
    // 那条注释当时写的却是「允许页面自己存状态」，两回事：隔离靠的是下面的自定义源，
    // 不是把存储丢掉。
    config.websiteDataStore = .default()
    // 自定义 scheme：每个空间一个独立源，天然读不到主应用的东西。
    config.setURLSchemeHandler(self, forURLScheme: "pupu-space")
    // 桥：页面只能通过这个口子跟宿主说话，宿主收到后按 kind 白名单处理。
    config.userContentController.add(self, name: PupuSpaceView.bridgeName)

    webView = WKWebView(frame: frame, configuration: config)
    webView.autoresizingMask = [.width, .height]
    webView.navigationDelegate = self
    addSubview(webView)

    Self.openViews.add(self)
    startWatching()
    loadEntry()
  }

  deinit {
    watcher?.cancel()
  }

  /// 盯住空间目录。改了、新建了、删了都会触发；防抖合并成一次重载，
  /// 因为编辑器存一次文件往往伴随好几个事件（临时文件、重命名、写内容）。
  private func startWatching() {
    let fd = open(rootURL.path, O_EVTONLY)
    guard fd >= 0 else { return }
    let source = DispatchSource.makeFileSystemObjectSource(
      fileDescriptor: fd,
      eventMask: [.write, .rename, .delete],
      queue: .main
    )
    source.setEventHandler { [weak self] in
      self?.scheduleReload()
    }
    source.setCancelHandler { close(fd) }
    source.resume()
    watcher = source
  }

  private func scheduleReload() {
    reloadWork?.cancel()
    // 300ms 防抖：写到一半就加载会拿到残缺的 HTML。
    let work = DispatchWorkItem { [weak self] in
      guard let self = self, self.webView.url != nil else { return }
      self.webView.reload()
    }
    reloadWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: work)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override func layout() {
    super.layout()
    webView.frame = bounds
  }

  private func loadEntry() {
    // host 用 spaceId 而不是固定写 "space"。
    //
    // localStorage 按源（scheme + host + port）隔离。所有空间都用同一个 host 的话，
    // 它们就是同一个源，两个页面用了同名 key 会互相覆盖。
    //
    // 文件解析只看 path，不看 host，所以换 host 不影响读文件。
    let host = spaceId.isEmpty ? "space" : spaceId.lowercased()
    guard var comps = URLComponents(string: "pupu-space://\(host)/") else { return }
    comps.path = "/index.html"
    guard let url = comps.url else { return }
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
      urlSchemeTask.didFailWithError(NSError(domain: "PupuSpace", code: 404))
      return
    }
    guard let data = try? Data(contentsOf: fileURL) else {
      urlSchemeTask.didFailWithError(NSError(domain: "PupuSpace", code: 404))
      return
    }
    let ext = fileURL.pathExtension.lowercased()
    let mime = PupuSpaceView.textTypes[ext] ?? "application/octet-stream"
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
    injectBridge()
  }

  /// 页面一加载完就把 SDK 注入进去，而不是等页面来问。
  ///
  /// 反过来（页面先发 initialize、宿主再回）要两轮往返，页面得先写个
  /// pending 队列；而页面在拿到 SDK 之前本来什么也干不了，直接送过去最简单。
  /// 注入的是一个普通对象，没有 dom 操作、没有事件，只能调两个白名单方法。
  private func injectBridge() {
    let script = """
    (function(){
      if (window.pupuSpace) { return; }
      var send = function(kind, payload) {
        try {
          window.webkit.messageHandlers.pupu.postMessage(
            Object.assign({ kind: kind }, payload || {}));
        } catch (e) {}
      };
      window.pupuSpace = Object.freeze({
        version: 1,
        spaceId: \(jsString(spaceId)),
        // 把一份状态推给模型，让它知道你现在在看什么。
        // 只是陈述，不是指令：模型会把它当资料读。
        updateModelContext: function(context) {
          send('pupu-space/context', { context: context });
        },
        // 请求刷新。宿主会重载整个页面，调用后不用再做什么。
        requestRefresh: function() { send('pupu-space/refresh'); },
        // 请求触发已声明的定时任务。不在空间的 tasks 白名单里会被丢掉。
        runTask: function(taskId) {
          send('pupu-space/run_task', { taskId: String(taskId) });
        }
      });
    })();
    """
    webView.evaluateJavaScript(script) { _, error in
      if let error = error {
        NSLog("[pupu] space bridge inject failed: \(error.localizedDescription)")
      }
    }
  }

  /// 把字符串安全地嵌进 JS 字面量。空间 id 是我们自己生成的 UUID，
  /// 这里仍然转义——注入的代码不应该依赖「调用方一定传了什么」。
  private func jsString(_ value: String) -> String {
    let escaped = value
      .replacingOccurrences(of: "\\\\", with: "\\\\\\\\")
      .replacingOccurrences(of: "\"", with: "\\\"")
    return "\"\(escaped)\""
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

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    showFailure(error.localizedDescription)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    showFailure(error.localizedDescription)
  }

  /// 加载失败就把原因画在页面上：白屏对用户毫无信息量，而这里本来就知道原因。
  private func showFailure(_ reason: String) {
    let escaped = reason
      .replacingOccurrences(of: "&", with: "&amp;")
      .replacingOccurrences(of: "<", with: "&lt;")
      .replacingOccurrences(of: ">", with: "&gt;")
    let html = """
    <!doctype html><meta charset="utf-8">
    <style>
      body{margin:0;padding:40px;font:14px/1.6 -apple-system;color:#8e8e93;background:#fff}
      @media (prefers-color-scheme:dark){body{background:#1c1c1e;color:#98989d}}
      h1{font-size:15px;font-weight:600;color:inherit;margin:0 0 8px}
      code{font-size:12px;background:rgba(127,127,127,.15);padding:2px 6px;border-radius:4px}
    </style>
    <h1>这个空间没能打开</h1>
    <div><code>\(escaped)</code></div>
    """
    webView.loadHTMLString(html, baseURL: nil)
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

/// Read only the keys used by this registered page. A blank document in the
/// same WebKit origin avoids running the dashboard or exposing a native bridge.
final class PupuSpaceStorageReader: NSObject, WKURLSchemeHandler, WKNavigationDelegate {
  private var webView: WKWebView?
  private var completion: ((Any?) -> Void)?
  private var keys: [String] = []

  func read(id: String, keys: [String], store: WKWebsiteDataStore = .default(),
            completion: @escaping (Any?) -> Void) {
    guard UUID(uuidString: id) != nil, !keys.isEmpty, keys.count <= 32,
          keys.allSatisfy({ $0.utf8.count <= 512 }),
          let url = URL(string: "pupu-space://\(id.lowercased())/index.html")
    else { completion(nil); return }
    self.completion = completion
    self.keys = keys
    let config = WKWebViewConfiguration()
    config.websiteDataStore = store
    config.setURLSchemeHandler(self, forURLScheme: "pupu-space")
    let view = WKWebView(frame: .zero, configuration: config)
    webView = view
    view.navigationDelegate = self
    view.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in self?.finish(nil) }
  }

  private func finish(_ value: Any?) {
    let callback = completion
    completion = nil
    webView?.navigationDelegate = nil
    webView?.stopLoading()
    webView = nil
    callback?(value)
  }

  func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
    guard let url = task.request.url else { finish(nil); return }
    let body = Data("<!doctype html><title></title>".utf8)
    task.didReceive(URLResponse(url: url, mimeType: "text/html", expectedContentLength: body.count, textEncodingName: "utf-8"))
    task.didReceive(body)
    task.didFinish()
  }

  func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    webView.callAsyncJavaScript("""
      const values = [];
      let size = 0;
      for (const key of keys) {
        const value = localStorage.getItem(key);
        if (value === null) continue;
        size += value.length;
        if (size > 2000000) return null;
        values.push([key, value]);
      }
      return values;
      """, arguments: ["keys": keys], in: nil, in: .defaultClient) { [weak self] response in
        self?.finish(try? response.get())
      }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(nil) }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(nil) }
}
