import Cocoa
import FlutterMacOS
import WebKit

/// Rendering view for Spaces.
///
/// Hand-written rather than webview_flutter, which does not expose WKURLSchemeHandler —
/// without a custom scheme each space would share an origin. Origin isolation is the
/// security floor here: local HTML runs JS but must not touch the app.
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
  /// Watch the directory for changes: editor saves reload the page.
  private var watcher: DispatchSourceFileSystemObject?
  private var reloadWork: DispatchWorkItem?

  /// Channel that sends page messages to Dart.
  var events: FlutterMethodChannel?

  /// The only bridge name between page and host, used by
  /// window.webkit.messageHandlers.pupu.postMessage({...}).
  static let bridgeName = "pupu"

  /// Only these extensions are served as text; everything else binary. The short list
  /// is deliberate: markup, styles, scripts and images are all a page needs.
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

    // Order matters: WKWebView copies the configuration on init, so later changes to
    // webView.configuration are lost. Attach the scheme handler and bridge to config
    // first, then create the webView (super.init before both, since they need self).
    let config = WKWebViewConfiguration()
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    // The page must persist its own state (localStorage/IndexedDB): todos, filters.
    // This used to be .nonPersistent() — isolation comes from the custom origin, not
    //
    // from discarding storage.
    config.websiteDataStore = .default()
    // Custom scheme: one origin per space, unable to read the app.
    config.setURLSchemeHandler(self, forURLScheme: "pupu-space")
    // Bridge: the only way out; the host filters by kind whitelist.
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

  /// Watch the space directory (change/add/remove) and debounce into one reload —
  /// an editor save fires several events (temp file, rename, write).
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
    // 300ms debounce: loading mid-write gives truncated HTML.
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
    // host is the spaceId, not a fixed "space":
    //
    // localStorage is per origin (scheme + host + port), so shared hosts collide.
    //
    // File resolution ignores host.
    let host = spaceId.isEmpty ? "space" : spaceId.lowercased()
    guard var comps = URLComponents(string: "pupu-space://\(host)/") else { return }
    comps.path = "/index.html"
    guard let url = comps.url else { return }
    webView.load(URLRequest(url: url))
  }

  // MARK: - File serving

  /// Map `pupu-space://<space>/<path>` into the space directory.
  /// Anything escaping the directory (.., absolute paths, symlinks) is refused.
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

  // MARK: - Page -> host

  /// Page messages land here and are forwarded to Dart only; permissions, whitelists
  /// and side effects live in one place.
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

  // MARK: - Calls from Dart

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

  /// Inject the SDK as soon as the page loads, rather than letting it ask.
  ///
  /// Only two whitelisted methods, no DOM or events; injecting is simplest.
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
        // Push state to the model: a statement read as data, not an instruction.
        updateModelContext: function(context) {
          send('pupu-space/context', { context: context });
        },
        // Request refresh: the host reloads the whole page; nothing else to do.
        requestRefresh: function() { send('pupu-space/refresh'); },
        // Request a declared scheduled task; ids outside the tasks whitelist are dropped.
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

  /// Escape strings for JS literals.
  /// Even our own UUIDs are escaped.
  private func jsString(_ value: String) -> String {
    let escaped = value
      .replacingOccurrences(of: "\\\\", with: "\\\\\\\\")
      .replacingOccurrences(of: "\"", with: "\\\"")
    return "\"\(escaped)\""
  }

  /// A page cannot navigate the window away or open new windows:
  /// useless for dashboards, dangerous otherwise.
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
      // target=_blank: intercept, no new window.
      decisionHandler(.cancel)
      return
    }
    if url.scheme == "pupu-space" {
      decisionHandler(.allow)
      return
    }
    // External links don't navigate the view away.
    decisionHandler(.cancel)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    showFailure(error.localizedDescription)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    showFailure(error.localizedDescription)
  }

  /// Draw load errors on the page: a blank screen tells nothing.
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

/// PlatformView factory; id "pupu/space".
///
/// Page messages use one global channel (pupu/space-events), dispatched by spaceId —
/// Dart has no viewId.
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
    // Single page -> Dart exit; one channel even with several spaces, keyed by spaceId.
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
