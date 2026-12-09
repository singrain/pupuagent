import Cocoa
import FlutterMacOS
import WebKit

/// 空间（Spaces）的渲染视图。
///
/// 为什么自己写而不是用 webview_flutter：那个包不暴露 `WKURLSchemeHandler`，
/// 拿不到自定义 scheme，就没法让每个空间跑在自己的源上。源隔离是这个功能的
/// 安全底线——本地 HTML 能跑 JS，但绝不能碰到主应用。
final class PupuSpaceView: NSView {
  private let webView: WKWebView
  private var pendingMessages: [[String: Any]] = []

  init(frame: NSRect, args: [String: Any]) {
    let config = WKWebViewConfiguration()
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    // 允许页面自己存状态（localStorage/IndexedDB），但按空间隔离。
    config.websiteDataStore = .nonPersistent()

    let content = WKUserContentController()
    config.userContentController = content

    webView = WKWebView(frame: frame, configuration: config)
    super.init(frame: frame)
    webView.autoresizingMask = [.width, .height]
    addSubview(webView)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override func layout() {
    super.layout()
    webView.frame = bounds
  }

  /// 从 Dart 侧进来的调用。第一版只处理导航与桥消息回灌。
  func handle(_ method: String, args: [String: Any], result: @escaping FlutterResult) {
    switch method {
    case "load":
      guard let urlString = args["url"] as? String, let url = URL(string: urlString) else {
        result(FlutterError(code: "bad_url", message: "缺少合法 URL", details: nil))
        return
      }
      webView.load(URLRequest(url: url))
      result(nil)
    case "reload":
      webView.reload()
      result(nil)
    case "postToPage":
      // 宿主 → 页面。消息通过 window.postMessage 送到页面。
      guard let payload = args["payload"] as? String else {
        result(FlutterError(code: "bad_payload", message: "缺少 payload", details: nil))
        return
      }
      let js = "window.postMessage(\(payload), '*');"
      webView.evaluateJavaScript(js) { _, error in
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

/// PlatformView 工厂。id 用 "pupu/space"。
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
