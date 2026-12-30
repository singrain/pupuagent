import Cocoa
import CoreLocation
import FlutterMacOS
import WebKit

// Store decisions in the host, outside the page's origin and its storage exports.
struct SpacePermissions {
  let id: String
  let title: String
  let tasks: [String]
  private var key: String { "pupu.space.permissions." + id }
  private var choices: [String: String] {
    UserDefaults.standard.dictionary(forKey: key) as? [String: String] ?? [:]
  }
  private func rights(including name: String = "") -> [(String, String)] {
    let domainKey: (String) -> Bool = { $0.hasPrefix("network:") || $0.hasPrefix("embed:") }
    var names = Set(choices.keys.filter(domainKey))
    if domainKey(name) { names.insert(name) }
    let domains = names.sorted().map { key in
      let domain = String(key.split(separator: ":").last ?? "")
      return (key, key.hasPrefix("embed:") ? PupuNative.text("嵌入 {0}", [domain]) : PupuNative.text("访问 {0}", [domain]))
    }
    return [("external", PupuNative.text("打开外部链接")), ("copy", PupuNative.text("写入剪贴板")),
     ("camera", PupuNative.text("使用摄像头")), ("microphone", PupuNative.text("使用麦克风")),
     ("pickFiles", PupuNative.text("读取所选文件")), ("download", PupuNative.text("下载文件")), ("location", PupuNative.text("获取此设备的位置"))] + domains +
      tasks.map { ("task:" + $0, PupuNative.text("运行任务 {0}", [$0])) }
  }
  init(_ args: [String: Any]) {
    id = args["spaceId"] as? String ?? ""
    title = args["title"] as? String ?? id
    tasks = Array(Set(args["tasks"] as? [String] ?? [])).sorted()
  }
  func reset() {
    UserDefaults.standard.removeObject(forKey: key)
    PupuSpaceView.stopCapture(for: id)
  }
  func mode(_ name: String) -> String {
    choices[name] ?? (["external", "copy", "download"].contains(name) ? "allow" : "ask")
  }
  func manage(in window: NSWindow) {
    guard !id.isEmpty, window.attachedSheet == nil else { return }
    let alert = NSAlert()
    alert.messageText = PupuNative.text("空间权限")
    alert.informativeText = title
    let modes = ["ask", "allow", "block"]
    var fields = [String: NSPopUpButton]()
    let rows = rights()
    let height = CGFloat(rows.count * 36)
    let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 360, height: min(288, height)))
    scroll.hasVerticalScroller = true
    scroll.drawsBackground = false
    let list = NSView(frame: NSRect(x: 0, y: 0, width: 340, height: height))
    for (index, row) in rows.enumerated() {
      let y = height - CGFloat(index + 1) * 36
      let label = NSTextField(labelWithString: row.1)
      label.frame = NSRect(x: 0, y: y + 7, width: 192, height: 20)
      label.lineBreakMode = .byTruncatingMiddle
      label.toolTip = row.1
      let menu = NSPopUpButton(frame: NSRect(x: 194, y: y + 5, width: 146, height: 26))
      menu.addItems(withTitles: [PupuNative.text("每次询问"), PupuNative.text("始终允许"), PupuNative.text("拒绝")])
      menu.selectItem(at: modes.firstIndex(of: mode(row.0)) ?? 0)
      fields[row.0] = menu
      list.addSubview(label)
      list.addSubview(menu)
    }
    scroll.documentView = list
    list.scroll(NSPoint(x: 0, y: max(0, height - 288)))
    alert.accessoryView = scroll
    alert.addButton(withTitle: PupuNative.text("保存"))
    alert.addButton(withTitle: PupuNative.text("取消")).keyEquivalent = "\u{1b}"
    alert.addButton(withTitle: PupuNative.text("恢复默认权限"))
    alert.beginSheetModal(for: window) { response in
      if response == .alertFirstButtonReturn {
        PupuSpaceView.stopCapture(for: id)
        UserDefaults.standard.set(fields.mapValues { modes[$0.indexOfSelectedItem] }, forKey: key)
      } else if response == .alertThirdButtonReturn { reset() }
    }
  }

  func request(_ name: String, detail: String, in window: NSWindow,
               valid: @escaping () -> Bool, finish: @escaping (Bool) -> Void) {
    guard !id.isEmpty, window.attachedSheet == nil,
          let row = rights(including: name).first(where: { $0.0 == name }) else { finish(false); return }
    switch mode(name) {
    case "allow": finish(true)
    case "block":
      if !name.hasPrefix("network:") { PupuSpaceView.notifyDenial(for: id, in: window) }
      finish(false)
    default:
      let alert = NSAlert()
      alert.messageText = PupuNative.text("允许此空间执行以下操作吗？")
      alert.informativeText = [title, row.1, detail].filter { !$0.isEmpty }.joined(separator: "\n")
      alert.addButton(withTitle: PupuNative.text("仅允许这一次")).keyEquivalent = ""
      alert.addButton(withTitle: PupuNative.text("始终允许"))
      alert.addButton(withTitle: PupuNative.text("拒绝"))
      alert.beginSheetModal(for: window) { response in
        guard valid(), mode(name) == "ask" else { finish(false); return }
        if response == .alertSecondButtonReturn || response == .alertThirdButtonReturn {
          var next = choices
          next[name] = response == .alertSecondButtonReturn ? "allow" : "block"
          UserDefaults.standard.set(next, forKey: key)
        }
        finish(response == .alertFirstButtonReturn || response == .alertSecondButtonReturn)
      }
    }
  }
}

// A single fix per grant. No background tracking or forwarding to the model.
private final class SpaceLocation: NSObject, CLLocationManagerDelegate {
  private let manager = CLLocationManager()
  private var reply: (([String: Any]) -> Void)?
  func start(_ completion: @escaping ([String: Any]) -> Void) {
    reply = completion
    manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    manager.delegate = self
    if manager.authorizationStatus == .notDetermined { manager.requestWhenInUseAuthorization() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in self?.finish(["error": 3]) }
  }
  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    switch manager.authorizationStatus {
    case .authorizedAlways, .authorizedWhenInUse: manager.requestLocation()
    case .notDetermined: break
    default: finish(["error": 1])
    }
  }
  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    guard let point = locations.last, point.horizontalAccuracy >= 0 else { finish(["error": 2]); return }
    finish(["coords": ["latitude": point.coordinate.latitude, "longitude": point.coordinate.longitude,
                       "accuracy": point.horizontalAccuracy], "timestamp": point.timestamp.timeIntervalSince1970 * 1000])
  }
  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    finish(["error": (error as? CLError)?.code == .denied ? 1 : 2])
  }
  func cancel() {
    manager.delegate = nil
    manager.stopUpdatingLocation()
    reply = nil
  }
  private func finish(_ value: [String: Any]) {
    let completion = reply
    cancel()
    completion?(value)
  }
}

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
      $0.webView.cameraCaptureState == .none && $0.webView.microphoneCaptureState == .none &&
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
  private var locationRequest: SpaceLocation?
  private let permissions: SpacePermissions
  private var documentVersion = 0
  private let actionKey = UUID().uuidString
  private let back = NSButton()
  private let stopButton = NSButton()
  private let permissionsButton = NSButton()
  private let reloadButton = NSButton()
  private let failure = NSTextField(wrappingLabelWithString: "")
  private let permissionNotice = NSButton()
  private var dismissNotice: DispatchWorkItem?
  private var mediaObservers: [NSKeyValueObservation] = []
  private var spaceHost: String { spaceId.isEmpty ? "space" : spaceId.lowercased() }
  private let spaceId: String
  private let rootURL: URL
  private let webEntryURL: URL?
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

  init(frame: NSRect, args: [String: Any], detached: Bool = false) {
    permissions = SpacePermissions(args)
    spaceId = args["spaceId"] as? String ?? ""
    let path = args["path"] as? String ?? ""
    let webRaw = args["webURL"] as? String ?? ""
    let candidate = URL(string: webRaw)
    let localWeb: URL? = {
      guard let url = candidate, url.scheme == "http", url.host == "127.0.0.1",
            let port = url.port, port > 0, port <= 65535, url.user == nil,
            url.password == nil, url.path == "/boards" else { return nil }
      return url
    }()
    webEntryURL = localWeb
    rootURL = URL(fileURLWithPath: localWeb == nil ? path : "", isDirectory: true)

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

    if webEntryURL == nil,
       let url = Bundle.main.resourceURL?.appendingPathComponent("pupu-harness/remote/remote-web/space-actions.js"),
       let actions = try? String(contentsOf: url, encoding: .utf8) {
      // Ordinary page messages cannot mint privileged actions. Bind the native
      // sender before any space script runs and keep its key in the closure.
      let metadata: [String: Any] = ["spaceId": spaceId, "tasks": permissions.tasks,
        "persistent": true, "context": true, "location": true]
      let encoded = (try? JSONSerialization.data(withJSONObject: metadata)) ?? Data()
      let script = """
      (() => {
        const handler = window.webkit.messageHandlers.pupu;
        const post = handler.postMessage.bind(handler);
        const install = \(actions);
        const sdk = JSON.parse(atob('\(encoded.base64EncodedString())'));
        sdk.media = !!navigator.mediaDevices?.getUserMedia;
        install(action => post({key:'\(actionKey)',action}),new URL(location.href),
          url => location.assign(url.href),null,
          done => window.addEventListener('pupu-copy-result', e => done(e.detail.id,e.detail.ok)),
          receive => window.addEventListener('pupu-read-result', e => receive(e.detail)), null, sdk);
      })();
      """
      config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    webView = WKWebView(frame: frame, configuration: config)
    webView.autoresizingMask = [.width, .height]
    webView.navigationDelegate = self
    webView.uiDelegate = self
    addSubview(webView)
    back.title = PupuNative.text("返回")
    back.image = NSImage(systemSymbolName: "chevron.left", accessibilityDescription: nil)
    back.imagePosition = .imageLeading
    back.bezelStyle = .inline
    back.target = self
    back.action = #selector(previousPage)
    back.isHidden = true
    addSubview(back)
    stopButton.title = PupuNative.text("停止采集")
    stopButton.target = self
    stopButton.action = #selector(stopCapture)
    stopButton.isHidden = true
    addSubview(stopButton)
    permissionsButton.title = PupuNative.text("空间权限")
    permissionsButton.action = #selector(managePermissions)
    reloadButton.title = PupuNative.text("重新加载页面")
    reloadButton.action = #selector(reloadDocument)
    for button in [permissionsButton, reloadButton] {
      button.target = self
      button.bezelStyle = .inline
      button.isHidden = !detached
      addSubview(button)
    }
    permissionsButton.isHidden = !detached || webEntryURL != nil
    failure.textColor = .secondaryLabelColor
    failure.alignment = .center
    failure.isHidden = true
    addSubview(failure)
    permissionNotice.title = PupuNative.text("已在空间权限中拒绝")
    permissionNotice.target = self
    permissionNotice.action = #selector(managePermissions)
    permissionNotice.isHidden = true
    addSubview(permissionNotice)
    mediaObservers = [\WKWebView.cameraCaptureState, \WKWebView.microphoneCaptureState].map { path in
      webView.observe(path, options: [.new]) { [weak self] view, _ in
        guard let self else { return }
        let capturing = view.cameraCaptureState != .none || view.microphoneCaptureState != .none
        if capturing && (self.window?.isVisible != true || self.isHiddenOrHasHiddenAncestor) {
          self.stopCapture()
          return
        }
        self.stopButton.isHidden = !capturing
        self.needsLayout = true
      }
    }

    Self.openViews.add(self)
    if webEntryURL == nil { startWatching() }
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
      self?.reloadDocument()
    }
    reloadWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: work)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override func layout() {
    super.layout()
    let height: CGFloat = back.isHidden && stopButton.isHidden && reloadButton.isHidden ? 0 : 32
    let width = max(96, stopButton.fittingSize.width + 12)
    stopButton.frame = NSRect(x: bounds.width - width - 8, y: bounds.height - 28, width: width, height: 24)
    webView.frame = NSRect(x: 0, y: 0, width: bounds.width, height: max(0, bounds.height - height))
    var edge = stopButton.isHidden ? bounds.width - 8 : stopButton.frame.minX - 8
    for button in [reloadButton, permissionsButton] where !button.isHidden {
      let w = min(button.fittingSize.width + 12, max(42, (edge - 80) / (button === reloadButton ? 2 : 1)))
      edge -= w
      button.frame = NSRect(x: edge, y: bounds.height - 28, width: w, height: 24)
      edge -= 6
    }
    failure.frame = NSRect(x: 16, y: max(0, bounds.midY - 45), width: max(0, bounds.width - 32), height: 90)
    let noticeWidth = min(max(0, bounds.width - 20), permissionNotice.fittingSize.width + 28)
    permissionNotice.frame = NSRect(x: bounds.midX - noticeWidth / 2, y: 18, width: noticeWidth, height: 32)
    back.frame = NSRect(x: 8, y: bounds.height - 28, width: max(68, back.fittingSize.width + 12), height: 24)
  }

  static func reload(_ id: String) {
    for view in openViews.allObjects where view.spaceId == id && view.window != nil {
      view.reloadDocument()
    }
  }

  /// Built-in Shared space follows the client's appearance without reloading its page.
  static func setTheme(_ mode: String) {
    guard ["light", "dark", "system"].contains(mode) else { return }
    for view in openViews.allObjects where view.webEntryURL != nil {
      view.webView.evaluateJavaScript("""
        window.dispatchEvent(new CustomEvent('pupu-theme',{detail:'\(mode)'}));
        if (window.pupuSharedTheme) window.pupuSharedTheme.apply('\(mode)');
      """)
    }
  }

  static func notifyDenial(for id: String, in window: NSWindow) {
    guard let view = openViews.allObjects.first(where: { $0.spaceId == id && $0.window === window }) else { return }
    view.dismissNotice?.cancel()
    view.permissionNotice.isHidden = false
    let dismiss = DispatchWorkItem { [weak view] in view?.permissionNotice.isHidden = true }
    view.dismissNotice = dismiss
    DispatchQueue.main.asyncAfter(deadline: .now() + 4, execute: dismiss)
  }

  @objc private func managePermissions() {
    permissionNotice.isHidden = true
    if let window { permissions.manage(in: window) }
  }

  @objc private func reloadDocument() {
    if !failure.isHidden || webView.url == nil { loadEntry() }
    else { webView.reload() }
  }

  @objc private func previousPage() {
    if webView.canGoBack { webView.goBack() }
    else { loadEntry() }
  }

  private func loadEntry() {
    // Built-in Shared space: load the loopback page directly so its same-origin
    // fetch('/api/boards') talks to the local harness, without browser handoff.
    if let webEntryURL {
      webView.load(URLRequest(url: webEntryURL))
      return
    }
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
    let root = rootURL.standardizedFileURL.resolvingSymlinksInPath().path
    let resolved = candidate.resolvingSymlinksInPath()
    guard resolved.path.hasPrefix(root + "/"), resolved.path == root + "/" + trimmed,
          let info = try? FileManager.default.attributesOfItem(atPath: resolved.path),
          info[.type] as? FileAttributeType == .typeRegular,
          (info[.referenceCount] as? NSNumber)?.intValue == 1 else { return nil }
    return resolved
  }

  func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
    guard let url = urlSchemeTask.request.url, url.host == spaceHost, let fileURL = resolve(url.path) else {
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
      "Content-Security-Policy": "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: data:; style-src 'self' 'unsafe-inline' blob: data:; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'self'",
      "X-DNS-Prefetch-Control": "off",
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

  private func readResult(_ id: Int, _ result: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: ["id": id, "result": result]),
          let json = String(data: data, encoding: .utf8) else { return }
    webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('pupu-read-result',{detail:\(json)}))")
  }

  private var approvedMedia = Set<String>()
  private var mediaDeadline = Date.distantPast
  private var captureVersion = 0

  private func authorizeMedia(_ action: [String: Any]) {
    guard let id = action["id"] as? Int else { return }
    guard let window, window.isKeyWindow, !isHiddenOrHasHiddenAncestor else { readResult(id, ["error": 1]); return }
    let rights = ["camera", "microphone"].filter { action[$0] as? Bool == true }
    guard !rights.isEmpty else { readResult(id, ["error": 1]); return }
    let page = documentVersion
    let version = captureVersion
    let valid = { [weak self, weak window] in
      guard let self, let window else { return false }
      return self.captureVersion == version && window.isVisible && self.window === window &&
        !self.isHiddenOrHasHiddenAncestor
    }
    func authorize(_ index: Int) {
      guard self.documentVersion == page else { return }
      guard valid() else { self.readResult(id, ["error": 1]); return }
      if index == rights.count {
        self.approvedMedia = Set(rights)
        self.mediaDeadline = Date().addingTimeInterval(10)
        self.readResult(id, ["ok": true])
        return
      }
      self.permissions.request(rights[index], detail: PupuNative.text("仅在当前空间使用，离开时停止。"),
                               in: window, valid: valid) { allowed in
        guard self.documentVersion == page else { return }
        guard allowed else { self.readResult(id, ["error": 1]); return }
        DispatchQueue.main.async { authorize(index + 1) }
      }
    }
    authorize(0)
  }

  static func stopCapture(for id: String) {
    for view in openViews.allObjects where view.spaceId == id { view.stopCapture() }
  }

  @objc private func stopCapture() {
    guard webView != nil else { return }
    captureVersion += 1
    approvedMedia.removeAll()
    webView.setCameraCaptureState(.none, completionHandler: nil)
    webView.setMicrophoneCaptureState(.none, completionHandler: nil)
    webView.evaluateJavaScript("window.dispatchEvent(new Event('pupu-stop-media'))")
  }

  @objc private func visibilityChanged() {
    if window?.occlusionState.contains(.visible) != true { stopCapture() }
  }

  override func viewDidHide() {
    super.viewDidHide()
    stopCapture()
  }

  override func viewWillMove(toWindow newWindow: NSWindow?) {
    super.viewWillMove(toWindow: newWindow)
    let center = NotificationCenter.default
    if let window {
      center.removeObserver(self, name: NSWindow.willCloseNotification, object: window)
      center.removeObserver(self, name: NSWindow.didChangeOcclusionStateNotification, object: window)
      stopCapture()
    }
    if let newWindow {
      center.addObserver(self, selector: #selector(stopCapture), name: NSWindow.willCloseNotification, object: newWindow)
      center.addObserver(self, selector: #selector(visibilityChanged), name: NSWindow.didChangeOcclusionStateNotification, object: newWindow)
    }
  }

  private func spaceRead(_ action: [String: Any], type: String) {
    guard let id = action["id"] as? Int else { return }
    guard let window, window.isKeyWindow, !isHiddenOrHasHiddenAncestor else {
      readResult(id, ["error": 1]); return
    }
    let location = type == "location"
    let raw = action["url"] as? String ?? ""
    let domain = URL(string: raw)?.host?.lowercased() ?? ""
    guard location || (raw.utf8.count <= 4096 && raw.hasPrefix("https://") &&
      domain.range(of: #"^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$"#, options: .regularExpression) != nil)
    else { readResult(id, ["error": 1]); return }
    let name = location ? "location" : (type == "embed" ? "embed:" : "network:") + domain
    let detail = location ? PupuNative.text("使用当前设备的位置，需要系统授权。") :
      PupuNative.text("由 Pupu 所在设备向此域名发送只读请求。")
    let version = documentVersion
    let valid = { [weak self, weak window] in
      guard let self, let window else { return false }
      return self.documentVersion == version && self.window === window &&
        window.isVisible && !self.isHiddenOrHasHiddenAncestor
    }
    permissions.request(name, detail: detail, in: window, valid: valid) { [weak self] allowed in
      guard let self, self.documentVersion == version else { return }
      guard allowed, valid() else { self.readResult(id, ["error": 1]); return }
      let mode = self.permissions.mode(name)
      let complete: ([String: Any]) -> Void = { [weak self] result in
        guard let self, self.documentVersion == version else { return }
        self.readResult(id, valid() && self.permissions.mode(name) == mode ? result : ["error": 1])
      }
      if location {
        self.locationRequest = SpaceLocation()
        self.locationRequest?.start(complete)
      } else if let events = self.events {
        events.invokeMethod("spaceResource", arguments: ["spaceId": self.spaceId, "url": raw,
          "domain": domain, "embed": type == "embed", "imageOnly": action["imageOnly"] as? Bool ?? false]) { result in
          complete(result as? [String: Any] ?? ["error": 2])
        }
      } else { complete(["error": 2]) }
    }
  }

  private func spaceAction(_ action: [String: Any]) {
    guard let window, window.isKeyWindow, !isHiddenOrHasHiddenAncestor,
          let type = action["type"] as? String else { return }
    if type == "refresh" { reloadDocument(); return }
    let name = type == "task" ? "task:" + (action["taskId"] as? String ?? "") :
      (type == "file" ? "download" : type)
    let detail = type == "external" ? URL(string: action["url"] as? String ?? "")?.host :
      action["name"] as? String
    let version = documentVersion
    let valid = { [weak self, weak window] in
      guard let self, let window else { return false }
      return self.documentVersion == version && self.window === window && window.isVisible &&
        !self.isHiddenOrHasHiddenAncestor
    }
    permissions.request(name, detail: detail ?? "", in: window, valid: valid) { [weak self] allowed in
      guard let self, valid() else { return }
      if allowed { self.performSpaceAction(action, type: type, window: window) }
      else if type == "copy", let id = action["id"] as? Int {
        self.webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('pupu-copy-result',{detail:{id:\(id),ok:false}}))")
      }
    }
  }

  private func performSpaceAction(_ action: [String: Any], type: String, window: NSWindow) {
    switch type {
    case "task":
      guard let id = action["taskId"] as? String, permissions.tasks.contains(id) else { return }
      events?.invokeMethod("spaceMessage", arguments: [
        "spaceId": spaceId, "payload": ["kind": "pupu-space/run_task", "taskId": id]
      ])
    case "external":
      guard let raw = action["url"] as? String, raw.count <= 8192,
            let url = URL(string: raw), ["http", "https"].contains(url.scheme ?? ""),
            url.host != nil, url.user == nil, url.password == nil else { return }
      if !NSWorkspace.shared.open(url) { NSSound.beep() }
    case "copy":
      guard let text = action["text"] as? String, text.utf16.count <= 1048576,
            let id = action["id"] as? Int else { return }
      NSPasteboard.general.clearContents()
      let ok = NSPasteboard.general.setString(text, forType: .string)
      webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('pupu-copy-result',{detail:{id:\(id),ok:\(ok)}}))")
    case "download", "file":
      guard window.attachedSheet == nil, let name = action["name"] as? String,
            !name.isEmpty, name.count <= 160, !name.hasPrefix("."),
            !name.contains("/"), !name.contains(":") else { return }
      let bytes: Data?
      if type == "file", let raw = action["url"] as? String, let url = URL(string: raw),
         url.scheme == "pupu-space", url.host == spaceHost, let file = resolve(url.path),
         let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 16777216 {
        bytes = try? Data(contentsOf: file)
      } else if let encoded = action["base64"] as? String, encoded.utf8.count <= 22369624 {
        bytes = Data(base64Encoded: encoded)
      } else { bytes = nil }
      guard let data = bytes, data.count <= 16777216 else { NSSound.beep(); return }
      let panel = NSSavePanel()
      panel.nameFieldStringValue = name
      panel.beginSheetModal(for: window) { response in
        guard response == .OK, let url = panel.url else { return }
        do { try data.write(to: url, options: .atomic) }
        catch { NSApp.presentError(error) }
      }
    default: NSSound.beep()
    }
  }

  /// Only the document-start adapter may request host actions. Ordinary SDK
  /// messages still pass through the Dart whitelist.
  func userContentController(
    _ userContentController: WKUserContentController,
    didReceive message: WKScriptMessage
  ) {
    guard message.name == PupuSpaceView.bridgeName, message.frameInfo.isMainFrame,
          message.frameInfo.request.url?.scheme == "pupu-space",
          message.frameInfo.request.url?.host == spaceHost else { return }
    if let body = message.body as? [String: Any], body["key"] as? String == actionKey,
       let action = body["action"] as? [String: Any] {
      if action["type"] as? String == "context", let state = action["state"] as? [String: Any] {
        events?.invokeMethod("spaceMessage", arguments: [
          "spaceId": spaceId, "payload": ["kind": "pupu-space/context", "context": state]
        ])
        return
      }
      if action["type"] as? String == "media" { authorizeMedia(action); return }
      if let type = action["type"] as? String, type == "network" || type == "location" || type == "embed" {
        spaceRead(action, type: type)
        return
      }
      spaceAction(action)
      return
    }
    guard let body = message.body as? [String: Any], body["kind"] as? String == "pupu-space/ping" else { return }
    events?.invokeMethod("spaceMessage", arguments: [
      "spaceId": spaceId,
      "payload": body,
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

extension PupuSpaceView: WKUIDelegate {
  private func visible(_ frame: WKFrameInfo) -> Bool {
    frame.isMainFrame && frame.request.url?.scheme == "pupu-space" &&
      frame.request.url?.host == spaceHost && window?.isVisible == true && !isHiddenOrHasHiddenAncestor
  }

  func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
               initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
               decisionHandler: @escaping (WKPermissionDecision) -> Void) {
    let rights: Set<String>
    switch type {
    case .camera: rights = ["camera"]
    case .microphone: rights = ["microphone"]
    case .cameraAndMicrophone: rights = ["camera", "microphone"]
    @unknown default: decisionHandler(.deny); return
    }
    // Origin approval is only for the call cleared by the document-start adapter.
    guard visible(frame), origin.host == spaceHost, rights == approvedMedia,
          Date() < mediaDeadline else { decisionHandler(.deny); return }
    approvedMedia.removeAll()
    decisionHandler(.grant)
  }

  func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    guard let window, visible(frame), window.isKeyWindow, !parameters.allowsDirectories else {
      completionHandler(nil); return
    }
    let version = documentVersion
    let valid = { [weak self] in self?.documentVersion == version && self?.visible(frame) == true }
    permissions.request("pickFiles", detail: PupuNative.text("每次都由你选择文件。"), in: window, valid: valid) { allowed in
      guard allowed, valid() else { completionHandler(nil); return }
      let picker = NSOpenPanel()
      picker.canChooseDirectories = false
      picker.canChooseFiles = true
      picker.allowsMultipleSelection = parameters.allowsMultipleSelection
      picker.beginSheetModal(for: window) { response in
        guard response == .OK, valid(), self.permissions.mode("pickFiles") != "block",
              picker.urls.allSatisfy({ (try? $0.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true })
        else { completionHandler(nil); return }
        completionHandler(picker.urls)
      }
    }
  }
}

extension PupuSpaceView: WKNavigationDelegate {
  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    stopCapture()
    locationRequest?.cancel()
    documentVersion += 1
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    failure.isHidden = true
    webView.isHidden = false
    back.isHidden = !webView.canGoBack
    needsLayout = true
  }

  /// Shared boards render links directly. Other spaces use the injected gesture adapter.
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
      if webEntryURL != nil, navigationAction.sourceFrame.isMainFrame,
         navigationAction.navigationType == .linkActivated,
         ["https", "http"].contains(url.scheme ?? ""), url.host != nil,
         url.user == nil, url.password == nil {
        spaceAction(["type": "external", "url": url.absoluteString])
      }
      decisionHandler(.cancel)
      return
    }
    if navigationAction.targetFrame?.isMainFrame == false {
      decisionHandler(["about:srcdoc", "about:blank"].contains(url.absoluteString) ? .allow : .cancel)
      return
    }
    if let entry = webEntryURL {
      if url.scheme == "http", url.host == entry.host, url.port == entry.port {
        decisionHandler(.allow)
      } else {
        decisionHandler(.cancel)
      }
      return
    }
    if url.scheme == "pupu-space", url.host == spaceHost {
      decisionHandler(.allow)
      return
    }
    // External links don't navigate the view away.
    decisionHandler(.cancel)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    if (error as NSError).code != NSURLErrorCancelled { showFailure(error.localizedDescription) }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    if (error as NSError).code != NSURLErrorCancelled { showFailure(error.localizedDescription) }
  }

  // Keep failures outside the page, so retry never reloads an error document.
  private func showFailure(_ reason: String) {
    stopCapture()
    webView.isHidden = true
    failure.stringValue = PupuNative.text("这个空间没能打开") + "\n" + reason
    failure.isHidden = false
    needsLayout = true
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
  private var change: [String: Any] = [:]

  func read(id: String, keys: [String], previous: [[String]]? = nil, storage: [[String]]? = nil, store: WKWebsiteDataStore = .default(),
            completion: @escaping (Any?) -> Void) {
    guard UUID(uuidString: id) != nil, !keys.isEmpty, keys.count <= 32,
          keys.allSatisfy({ $0.utf8.count <= 512 }),
          let url = URL(string: "pupu-space://\(id.lowercased())/index.html")
    else { completion(nil); return }
    self.completion = completion
    self.keys = keys
    if let storage, let previous {
      guard (storage + previous).allSatisfy({ $0.count == 2 && keys.contains($0[0]) }) else {
        finish(nil)
        return
      }
      change = ["previous": previous, "storage": storage]
    }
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
      if (!change.storage) return values;
      // Compare inside WebKit so a local edit during the native round trip wins.
      if (JSON.stringify(values) !== JSON.stringify(change.previous)) return false;
      function replace(pairs) {
        const map = new Map(pairs);
        for (const k of keys) if (!map.has(k)) localStorage.removeItem(k);
        for (const [k,v] of map) localStorage.setItem(k,v);
      }
      try { replace(change.storage); return true; }
      catch { replace(values); return false; }
      """, arguments: ["keys": keys, "change": change], in: nil, in: .defaultClient) { [weak self] response in
        self?.finish(try? response.get())
      }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(nil) }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(nil) }
}
