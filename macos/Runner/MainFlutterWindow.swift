import Cocoa
import CryptoKit
import FlutterMacOS
import PDFKit
import Security
import Speech
import AVFoundation

enum PupuDesktopGeometry {
  static func bodyRect(origin: NSPoint, windowHeight: CGFloat, pet: NSRect) -> NSRect {
    NSRect(x: origin.x + pet.minX, y: origin.y + windowHeight - pet.maxY,
           width: pet.width, height: pet.height)
  }

  static func dragOrigin(_ proposed: NSPoint, windowHeight: CGFloat, pet: NSRect, screen: NSRect) -> NSPoint {
    let body = bodyRect(origin: proposed, windowHeight: windowHeight, pet: pet)
    // Horizontal edges permit a peek; vertical placement keeps the whole head accessible.
    return NSPoint(x: proposed.x + min(max(body.midX, screen.minX), screen.maxX) - body.midX,
                   y: proposed.y + min(max(body.minY, screen.minY), screen.maxY - body.height) - body.minY)
  }

  static func snapOrigin(_ origin: NSPoint, windowHeight: CGFloat, pet: NSRect, screen: NSRect) -> NSPoint? {
    let body = bodyRect(origin: origin, windowHeight: windowHeight, pet: pet)
    let left = max(0, body.minX - screen.minX)
    let right = max(0, screen.maxX - body.maxX)
    guard min(left, right) <= 16 else { return nil }
    let edge = left <= right ? screen.minX : screen.maxX
    return NSPoint(x: origin.x + edge - body.midX, y: origin.y)
  }

  static func chatOrigin(_ origin: NSPoint, size: NSSize, screen: NSRect) -> NSPoint {
    NSPoint(x: min(max(origin.x, screen.minX), max(screen.minX, screen.maxX - size.width)),
            y: min(max(origin.y, screen.minY), max(screen.minY, screen.maxY - size.height)))
  }
}

// Retain the existing data location and import preferences once when leaving App Sandbox.
// No conversation, memory, keychain item, or authorized folder is relocated.
enum PupuStorage {
  static var container: URL {
    FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Containers/com.personalagent.pupu/Data")
  }
  static var support: URL { container.appendingPathComponent("Library/Application Support/Pupu") }
  static func importPreferences() {
    let defaults = UserDefaults.standard
    guard !defaults.bool(forKey: "pupu.hostExecutionPreferencesImported") else { return }
    let path = container.appendingPathComponent("Library/Preferences/com.personalagent.pupu.plist").path
    if let saved = NSDictionary(contentsOfFile: path) as? [String: Any] {
      for (key, value) in saved where defaults.object(forKey: key) == nil { defaults.set(value, forKey: key) }
    }
    defaults.set(true, forKey: "pupu.hostExecutionPreferencesImported")
  }
}

final class PupuFileAccess {
  private var urls: [URL] = []
  private var unavailableBookmarks: [Data] = []
  private let bookmarkKey = "pupu.authorizedFolders"
  init() {
    PupuStorage.importPreferences()
    for data in UserDefaults.standard.array(forKey: bookmarkKey) as? [Data] ?? [] {
      var stale = false
      if let url = try? URL(resolvingBookmarkData: data, options: [.withoutUI],
                            relativeTo: nil, bookmarkDataIsStale: &stale) {
        _ = url.startAccessingSecurityScopedResource()
        urls.append(url)
      } else {
        unavailableBookmarks.append(data)
      }
    }
    persist()
  }
  var paths: [String] { urls.map { $0.resolvingSymlinksInPath().standardizedFileURL.path } }
  func remove(_ path: String) {
    let canonical = URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path
    urls.removeAll { url in
      guard url.resolvingSymlinksInPath().standardizedFileURL.path == canonical else { return false }
      url.stopAccessingSecurityScopedResource()
      return true
    }
    persist()
  }
  func clear() {
    for url in urls { url.stopAccessingSecurityScopedResource() }
    urls.removeAll(); unavailableBookmarks.removeAll(); persist()
  }
  private func persist() {
    let bookmarks = urls.compactMap { try? $0.bookmarkData(options: [],
                                      includingResourceValuesForKeys: nil, relativeTo: nil) }
    UserDefaults.standard.set(bookmarks + unavailableBookmarks, forKey: bookmarkKey)
  }
  func add(_ selected: [URL]) throws {
    var known = Set(paths)
    var added: [URL] = []
    do {
      for url in selected {
        let path = url.resolvingSymlinksInPath().standardizedFileURL.path
        guard known.insert(path).inserted else { continue }
        _ = url.startAccessingSecurityScopedResource()
        added.append(url)
        _ = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
      }
    } catch {
      for url in added { url.stopAccessingSecurityScopedResource() }
      throw error
    }
    urls.append(contentsOf: added)
    persist()
  }
  static func check(_ path: String, roots: [String], protected: String, writing: Bool = false) throws -> URL {
    // Foundation does not reliably resolve an intermediate symlink if the leaf
    // does not exist yet. Resolve the nearest existing ancestor before appending
    // the new path components (writes/mkdir also pass through this guard).
    var ancestor = URL(fileURLWithPath: path).standardizedFileURL
    var suffix: [String] = []
    while !FileManager.default.fileExists(atPath: ancestor.path) {
      let parent = ancestor.deletingLastPathComponent()
      if parent.path == ancestor.path { break }
      // A dangling symlink has no safe existing ancestor at this path.
      if (try? FileManager.default.destinationOfSymbolicLink(atPath: ancestor.path)) != nil {
        throw CocoaError(.fileReadNoPermission)
      }
      suffix.append(ancestor.lastPathComponent)
      ancestor = parent
    }
    var url = ancestor.resolvingSymlinksInPath().standardizedFileURL
    for component in suffix.reversed() { url.appendPathComponent(component) }
    let canonical = url.path
    func inside(_ root: String) -> Bool { canonical == root || canonical.hasPrefix(root.hasSuffix("/") ? root : root + "/") }
    guard !inside(protected), roots.contains(where: inside) else { throw CocoaError(.fileReadNoPermission) }
    if writing, let attrs = try? FileManager.default.attributesOfItem(atPath: canonical),
       attrs[.type] as? FileAttributeType == .typeRegular, (attrs[.referenceCount] as? NSNumber)?.intValue ?? 1 > 1 {
      throw CocoaError(.fileWriteNoPermission)
    }
    return url
  }
  static func operation(_ args: [String: Any], roots: [String], protected: String) throws -> Any {
    guard let op = args["op"] as? String, let path = args["path"] as? String else { throw CocoaError(.fileReadInvalidFileName) }
    let writing = ["write", "mkdir", "move"].contains(op) || args["writing"] as? Bool == true
    let url = try check(path, roots: roots, protected: protected, writing: writing)
    let fm = FileManager.default
    switch op {
    case "check": return url.path
    case "stat":
      let attrs = try fm.attributesOfItem(atPath: url.path)
      return ["directory": attrs[.type] as? FileAttributeType == .typeDirectory,
              "file": attrs[.type] as? FileAttributeType == .typeRegular,
              "size": (attrs[.size] as? NSNumber)?.intValue ?? 0]
    case "read":
      let attrs = try fm.attributesOfItem(atPath: url.path)
      guard (attrs[.size] as? NSNumber)?.intValue ?? 0 <= 10 * 1024 * 1024 else { throw CocoaError(.fileReadTooLarge) }
      return try Data(contentsOf: url).base64EncodedString()
    case "list":
      return try fm.contentsOfDirectory(at: url, includingPropertiesForKeys: [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey]).map { child -> [String: Any] in
        let info = try child.resourceValues(forKeys: [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey])
        return ["name": child.lastPathComponent, "directory": info.isDirectory ?? false,
                "file": info.isRegularFile ?? false, "symlink": info.isSymbolicLink ?? false]
      }
    case "write":
      guard let content = args["content"] as? String, content.utf8.count <= 10 * 1024 * 1024 else { throw CocoaError(.fileWriteInvalidFileName) }
      try content.write(to: url, atomically: true, encoding: .utf8); return true
    case "mkdir": try fm.createDirectory(at: url, withIntermediateDirectories: true); return true
    case "move":
      guard let target = args["to"] as? String else { throw CocoaError(.fileWriteInvalidFileName) }
      let destination = try check(target, roots: roots, protected: protected, writing: true)
      guard !fm.fileExists(atPath: destination.path) else { throw CocoaError(.fileWriteFileExists) }
      try fm.moveItem(at: url, to: destination); return true
    default: throw CocoaError(.featureUnsupported)
    }
  }
  deinit { for url in urls { url.stopAccessingSecurityScopedResource() } }
}

/// Attachment limits and the system PDF reader, in one place so the file picker and the pasteboard
/// cannot drift apart — pasting must never be a way around a limit the panel enforces.
enum PupuAttachmentLimits {
  static let maxFiles = 5
  static let maxFileBytes = 10 * 1024 * 1024
  static let maxTotalBytes = 20 * 1024 * 1024
  static let maxPdfTextBytes = 8 * 1024 * 1024
  static let tooMany = "一次最多 5 个文件"

  /// Everything that can be judged from the size alone, before a byte of the file is read.
  static func refusal(size: Int, total: Int) -> String? {
    if size > maxFileBytes { return "单个文件超过 10MB（实际 \(size / 1024 / 1024)MB）" }
    if total + size > maxTotalBytes { return "这一次总共超过 20MB" }
    return nil
  }

  static func mime(forExtension ext: String) -> String {
    switch ext.lowercased() {
    case "png": return "image/png"
    case "jpg", "jpeg": return "image/jpeg"
    case "gif": return "image/gif"
    case "pdf": return "application/pdf"
    case "txt", "md", "json", "csv": return "text/plain"
    default: return "application/octet-stream"
    }
  }

  /// PDF text from the system parser (PDFKit — the engine Preview itself uses). No reader is
  /// written here on purpose: a hand-rolled one could only ever prove it had found *some* text, and
  /// a fragment that still looks complete is worse than a refusal. So the outcome is either the
  /// system's text or an explanation of why there is none — never a partial reading passed off as
  /// the whole file. Scanned pages carry no text to extract; that stays out of scope.
  static func pdfExtraction(_ data: Data) -> [String: Any] {
    guard let document = PDFDocument(data: data) else {
      return ["pdfTextError": "本机解析不了这个 PDF（可能已损坏或受保护）"]
    }
    guard let text = document.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return ["pdfTextError": "里面没有可提取的文字（可能是扫描件）"]
    }
    guard text.utf8.count <= maxPdfTextBytes else {
      return ["pdfTextError": "这个 PDF 的文字太长（超过 8MB），没有内联"]
    }
    return ["pdfText": text]
  }
}

enum PupuIslandGeometry {
  static func frame(screen: NSRect, topInset: CGFloat, notchWidth: CGFloat, open: Bool, barHeight: CGFloat = 24) -> NSRect {
    let compactWidth = notchWidth > 0 ? notchWidth + 96 : 148
    let width = min(screen.width - 16, open ? max(420, compactWidth) : compactWidth)
    let rowHeight = topInset > 0 ? topInset : max(22, barHeight)
    let height = min(screen.height - 16, rowHeight + (open ? 420 : 0))
    return NSRect(x: screen.midX - width / 2, y: screen.maxY - height, width: width, height: height)
  }
}

enum PupuExpandedGeometry {
  // Top strip of the sidebar, to the right of the title: the drag handle for the
  // large window. Mirrors the sidebar layout in lib/main.dart (title padding
  // 20/42/16/18, 17pt label, sidebar 192 or 232 wide). A layout change in the UI
  // moves this strip silently; the durable fix would be to let the UI report the
  // rect through setRegions the way it already reports petBounds.
  static let dragHandleX: CGFloat = 85
  static let dragHandleWidth: CGFloat = 105
  static let dragHandleHeight: CGFloat = 85
}

// Only observe aggregate modifier state and key-down counts, never typed text.
struct PupuHoldShortcut {
  var began: TimeInterval?
  var fired = false
  var cancelled = false
  var keyCount: UInt32 = 0
  mutating func update(held: Bool, count: UInt32, time: TimeInterval) -> Int {
    if !held {
      let ended = fired
      began = nil; fired = false; cancelled = false; keyCount = count
      return ended ? -1 : 0
    }
    if began == nil { began = time; keyCount = count }
    if count != keyCount { cancelled = true }
    guard !fired && !cancelled, let start = began, time - start >= 0.45 else { return 0 }
    fired = true
    return 1
  }
}

// Only WindowServer metadata is used here: never capture pixels or read window contents.
enum PupuWindowIdentity {
  static func metadata(_ records: [[String: Any]], pid: Int, windowId: Int) -> (String, CGRect, Bool)? {
    guard let record = records.first(where: {
      ($0[kCGWindowOwnerPID as String] as? NSNumber)?.intValue == pid &&
      ($0[kCGWindowNumber as String] as? NSNumber)?.intValue == windowId &&
      ($0[kCGWindowLayer as String] as? NSNumber)?.intValue == 0
    }), let raw = record[kCGWindowBounds as String] as? NSDictionary,
       let bounds = CGRect(dictionaryRepresentation: raw),
       bounds.width.isFinite, bounds.height.isFinite, bounds.minX.isFinite, bounds.minY.isFinite,
       bounds.width > 0, bounds.height > 0 else { return nil }
    return ((record[kCGWindowName as String] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
            bounds, (record[kCGWindowIsOnscreen as String] as? Bool) == true)
  }
  static func frame(_ bounds: CGRect, primaryTop: CGFloat) -> NSRect {
    NSRect(x: bounds.minX, y: primaryTop - bounds.maxY, width: bounds.width, height: bounds.height)
  }
}

enum PupuComputerTargets {
  static func requested(_ value: Any) -> [(Int?, Int?)] {
    if let nodes = value as? [Any] { return nodes.flatMap { requested($0) } }
    guard let node = value as? [String: Any] else { return [] }
    let pid = (node["pid"] as? NSNumber)?.intValue
    let window = (node["window_id"] as? NSNumber)?.intValue ?? (node["windowId"] as? NSNumber)?.intValue
    return (pid != nil || window != nil ? [(pid, window)] : []) + node.values.flatMap { requested($0) }
  }
  static func capture(_ parameters: [String: Any], resolveNames: Bool = false) throws -> [[String: Any]] {
    var results = [[String: Any]](); var seen = Set<String>()
    func namedApps(_ value: Any) -> [String] {
      if let values = value as? [Any] { return values.flatMap { namedApps($0) } }
      guard let node = value as? [String: Any] else { return [] }
      return ((node["app"] as? String).map { [$0] } ?? []) + node.values.flatMap { namedApps($0) }
    }
    var namedSelectors: [Int: [String]] = [:]
    var requestedTargets = requested(parameters)
    for name in Set(resolveNames ? namedApps(parameters) : []) {
      let matches = NSWorkspace.shared.runningApplications.filter {
        !$0.isTerminated && ($0.bundleIdentifier == name || $0.localizedName?.caseInsensitiveCompare(name) == .orderedSame)
      }
      guard matches.count == 1, let app = matches.first else { throw CocoaError(.fileNoSuchFile) }
      requestedTargets.append((Int(app.processIdentifier), nil))
      namedSelectors[Int(app.processIdentifier), default: []].append(name)
    }
    for (rawPid, window) in requestedTargets {
      var pid = rawPid
      if let window = window {
        guard window >= 0, window <= Int(UInt32.max),
              let records = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(window)) as? [[String: Any]],
              let record = records.first(where: { ($0[kCGWindowNumber as String] as? NSNumber)?.intValue == window }),
              let owner = (record[kCGWindowOwnerPID as String] as? NSNumber)?.intValue,
              rawPid == nil || rawPid == owner else { throw CocoaError(.fileNoSuchFile) }
        pid = owner
      }
      guard let pid = pid, pid > 0, pid <= Int(Int32.max), let app = NSRunningApplication(processIdentifier: pid_t(pid)),
            !app.isTerminated else { throw CocoaError(.fileNoSuchFile) }
      let key = "\(pid):\(window ?? -1)"; if !seen.insert(key).inserted { continue }
      var target: [String: Any] = ["pid": pid, "bundleId": app.bundleIdentifier ?? "", "name": app.localizedName ?? "应用", "launchDate": app.launchDate?.timeIntervalSince1970 ?? 0]
      if let window = window { target["windowId"] = window }
      if let names = namedSelectors[pid] { target["appSelectors"] = names }
      results.append(target)
    }
    return results
  }
  static func valid(_ targets: [[String: Any]]) -> Bool {
    targets.allSatisfy { target in
      guard let pid = target["pid"] as? Int, pid > 0, pid <= Int(Int32.max),
            let app = NSRunningApplication(processIdentifier: pid_t(pid)), !app.isTerminated,
            (app.bundleIdentifier ?? "") == (target["bundleId"] as? String),
            (app.launchDate?.timeIntervalSince1970 ?? 0) == (target["launchDate"] as? Double) else { return false }
      if let id = target["windowId"] as? Int {
        guard id >= 0, id <= Int(UInt32.max),
              let records = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(id)) as? [[String: Any]],
              PupuWindowIdentity.metadata(records, pid: pid, windowId: id) != nil else { return false }
      }
      return true
    }
  }
}

private final class PupuWindowOutline: NSView {
  override func draw(_ dirtyRect: NSRect) {
    NSColor.systemBlue.setStroke()
    let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 3, dy: 3), xRadius: 10, yRadius: 10)
    path.lineWidth = 6; path.stroke()
  }
}

private final class PupuWindowChoice: NSObject {
  let view = NSView(frame: NSRect(x: 0, y: 0, width: 460, height: 100))
  private let picker = NSPopUpButton(frame: NSRect(x: 0, y: 64, width: 460, height: 28))
  private let note = NSTextField(wrappingLabelWithString: "")
  private let pid: Int
  private let windows: [[String: Any]]
  private var outline: NSPanel?
  private var timer: Timer?
  private(set) var approvedWindowId: Int?
  init(pid: Int, windows: [[String: Any]]) {
    self.pid = pid; self.windows = windows
    super.init()
    for (index, window) in windows.enumerated() {
      let title = (window["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      picker.addItem(withTitle: "\(index + 1). \(title.isEmpty ? "未提供标题的窗口" : String(title.prefix(240)))")
    }
    note.frame = NSRect(x: 0, y: 0, width: 460, height: 58)
    note.font = .systemFont(ofSize: 12); note.textColor = .secondaryLabelColor
    picker.target = self; picker.action = #selector(changed)
    view.addSubview(picker); view.addSubview(note)
    refresh()
    timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in self?.refresh() }
  }
  @objc private func changed() { refresh() }
  func refresh() {
    approvedWindowId = nil
    guard windows.indices.contains(picker.indexOfSelectedItem),
          let id = windows[picker.indexOfSelectedItem]["windowId"] as? Int,
          let raw = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(id)) as? [[String: Any]],
          let (nativeTitle, bounds, onScreen) = PupuWindowIdentity.metadata(raw, pid: pid, windowId: id) else {
      note.stringValue = "窗口已关闭或无法定位，请取消后重新选择。"; hideOutline(); return
    }
    let driverTitle = (windows[picker.indexOfSelectedItem]["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let title = nativeTitle.isEmpty ? driverTitle : nativeTitle
    picker.selectedItem?.title = "\(picker.indexOfSelectedItem + 1). \(title.isEmpty ? "无标题窗口（请核对蓝色边框）" : String(title.prefix(240)))"
    if onScreen {
      let frame = PupuWindowIdentity.frame(bounds, primaryTop: NSScreen.screens.first?.frame.maxY ?? 0)
      if outline == nil {
        let panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false; panel.backgroundColor = .clear; panel.hasShadow = false
        panel.ignoresMouseEvents = true; panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.contentView = PupuWindowOutline(frame: NSRect(origin: .zero, size: frame.size))
        outline = panel
      }
      outline?.setFrame(frame, display: true); outline?.orderFrontRegardless()
      note.stringValue = "\(title.isEmpty ? "系统未提供标题；请核对屏幕上的蓝色边框。" : "对应窗口已用蓝色边框标出。")\n位置 (\(Int(bounds.minX)), \(Int(bounds.minY)))，大小 \(Int(bounds.width)) × \(Int(bounds.height))；不截图、不读取正文。"
      approvedWindowId = id
    } else {
      hideOutline()
      note.stringValue = title.isEmpty ? "窗口不在当前屏幕且无标题，无法辨认；请先显示目标窗口再重试。" : "窗口不在当前屏幕，可能已隐藏、最小化或位于其他桌面；请按标题核对。"
      if !title.isEmpty { approvedWindowId = id }
    }
  }
  func remoteOptions() -> [[String: Any]] {
    windows.compactMap { window in
      guard let id = window["windowId"] as? Int,
            let raw = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(id)) as? [[String: Any]],
            let (nativeTitle, bounds, _) = PupuWindowIdentity.metadata(raw, pid: pid, windowId: id) else { return nil }
      let title = nativeTitle.isEmpty ? (window["title"] as? String ?? "") : nativeTitle
      return ["windowId": id, "title": title, "description": "位置 (\(Int(bounds.minX)), \(Int(bounds.minY))) · \(Int(bounds.width)) × \(Int(bounds.height))"]
    }
  }
  func selectRemote(_ id: Int) -> Bool {
    guard let index = windows.firstIndex(where: { $0["windowId"] as? Int == id }) else { return false }
    picker.selectItem(at: index); refresh(); return approvedWindowId == id
  }
  private func hideOutline() { outline?.orderOut(nil); outline = nil }
  func close() { timer?.invalidate(); timer = nil; hideOutline() }
  deinit { close() }
}

// BEGIN_OPERATION_TRUST_SCOPE
struct PupuOperationTrustScope {
  static func key(_ title: String, args: [String: Any]) -> String? {
    let ignored: Set<String> = ["requestId", "commandId", "_remoteContext", "goal", "reason"]
    let scope = args.filter { !ignored.contains($0.key) }
    let object: [String: Any] = ["title": title, "scope": scope]
    guard JSONSerialization.isValidJSONObject(object),
          let bytes = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return nil }
    return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
  }
}
// V2 grants are explicit capability scopes, never inferred from an old exact grant.
struct PupuPersistentGrant {
  let key: String
  let label: String
  let button: String
  let detail: String
  let metadata: [String: Any]
  static func project(_ root: String) -> PupuPersistentGrant {
    let scope: [String: Any] = ["version": 2, "kind": "host-project", "root": root]
    return PupuPersistentGrant(
      key: PupuOperationTrustScope.key("capability-grant", args: scope)!,
      label: "沙箱外命令 · \(URL(fileURLWithPath: root).lastPathComponent)",
      button: "始终允许此项目的沙箱外命令",
      detail: "允许从 \(root) 及其子目录发起不同命令，不再逐条询问。命令以你的 macOS 用户权限运行，可以访问项目目录之外的文件、网络和系统服务；不是仅限项目目录的沙箱。可随时在 Mac 设置或网页授权中撤销。",
      metadata: scope)
  }
  static func application(bundle: String, path: String, provider: String, images: Bool) -> PupuPersistentGrant {
    let scope: [String: Any] = ["version": 2, "kind": "desktop-app", "bundle": bundle, "path": path, "provider": provider, "images": images]
    return PupuPersistentGrant(
      key: PupuOperationTrustScope.key("capability-grant", args: scope)!,
      label: "电脑操作 · \(URL(fileURLWithPath: path).deletingPathExtension().lastPathComponent)",
      button: "始终允许此应用的读取与操作",
      detail: "允许 Pupu 读取和操作 \(bundle)（\(path)）的窗口，包括打开应用、点击、输入、滚动、菜单、窗口调整及读取界面；参数或窗口变化不再逐步询问。界面内容\(images ? "和可用截图" : "")会发送给 \(provider)。脚本、安装、结束应用和未绑定目标的全局操作不在此授权内。可随时在 Mac 设置或网页授权中撤销。",
      metadata: scope)
  }
  // An explicit snapshot, never automatically expanded when a folder is added later.
  static func projects(_ roots: [String]) -> PupuPersistentGrant {
    let roots = Array(Set(roots)).sorted()
    let scope: [String: Any] = ["version": 3, "kind": "host-folders", "roots": roots]
    return PupuPersistentGrant(key: PupuOperationTrustScope.key("capability-grant", args: scope)!,
      label: "沙箱外命令 · \(roots.count) 个已选文件夹",
      button: "始终允许这 \(roots.count) 个文件夹的沙箱外命令",
      detail: "允许从以下文件夹及子目录发起不同命令，不再因切换工作目录重复询问：\n" + roots.joined(separator: "\n") + "\n命令以你的 macOS 用户权限运行，可访问目录之外的文件、网络和系统服务，并非文件夹沙箱。以后新增文件夹不自动加入；移除其中任何文件夹即撤销这组授权。可在 Mac 设置或网页授权中撤销。",
      metadata: scope)
  }
  static func matchingProjects(_ cwd: String, roots: [String], grants: [String: [String: Any]]) -> PupuPersistentGrant? {
    for saved in grants.values where saved["kind"] as? String == "host-folders" {
      guard let selected = saved["roots"] as? [String], !selected.isEmpty,
            selected.allSatisfy({ roots.contains($0) }),
            selected.contains(where: { cwd == $0 || cwd.hasPrefix($0.hasSuffix("/") ? $0 : $0 + "/") }) else { continue }
      let grant = projects(selected)
      if grants[grant.key] != nil { return grant }
    }
    return nil
  }
  // Only the image-enabled grant may cover a text-only request, never the reverse.
  static func saved(_ grant: PupuPersistentGrant, in grants: [String: [String: Any]]) -> [String: Any]? {
    if let exact = grants[grant.key] { return exact }
    guard grant.metadata["kind"] as? String == "desktop-app", grant.metadata["images"] as? Bool == false,
          let bundle = grant.metadata["bundle"] as? String, let path = grant.metadata["path"] as? String,
          let provider = grant.metadata["provider"] as? String else { return nil }
    return grants[application(bundle: bundle, path: path, provider: provider, images: true).key]
  }
  static func routine(_ name: String, _ parameters: [String: Any]) -> Bool {
    // Batches are still approved and target-validated step by step by the harness.
    // Inspect the actual nested action, not just the run_steps wrapper.
    let ordinary: Set<String> = ["list_windows", "bring_to_front", "set_window_frame", "invoke_menu", "click", "double_click", "right_click", "drag", "type_text", "press_key", "hotkey", "set_value", "scroll", "get_window_state", "verify_state", "zoom", "get_browser_state", "browser_navigate", "browser_click", "browser_type", "browser_dialog", "browser_pointer"]
    func bounded(_ value: Any) -> Bool {
      if let list = value as? [Any] { return list.allSatisfy { bounded($0) } }
      guard let node = value as? [String: Any] else { return true }
      if node["scope"] as? String == "desktop" || node["kind"] as? String == "desktop" || node["script"] != nil { return false }
      return node.values.allSatisfy { bounded($0) }
    }
    guard bounded(parameters) else { return false }
    if name == "list_windows", parameters["pid"] == nil && parameters["app"] == nil { return false }
    if ordinary.contains(name) { return true }
    guard name == "run_steps", let steps = parameters["steps"] as? [[String: Any]], !steps.isEmpty else { return false }
    let actions: Set<String> = ["click", "double_click", "right_click", "set_value", "type_text", "press_key", "hotkey", "scroll", "drag"]
    return steps.allSatisfy { step in
      if let tool = step["tool"] as? String {
        return actions.contains(tool) && Set(step.keys).isSubset(of: ["tool", "args", "wait_for", "expect", "timeout_ms"])
      }
      let tools = Set(step.keys).subtracting(["wait_for", "expect", "timeout_ms"])
      return tools.count == 1 && tools.isSubset(of: actions)
    }
  }
  static func retained(_ grants: [String: [String: Any]], roots: [String]) -> [String: [String: Any]] {
    grants.filter { _, saved in
      if saved["kind"] as? String == "host-folders" {
        return (saved["roots"] as? [String]).map { !$0.isEmpty && $0.allSatisfy { roots.contains($0) } } == true
      }
      return saved["kind"] as? String != "host-project" || (saved["root"] as? String).map { roots.contains($0) } == true
    }
  }
  static func matchingProjectRoot(_ cwd: String, roots: [String], grants: [String: [String: Any]]) -> String? {
    roots.filter { root in
      (cwd == root || cwd.hasPrefix(root.hasSuffix("/") ? root : root + "/")) && grants[project(root).key] != nil
    }.max(by: { $0.count < $1.count })
  }
  static func inventory(provider: String) -> PupuPersistentGrant {
    let scope: [String: Any] = ["version": 2, "kind": "desktop-inventory", "provider": provider]
    return PupuPersistentGrant(key: PupuOperationTrustScope.key("capability-grant", args: scope)!,
      label: "查看应用列表", button: "始终允许查看应用列表",
      detail: "允许以后查看正在运行的应用名称和标识，发送给 \(provider)；不因此允许读取窗口正文或操作应用。可在 Mac 设置或网页授权中撤销。", metadata: scope)
  }
}
// END_OPERATION_TRUST_SCOPE

class MainFlutterWindow: NSWindow {
  private var channel: FlutterMethodChannel?
  private var dataChannel: FlutterMethodChannel?
  private let fileAccess = PupuFileAccess()
  private func pruneCommandTrust() {
    let folders = UserDefaults.standard.stringArray(forKey: "pupu.commandTrustedFolders") ?? []
    UserDefaults.standard.set(folders.filter { fileAccess.paths.contains($0) }, forKey: "pupu.commandTrustedFolders")
    // Removing a folder also removes its host-mode grant, so re-adding it cannot resurrect consent.
    operationTrust = PupuPersistentGrant.retained(operationTrust, roots: fileAccess.paths)
  }
  /// The lifecycle frame, built and written in exactly one place. Kept as a static function so the
  /// bytes and the single-line framing can be asserted outside the app (see
  /// .dev/qa/worker-lifecycle-frame-check.swift, which the host runs) instead of being trusted.
  static func lifecycleFrame(_ phase: String) -> Data {
    Data("{\"lifecycle\":\"\(phase)\"}\n".utf8)
  }

  static func writeLifecycle(_ phase: String, to handle: FileHandle) {
    handle.write(lifecycleFrame(phase))
  }

  private var commandProcesses: [String: Process] = [:]
  // The writable end of each worker's standard input. Needed because standardInput IS a Pipe
  // (not a FileHandle), so casting it produced nil and the sleep/wake frames were silently
  // never written at all. Keyed by the same command id as the process.
  private var commandPipes: [String: Pipe] = [:]
  private var desktopAlerts: [String: NSAlert] = [:]
  private var desktopCancelled = Set<String>()
  private func remoteAlert(_ alert: NSAlert, args: [String: Any], windows: [[String: Any]] = [], folder: String? = nil, canTrust: Bool = false, trustLabel: String? = nil, trustScope: String? = nil, completion: @escaping ([String: Any]) -> Void) {
    guard let context = args["_remoteContext"] as? String else { completion(["approved": false]); return }
    func text(_ view: NSView) -> [String] {
      if let value = view as? NSTextView { return [value.string] }
      return view.subviews.flatMap { text($0) }
    }
    let detail = alert.informativeText + "\n\n" + (alert.accessoryView.map { text($0).joined(separator: "\n") } ?? "")
    var payload: [String: Any] = ["context": context, "title": alert.messageText, "detail": detail, "windows": windows]
    // Native host owns the immutable scope; phones can only select the offered grant.
    if let folder = folder, canTrust { payload["folder"] = folder; payload["canTrust"] = true }
    if let trustLabel = trustLabel { payload["canTrust"] = true; payload["trustLabel"] = trustLabel; payload["trustScope"] = trustScope ?? "" }
    dataChannel?.invokeMethod("remoteApproval", arguments: payload) { response in
      completion(response as? [String: Any] ?? ["approved": false])
    }
  }
  private var operationTrust: [String: [String: Any]] {
    get { UserDefaults.standard.dictionary(forKey: "pupu.operationTrust") as? [String: [String: Any]] ?? [:] }
    set { UserDefaults.standard.set(newValue, forKey: "pupu.operationTrust") }
  }
  private func applicationGrant(_ bundle: String, provider: String, images: Bool = false, path: URL? = nil) -> PupuPersistentGrant? {
    guard let url = path ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle),
          Bundle(url: url)?.bundleIdentifier == bundle else { return nil }
    return .application(bundle: bundle, path: url.resolvingSymlinksInPath().path, provider: provider, images: images)
  }
  private func showDesktopAlert(_ alert: NSAlert, args: [String: Any], choice: PupuWindowChoice? = nil, trust: PupuPersistentGrant? = nil, completion: @escaping (NSApplication.ModalResponse) -> Void) {
    guard let id = args["requestId"] as? String, !id.isEmpty else { completion(.cancel); return }
    if desktopCancelled.remove(id) != nil { completion(.cancel); return }
    var scope = args
    if let choice = choice { scope["_windowChoices"] = choice.remoteOptions() }
    let exactKey = PupuOperationTrustScope.key(alert.messageText, args: scope)
    let key = trust?.key ?? exactKey
    // Exact v1 grants still work for the exact same invocation. They never become a v2 grant.
    let saved = trust.flatMap { PupuPersistentGrant.saved($0, in: operationTrust) } ?? exactKey.flatMap { operationTrust[$0] }
    if let saved = saved {
      if let choice = choice {
        let windows = choice.remoteOptions()
        let selected = saved["windowId"] as? Int
        if let selected = selected, choice.selectRemote(selected) { completion(.alertSecondButtonReturn); return }
        if windows.count == 1, let only = windows[0]["windowId"] as? Int, choice.selectRemote(only) { completion(.alertSecondButtonReturn); return }
        // A live app grant does not guess which of several windows the user wants.
        alert.informativeText += "\n你已授权此应用；请仅选择本次任务的目标窗口。"
      } else { completion(.alertSecondButtonReturn); return }
    }
    let trustLabel = trust?.button ?? "始终允许此操作（准确参数）"
    let trustScope = trust?.detail ?? "只对相同操作、参数与目标生效；变化后重新申请。可在设置撤销。macOS 系统权限仍由系统决定。"
    let summary = (args["command"] as? String).map { "工作目录：\(args["cwd"] as? String ?? "")\n命令：\($0)" }
      ?? alert.informativeText
    let savedScope = trust?.detail ?? String(summary.prefix(2000))
    alert.informativeText += "\n\n" + trustScope
    if key != nil { alert.addButton(withTitle: trustLabel) }
    let finish: (NSApplication.ModalResponse) -> Void = { response in
      guard self.desktopCancelled.remove(id) == nil else { completion(.cancel); return }
      if response == .alertThirdButtonReturn, let key = key {
        var saved: [String: Any] = trust?.metadata ?? [:]
        saved["label"] = trust?.label ?? alert.messageText; saved["scope"] = savedScope
        if let choice = choice {
          choice.refresh()
          guard let selected = choice.approvedWindowId else { completion(.cancel); return }
          saved["windowId"] = selected
        }
        var grants = self.operationTrust; grants[key] = saved; self.operationTrust = grants
      }
      completion(response == .alertThirdButtonReturn ? .alertSecondButtonReturn : response)
    }
    if args["_remoteContext"] is String {
      self.remoteAlert(alert, args: args, windows: choice?.remoteOptions() ?? [], trustLabel: key == nil ? nil : trustLabel, trustScope: trustScope) { response in
        guard response["approved"] as? Bool == true else { finish(.cancel); return }
        if let choice = choice {
          guard let windowId = response["windowId"] as? Int, choice.selectRemote(windowId) else { finish(.cancel); return }
        }
        finish(response["trust"] as? Bool == true ? .alertThirdButtonReturn : .alertSecondButtonReturn)
      }
      return
    }
    desktopAlerts[id] = alert
    ignoresMouseEvents = false
    NSApp.activate(ignoringOtherApps: true)
    makeKeyAndOrderFront(nil)
    alert.beginSheetModal(for: self) { response in
      self.desktopAlerts.removeValue(forKey: id)
      finish(response)
    }
  }
  private var commandAlerts: [String: NSAlert] = [:]
  private let fileQueue = DispatchQueue(label: "pupu.files")
  private let credentialQueue = DispatchQueue(label: "pupu.credentials")
  private var statusItem: NSStatusItem?
  private var pointerTimer: Timer?
  private var transitionTimer: Timer?
  private var openingChat = false
  private var pointerMonitor: Any?
  // Sleep lifecycle: the native side is the primary source for pausing the run's timers,
  // so the Dart/Node layers are never judged by a clock gap alone. Lock screen is not
  // wired here on purpose — lock screen is not sleep.
  private var sleepObserver: Any?
  private var wakeObserver: Any?
  private var sleepGeneration = 0
  // Whether the machine is currently asleep, as last told by the native side. Needed so a worker
  // created *during* a sleep inherits it instead of starting with a full budget.
  private var isSleeping = false
  // While a task runs, hold one activity per requester so App Nap does not stall it.
  // Reference counted by id: one task finishing must not release another's activity.
  private var activityTokens: [String: NSObjectProtocol] = [:]
  private var dragMoved = false
  private var chatOpen = false
  private var voiceShortcut = "control"
  private var longPressVoice = true
  private var shortcutHold = PupuHoldShortcut()
  private var petHold = PupuHoldShortcut()
  private let speechInput = PupuSpeechInput()
  private var expandedMode = false
  private var displayMode = "desktop"
  private var desktopControlWindows: [pid_t: Int] = [:]
  private var desktopReadApprovals: [pid_t: String] = [:]
  private var desktopFrame: NSRect?
  private var screenObserver: NSObjectProtocol?
  private var compactFrame: NSRect?
  private var expandedFrame: NSRect?
  private var regions: [[String: Any]] = []
  private var dragOrigin: NSPoint?
  private var dragWindowOrigin: NSPoint?
  private var petBounds = NSRect(x: 140.8, y: 425.6, width: 98.4, height: 82.8)
  private var dockedOrigin: NSPoint?
  private var dockScreen: NSScreen?
  private var chatReturnOrigin: NSPoint?

  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { true }

  override func sendEvent(_ event: NSEvent) {
    // Activate before Flutter handles the first click in an already open card.
    // Waiting for TextField.onTap lets AppKit activation disturb that focus.
    if event.type == .leftMouseDown && (chatOpen || expandedMode) && (!isKeyWindow || !NSApp.isActive) {
      NSApp.activate(ignoringOtherApps: true)
      makeKeyAndOrderFront(nil)
    }
    super.sendEvent(event)
  }

  override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
    if expandedMode { return super.constrainFrameRect(frameRect, to: screen) }
    // A docked pet intentionally extends outside the display by half its body.
    return frameRect
  }

  override func awakeFromNib() {
    super.awakeFromNib()
    title = "pupu"
    styleMask = [.borderless]
    isOpaque = false
    backgroundColor = .clear
    hasShadow = false
    level = .floating
    collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    hidesOnDeactivate = false
    isReleasedWhenClosed = false
    isMovableByWindowBackground = false
    animationBehavior = .none
    let visible = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    setFrame(NSRect(x: visible.maxX - 390, y: visible.minY + 20, width: 380, height: 524), display: true)

    let controller = FlutterViewController()
    controller.backgroundColor = .clear
    contentViewController = controller
    setContentSize(NSSize(width: 380, height: 524))
    setFrame(NSRect(x: visible.maxX - 390, y: visible.minY + 20, width: 380, height: 524), display: true)
    RegisterGeneratedPlugins(registry: controller)
    dataChannel = FlutterMethodChannel(name: "pupu/data", binaryMessenger: controller.engine.binaryMessenger)
    dataChannel?.setMethodCallHandler { call, result in
      let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.personalagent.pupu.model", kSecAttrAccount as String: "current"]
      switch call.method {
      case "paths":
        do {
          let support = PupuStorage.support
          try FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
          guard let resources = Bundle.main.resourceURL else { throw CocoaError(.fileNoSuchFile) }
          result(["data": support.path, "harness": resources.appendingPathComponent("pupu-harness/server.mjs").path,
                  "node": resources.appendingPathComponent("pupu-runtime/node").path,
                  "roots": self.fileAccess.paths, "timeZone": TimeZone.current.identifier])
        } catch { result(FlutterError(code: "storage", message: "无法打开 Pupu 的本地数据。", details: nil)) }
      case "desktopCancel":
        if let args = call.arguments as? [String: Any], let id = args["requestId"] as? String {
          if let alert = self.desktopAlerts[id] { self.endSheet(alert.window, returnCode: .cancel) }
          else {
            if self.desktopCancelled.count >= 256 { self.desktopCancelled.removeAll() }
            self.desktopCancelled.insert(id)
          }
        }
        result(true)
      case "desktopPermissionHelp":
        let args = call.arguments as? [String: Any] ?? [:]
        let alert = NSAlert()
        alert.messageText = "还需要你允许 Cua Driver 读取界面文字"
        alert.informativeText = "请在系统设置 → 隐私与安全性 → 辅助功能中添加并允许 Cua Driver。只读版本不需要屏幕录制。下面可以同时打开设置并在 Finder 中选中随 Pupu 提供的驱动，方便你把它添加进去。授权完成后再发一次查看请求；本次不会自动重试。"
        alert.addButton(withTitle: "稍后"); alert.addButton(withTitle: "打开设置并显示驱动")
        self.showDesktopAlert(alert, args: args) { response in
        if response == .alertSecondButtonReturn {
          if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
          }
          if let resources = Bundle.main.resourceURL {
            let helper = resources.appendingPathComponent("pupu-harness/node_modules/@amaster.ai/pi-computer-use-cua-driver-darwin-universal/bin/CuaDriver.app")
            if FileManager.default.fileExists(atPath: helper.path) {
              NSWorkspace.shared.activateFileViewerSelecting([helper])
            }
          }
        }
        result(true)
        }
      case "desktopApplications":
        let args = call.arguments as? [String: Any] ?? [:]
        let provider = String((args["provider"] as? String ?? "当前服务商").prefix(100))
        let alert = NSAlert()
        alert.messageText = "允许 Pupu 查看正在运行的应用名称？"
        alert.informativeText = "只读取应用名称和标识，不读取窗口正文。结果会随对话保存在本机，并发送给你配置的模型服务商（\(provider)）。本次不会截图、点击或输入。"
        alert.addButton(withTitle: "取消"); alert.addButton(withTitle: "允许本次查看")
        self.showDesktopAlert(alert, args: args, trust: .inventory(provider: provider)) { response in
          guard response == .alertSecondButtonReturn else {
            result(FlutterError(code: "desktop_denied", message: "你取消了本次桌面查看。", details: nil)); return
          }
          result(NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.compactMap { app -> [String: Any]? in
            guard let id = app.bundleIdentifier else { return nil }
            return ["name": app.localizedName ?? id, "bundleId": id]
          })
        }
      case "desktopOpenApplication":
        guard let args = call.arguments as? [String: Any], let bundle = args["bundleId"] as? String,
              bundle.range(of: "^[A-Za-z0-9_-]+(\\.[A-Za-z0-9_-]+)+$", options: .regularExpression) != nil,
              let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle),
              Bundle(url: url)?.bundleIdentifier == bundle else {
          result(FlutterError(code: "desktop_target", message: "没有找到这个已安装应用，请核对应用名称。", details: nil)); return
        }
        let name = FileManager.default.displayName(atPath: url.path)
        let alert = NSAlert()
        alert.messageText = "允许 Pupu 打开「\(name)」？"
        alert.informativeText = "应用标识：\(bundle)\n系统将打开或切换到此应用。\(bundle == "com.apple.finder" ? "访达将显示你的主文件夹。" : "")不会执行脚本；仅允许这次打开不会授予窗口读写权限。若选择始终允许，范围包含该应用的日常读取与操作，后续按需选择目标窗口。"
        alert.addButton(withTitle: "取消"); alert.addButton(withTitle: "打开应用")
        self.showDesktopAlert(alert, args: args, trust: self.applicationGrant(bundle, provider: args["provider"] as? String ?? "当前服务商", path: url)) { response in
          guard response == .alertSecondButtonReturn,
                NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) == url,
                Bundle(url: url)?.bundleIdentifier == bundle else {
            result(FlutterError(code: "desktop_denied", message: "本次未获批准或应用已变化，不会打开。", details: nil)); return
          }
          let config = NSWorkspace.OpenConfiguration()
          config.activates = true
          let completed: (NSRunningApplication?, Error?) -> Void = { app, error in
            DispatchQueue.main.async {
              guard error == nil, let app = app, app.bundleIdentifier == bundle else {
                result(FlutterError(code: "desktop_open", message: "系统未能确认应用已打开，不会自动重试。", details: nil)); return
              }
              result(["opened": true])
            }
          }
          if bundle == "com.apple.finder" {
            NSWorkspace.shared.open([FileManager.default.homeDirectoryForCurrentUser], withApplicationAt: url, configuration: config, completionHandler: completed)
          } else {
            NSWorkspace.shared.openApplication(at: url, configuration: config, completionHandler: completed)
          }
        }
      case "desktopAuthorize":
        guard let args = call.arguments as? [String: Any], let bundle = args["bundleId"] as? String,
              let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first,
              !app.isTerminated else {
          result(FlutterError(code: "desktop_target", message: "该应用尚未运行，请先自行打开。", details: nil)); return
        }
        let provider = String((args["provider"] as? String ?? "当前服务商").prefix(100))
        let control = args["control"] as? Bool == true
        let alert = NSAlert()
        alert.messageText = control ? "选择让 Pupu 操作的窗口" : "允许 Pupu 查看「\(app.localizedName ?? bundle)」的窗口列表？"
        alert.informativeText = "先获取该应用窗口标题供你在本机选择；选定并再次确认后才读取窗口正文。正文会随对话保存在本机，并发送给你配置的模型服务商（\(provider)）。不截图、不点击、不输入，也不会自动启动其他应用。请勿批准含密码或其他不想发送的私密内容的窗口。若缺少 Cua Driver 辅助功能授权，本次会明确失败，由你本人在系统设置中授权；不会请求屏幕录制。"
        if control { alert.informativeText = "任务：\(String((args["goal"] as? String ?? "").prefix(300)))\n先列出「\(app.localizedName ?? bundle)」的窗口供你选择。只对选定窗口点击、输入、按键或滚动；未始终允许此应用时逐步确认，可随时停止。本次控制最长 10 分钟，空闲 2 分钟自动结束，最多执行 60 次操作。不截图，不运行脚本。窗口文字会发送给 \(provider) 并保存在本机对话中。" }
        alert.addButton(withTitle: "取消"); alert.addButton(withTitle: "选择窗口")
        self.showDesktopAlert(alert, args: args, trust: self.applicationGrant(bundle, provider: provider, path: app.bundleURL)) { response in
          guard response == .alertSecondButtonReturn, !app.isTerminated else {
            result(FlutterError(code: "desktop_denied", message: "本次界面读取未获批准。", details: nil)); return
          }
          self.desktopReadApprovals[app.processIdentifier] = bundle
          result(["pid": Int(app.processIdentifier), "name": app.localizedName ?? bundle])
        }
      case "desktopSelectWindow":
        guard let args = call.arguments as? [String: Any], let rawPid = args["pid"] as? Int,
              rawPid > 0, rawPid <= Int(Int32.max), let bundle = args["bundleId"] as? String,
              self.desktopReadApprovals[pid_t(rawPid)] == bundle,
              let app = NSRunningApplication(processIdentifier: pid_t(rawPid)), !app.isTerminated,
              app.bundleIdentifier == bundle,
              let windows = args["windows"] as? [[String: Any]], !windows.isEmpty,
              windows.allSatisfy({ ($0["windowId"] as? Int).map { $0 >= 0 } ?? false }) else {
          result(FlutterError(code: "desktop_target", message: "原应用或窗口已变化，请重新发起查看。", details: nil)); return
        }
        let provider = String((args["provider"] as? String ?? "当前服务商").prefix(100))
        let control = args["control"] as? Bool == true
        let alert = NSAlert()
        alert.messageText = control ? "选择本次允许操作的窗口" : "选择本次允许读取的窗口"
        alert.informativeText = "应用：\(app.localizedName ?? bundle)，共 \(windows.count) 个窗口。只读取下方选定窗口的文字，发送给 \(provider) 并保存在本机对话中。不截图、不点击、不输入；请确认标题后再允许。"
        if control { alert.informativeText = "任务：\(String((args["goal"] as? String ?? "").prefix(300)))\n应用：\(app.localizedName ?? bundle)，共 \(windows.count) 个窗口。只在下方选定窗口操作，未始终允许此应用时逐步确认。界面文字会发送给 \(provider) 并保存在本机对话中；不截图，不按坐标操作。控制限当前回合：最长 10 分钟，空闲 2 分钟自动结束，最多执行 60 次操作；停止或结束即释放。" }
        let choice = PupuWindowChoice(pid: rawPid, windows: windows)
        alert.accessoryView = choice.view
        alert.addButton(withTitle: "取消"); alert.addButton(withTitle: control ? "允许操作选定窗口" : "允许读取选定窗口")
        self.showDesktopAlert(alert, args: args, choice: choice, trust: self.applicationGrant(bundle, provider: provider, path: app.bundleURL)) { response in
          choice.refresh()
          let chosenId = choice.approvedWindowId
          choice.close()
          guard response == .alertSecondButtonReturn, let chosenId = chosenId, !app.isTerminated,
                self.desktopReadApprovals[pid_t(rawPid)] == bundle else {
            result(FlutterError(code: "desktop_denied", message: "你取消了本次窗口读取。", details: nil)); return
          }
          if control { self.desktopControlWindows[pid_t(rawPid)] = chosenId }
          result(["windowId": chosenId])
        }
      case "codexLocate":
        var found: String?
        for bundle in ["com.openai.codex", "com.openai.chat"] {
          if let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) {
            for relative in ["Contents/Resources/codex", "Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"] {
              let candidate = app.appendingPathComponent(relative).path
              if FileManager.default.isExecutableFile(atPath: candidate) { found = candidate; break }
            }
          }
          if found != nil { break }
        }
        result(found.map { ["executable": $0] } ?? [:])
      case "codexPresentThread":
        guard let args = call.arguments as? [String: Any], let id = args["threadId"] as? String,
              id.range(of: "^[A-Za-z0-9_-]{1,120}$", options: .regularExpression) != nil,
              let url = URL(string: "codex://threads/\(id)"), NSWorkspace.shared.open(url) else {
          result(FlutterError(code: "codex_open", message: "无法在客户端打开，Codex对话ID已保留。", details: nil)); return
        }
        result(true)
      case "codexAuthorize":
        guard let args = call.arguments as? [String: Any], let kind = args["kind"] as? String,
              ["task", "approval", "configure"].contains(kind),
              JSONSerialization.isValidJSONObject(args),
              let data = try? JSONSerialization.data(withJSONObject: args, options: [.prettyPrinted, .sortedKeys]), data.count <= 150000,
              let details = String(data: data, encoding: .utf8) else {
          result(FlutterError(code: "codex_request", message: "Codex请求不正确。", details: nil)); return
        }
        if kind == "task" || kind == "approval" {
          guard let cwd = args["cwd"] as? String,
                (try? PupuFileAccess.check(cwd, roots: self.fileAccess.paths, protected: PupuStorage.support.path, writing: true)) != nil else {
            result(FlutterError(code: "codex_project", message: "请先授权Codex要使用的项目文件夹。", details: nil)); return
          }
        }
        let alert = NSAlert()
        alert.messageText = kind == "configure" ? "连接这个 Codex 程序？" : kind == "approval" ? "Codex 请求进一步操作" : "把这个任务交给 Codex？"
        alert.informativeText = "请核对下方目标、项目与完整内容。任务和结果会交给本机已登录的 Codex，并保存于两个应用的本地记录。后台任务使用项目写入沙箱，额外权限仍需确认；客户端原对话沿用它自己的权限与审批。恢复 CLI 对话前请先停止其他终端中的同一对话。\(args["desktopNew"] as? Bool == true ? "新对话先在后台执行，完成后在客户端打开，避免两个实例同时接管。" : "")\n取消不会派发；结果未知不自动重发。"
        let preview = NSTextView(frame: NSRect(x: 0, y: 0, width: 540, height: 240))
        preview.isEditable = false; preview.font = .systemFont(ofSize: 13)
        if kind == "task" {
          preview.string = "项目：\(args["cwd"] as? String ?? "")\n运行方式：\(args["backend"] as? String == "desktop" ? "Codex 客户端" : "Codex 后台")\n对话：\(args["threadId"] as? String ?? "新建")\n\n任务：\n\(args["message"] as? String ?? "")"
        } else if kind == "configure" {
          preview.string = "使用这个已安装的 Codex 程序：\n\(args["binary"] as? String ?? "")"
        } else {
          preview.string = "Codex 请求的具体操作与修改：\n" + details
        }
        let scroll = NSScrollView(frame: preview.frame); scroll.hasVerticalScroller = true; scroll.documentView = preview
        alert.accessoryView = scroll
        let resumeCLI = kind == "task" && args["backend"] as? String == "cli" && args["target"] as? String == "existing"
        alert.addButton(withTitle: "取消"); alert.addButton(withTitle: resumeCLI ? "原 CLI 已停止，继续" : "允许这次")
        self.showDesktopAlert(alert, args: args) { response in
          if kind != "configure", let cwd = args["cwd"] as? String,
             (try? PupuFileAccess.check(cwd, roots: self.fileAccess.paths, protected: PupuStorage.support.path, writing: true)) == nil {
            result(["approved": false]); return
          }
          result(["approved": response == .alertSecondButtonReturn, "cliStopped": resumeCLI && response == .alertSecondButtonReturn])
        }
      case "desktopConfirmTool":
        guard let args = call.arguments as? [String: Any], let name = args["name"] as? String,
              let goal = args["goal"] as? String, !goal.isEmpty, goal.count <= 500,
              let parameters = args["arguments"] as? [String: Any],
              let data = try? JSONSerialization.data(withJSONObject: parameters, options: [.prettyPrinted, .sortedKeys]),
              data.count <= 100000, let json = String(data: data, encoding: .utf8) else {
          result(FlutterError(code: "desktop_parameters", message: "电脑操作参数不正确，本次不会执行。", details: nil)); return
        }
        let targets: [[String: Any]]
        do {
          let known = args["knownTargets"] as? [[String: Any]] ?? []
          guard PupuComputerTargets.valid(known) else { throw CocoaError(.fileNoSuchFile) }
          targets = try PupuComputerTargets.capture(parameters, resolveNames: PupuPersistentGrant.routine(name, parameters)) + known
        }
        catch { result(FlutterError(code: "desktop_target", message: "目标应用或窗口已变化，请重新读取并核对。", details: nil)); return }
        let labels = ["list_apps":"查看应用列表", "list_windows":"查看窗口列表", "launch_app":"打开应用或指定目标",
          "kill_app":"结束应用", "bring_to_front":"切换到目标窗口", "set_window_frame":"移动或调整窗口", "invoke_menu":"操作应用菜单",
          "click":"点击", "double_click":"双击", "right_click":"右键", "drag":"拖动", "type_text":"输入文字", "press_key":"按键", "hotkey":"按组合键", "set_value":"设置控件值", "scroll":"滚动",
          "clipboard_read":"读取剪贴板", "clipboard_write":"写入剪贴板", "get_desktop_state":"截图整个桌面", "get_window_state":"读取窗口状态", "verify_state":"检查操作效果", "zoom":"查看窗口截图局部",
          "get_browser_state":"读取浏览器页面", "browser_prepare":"连接或准备浏览器", "browser_navigate":"打开网页", "browser_click":"点击网页元素", "browser_type":"输入网页内容", "browser_dialog":"处理网页弹窗", "browser_set_input_files":"向网页选择本地文件", "browser_download":"下载文件", "browser_pointer":"操作网页指针", "page":"执行浏览器兼容操作",
          "run_steps":"执行这一批量步骤", "run_script":"执行下方整段电脑操作脚本", "start_recording":"开始录制操作", "stop_recording":"结束录制", "replay_trajectory":"重放已保存的操作轨迹", "install_extension":"预览或安装指定组件", "install_ffmpeg":"安装 FFmpeg 录制组件", "check_permissions":"检查或请求系统权限"]
        let label = name == "click" && parameters["action"] as? String == "open" ? "打开指定项目" : labels[name] ?? "执行电脑工具操作"
        let scope = targets.map { target in
          "\(target["name"] as? String ?? "应用")（\(target["bundleId"] as? String ?? "")）\((target["windowId"] as? Int).map { " · 窗口 #\($0)" } ?? "")"
        }.joined(separator: "\n")
        let provider = String((args["provider"] as? String ?? "当前服务商").prefix(100))
        let alert = NSAlert()
        alert.messageText = "允许 Pupu \(label)？"
        alert.informativeText = "目的：\(goal)\n\(scope.isEmpty ? "范围见下方完整参数；可能涉及桌面、剪贴板或组件状态。" : scope)\n\(String((args["knownContext"] as? String ?? "").prefix(2000)))\n工具：\(name)。请核对完整目标与内容；批准后执行一次，不会因结果未知自动重跑。读取结果会发送给 \(provider) 并保存在本机对话中。\(args["imagesSupported"] as? Bool == true ? "截图可发送给当前视觉模型。" : "当前模型不支持图像，截图不会作为图像发送给它。")\n本轮最长10分钟，空闲2分钟结束，最多60次工具调用；脚本可能包含多步，批准脚本将执行整段。停止后释放连接。"
        let preview = NSTextView(frame: NSRect(x: 0, y: 0, width: 500, height: 220))
        preview.isEditable = false; preview.font = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)
        preview.string = json + ((parameters["script"] as? String).map { "\n\n即将执行的整段脚本：\n" + $0 } ?? "") + ((args["componentPlan"] as? String).map { "\n\n此前组件预览（来源与许可）：\n" + $0 } ?? "")
        let scroll = NSScrollView(frame: preview.frame); scroll.hasVerticalScroller = true; scroll.documentView = preview
        let holder = NSView(frame: NSRect(x: 0, y: 0, width: 500, height: 220))
        holder.addSubview(scroll)
        var choice: PupuWindowChoice?
        if targets.count == 1, let pid = targets[0]["pid"] as? Int, let id = targets[0]["windowId"] as? Int {
          let selected = PupuWindowChoice(pid: pid, windows: [["windowId": id, "title": ""]])
          choice = selected; holder.setFrameSize(NSSize(width: 500, height: 325))
          selected.view.setFrameOrigin(NSPoint(x: 0, y: 225)); holder.addSubview(selected.view)
        }
        alert.accessoryView = holder
        alert.addButton(withTitle: "取消并停止"); alert.addButton(withTitle: name == "run_script" ? "批准整段脚本" : "允许这次操作")
        var approvalArgs = args
        approvalArgs["_validatedTargets"] = targets
        let bundles = Set(targets.compactMap { $0["bundleId"] as? String }.filter { !$0.isEmpty })
        let grant: PupuPersistentGrant?
        if name == "list_apps" { grant = .inventory(provider: provider) }
        else if PupuPersistentGrant.routine(name, parameters), bundles.count == 1, let bundle = bundles.first,
                targets.allSatisfy({ $0["bundleId"] as? String == bundle }),
                parameters["scope"] as? String != "desktop",
                (parameters["target"] as? [String: Any])?["kind"] as? String != "desktop" {
          let paths = targets.compactMap { target -> String? in
            guard let pid = target["pid"] as? Int, let app = NSRunningApplication(processIdentifier: pid_t(pid)),
                  let url = app.bundleURL else { return nil }
            return url.resolvingSymlinksInPath().path
          }
          grant = paths.count == targets.count && Set(paths).count == 1 ? self.applicationGrant(bundle, provider: provider,
            images: args["imagesSupported"] as? Bool == true, path: URL(fileURLWithPath: paths.first!)) : nil
        } else { grant = nil }
        self.showDesktopAlert(alert, args: approvalArgs, trust: grant) { response in
          choice?.close()
          guard response == .alertSecondButtonReturn, PupuComputerTargets.valid(targets) else {
            result(FlutterError(code: "desktop_denied", message: "操作已取消或目标变化，本轮电脑控制已停止。", details: nil)); return
          }
          result(["approved": true, "targets": targets])
        }
      case "desktopValidateTool":
        guard let args = call.arguments as? [String: Any], let targets = args["targets"] as? [[String: Any]], PupuComputerTargets.valid(targets) else {
          result(FlutterError(code: "desktop_target", message: "电脑操作目标已变化，未继续执行。", details: nil)); return
        }
        result(true)
      case "desktopConfirmAction":
        guard let args = call.arguments as? [String: Any], let rawPid = args["pid"] as? Int,
              rawPid > 0, rawPid <= Int(Int32.max), let bundle = args["bundleId"] as? String,
              let windowId = args["windowId"] as? Int, self.desktopControlWindows[pid_t(rawPid)] == windowId,
              self.desktopReadApprovals[pid_t(rawPid)] == bundle,
              let app = NSRunningApplication(processIdentifier: pid_t(rawPid)), !app.isTerminated, app.bundleIdentifier == bundle,
              let action = args["action"] as? String, ["click", "open", "type_text", "press_key", "scroll"].contains(action),
              let element = args["element"] as? String, element.count <= 500 else {
          result(FlutterError(code: "desktop_target", message: "原窗口控制已结束或目标不正确，本次不会执行。", details: nil)); return
        }
        let names = ["click": "点击", "open": "打开文件或文件夹", "type_text": "输入文字", "press_key": "按键", "scroll": "滚动"]
        let alert = NSAlert()
        alert.messageText = "允许 Pupu 执行这一步？"
        alert.informativeText = "应用：\(app.localizedName ?? bundle) · 窗口 #\(windowId)\n操作：\(names[action] ?? action)\n请核对下方目标及内容，确认后立即执行；不会自动重复执行。不想继续可点取消，本次窗口控制会结束。"
        let preview = NSTextView(frame: NSRect(x: 0, y: 0, width: 460, height: 145))
        preview.isEditable = false
        preview.font = NSFont.systemFont(ofSize: 13)
        let extra = action == "type_text" ? "\n输入内容：\n\(String((args["text"] as? String ?? "").prefix(4000)))" : action == "press_key" ? "\n按键：\(args["key"] as? String ?? "")" : action == "scroll" ? "\n方向：\(args["direction"] as? String ?? "")，步数：\(args["amount"] as? Int ?? 3)" : ""
        preview.string = "目标元素：\(element)\(extra)"
        let scroll = NSScrollView(frame: preview.frame)
        scroll.hasVerticalScroller = true; scroll.documentView = preview
        alert.accessoryView = scroll
        alert.addButton(withTitle: "取消"); alert.addButton(withTitle: "执行这一步")
        self.showDesktopAlert(alert, args: args, trust: self.applicationGrant(bundle, provider: args["provider"] as? String ?? "当前服务商", path: app.bundleURL)) { response in
          guard response == .alertSecondButtonReturn, !app.isTerminated,
                self.desktopControlWindows[pid_t(rawPid)] == windowId else {
            result(FlutterError(code: "desktop_denied", message: "这一步已取消，本次窗口控制已结束，不会执行。", details: nil)); return
          }
          result(true)
        }
      case "desktopValidateTarget", "desktopReleaseTarget":
        guard let args = call.arguments as? [String: Any], let rawPid = args["pid"] as? Int,
              rawPid > 0, rawPid <= Int(Int32.max), let bundle = args["bundleId"] as? String else {
          result(FlutterError(code: "desktop_target", message: "桌面读取目标无效。", details: nil)); return
        }
        let pid = pid_t(rawPid)
        if call.method == "desktopReleaseTarget" { self.desktopReadApprovals.removeValue(forKey: pid); self.desktopControlWindows.removeValue(forKey: pid); result(true); return }
        guard self.desktopReadApprovals[pid] == bundle, let app = NSRunningApplication(processIdentifier: pid),
              !app.isTerminated, app.bundleIdentifier == bundle else {
          result(FlutterError(code: "desktop_target", message: "原应用已退出或本次授权已失效，请重新确认。", details: nil)); return
        }
        result(true)
      case "remoteGrantFolder":
        guard let args = call.arguments as? [String: Any], args["_remoteContext"] is String,
              let path = args["path"] as? String, path.hasPrefix("/") else {
          result(FlutterError(code: "folder", message: "远程文件夹请求无效。", details: nil)); return
        }
        let url = URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL
        guard url.path != "/", url.path != NSHomeDirectory(), !NSHomeDirectory().hasPrefix(url.path + "/"),
              (try? PupuFileAccess.check(url.path, roots: [url.path], protected: PupuStorage.support.path)) != nil,
              (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else {
          result(FlutterError(code: "folder", message: "请选择存在的具体文件夹，不能授权整个磁盘、主目录或 Pupu 数据目录。", details: nil)); return
        }
        let alert = NSAlert(); alert.messageText = "允许 Pupu 访问这个 Mac 文件夹？"
        alert.informativeText = "Mac 路径：\(url.path)\n授权后可以读写此文件夹。命令和电脑操作仍需单独批准。移除授权不会删除文件；macOS 隐私权限首次仍需在 Mac 本机开启。"
        self.remoteAlert(alert, args: args) { response in
          guard response["approved"] as? Bool == true,
                url.resolvingSymlinksInPath().path == url.path,
                (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else {
            result(FlutterError(code: "folder", message: "文件夹授权已取消或路径变化。", details: nil)); return
          }
          do { try self.fileAccess.add([url]); result(self.fileAccess.paths) }
          catch { result(FlutterError(code: "folder", message: "系统未允许访问此文件夹，请在 Mac 检查权限。", details: nil)) }
        }
      case "chooseFolder":
        self.ignoresMouseEvents = false
        NSApp.activate(ignoringOtherApps: true)
        let panel = NSOpenPanel()
        panel.title = "让 Pupu 访问文件夹"
        panel.message = "可按住 Command 多选；新授权会保留已有文件夹。"
        panel.prompt = "授权文件夹"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = true
        panel.begin { response in
          guard response == .OK, !panel.urls.isEmpty else { result(nil); return }
          do { try self.fileAccess.add(panel.urls); result(self.fileAccess.paths) }
          catch { result(FlutterError(code: "folder", message: "所选文件夹没能全部完成授权，已有授权保持不变。", details: nil)) }
        }
      case "chooseAttachments":
        // Same native-panel pattern as folder selection. Binaries are read here and returned
        // as base64 so the Dart side never has to guess a path's format, and the size limit
        // is applied before anything is loaded into memory. Special files and folders are
        // refused by the panel configuration itself.
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        panel.resolvesAliases = false
        guard panel.runModal() == .OK else { result([]); return }
        var chosen: [[String: Any]] = []
        var total = 0
        var seen = 0
        for url in panel.urls {
          seen += 1
          let name = url.lastPathComponent
          // Every refusal is named and explained; nothing is skipped in silence.
          if seen > PupuAttachmentLimits.maxFiles {
            chosen.append(["name": name, "reason": PupuAttachmentLimits.tooMany])
            continue
          }
          let scoped = url.startAccessingSecurityScopedResource()
          defer { if scoped { url.stopAccessingSecurityScopedResource() } }
          // Size is checked BEFORE the file is read: reading a huge file to discover it is huge
          // is exactly the memory blow-up this is meant to prevent. The thresholds themselves live
          // in PupuAttachmentLimits, shared with the pasteboard path.
          guard let values = try? url.resourceValues(forKeys: [.fileSizeKey]), let size = values.fileSize else {
            chosen.append(["name": name, "reason": "读不了这个文件"])
            continue
          }
          if let refusal = PupuAttachmentLimits.refusal(size: size, total: total) {
            chosen.append(["name": name, "reason": refusal])
            continue
          }
          guard let data = try? Data(contentsOf: url), data.count == size else {
            chosen.append(["name": name, "reason": "读取失败或内容大小异常"])
            continue
          }
          let mime = PupuAttachmentLimits.mime(forExtension: url.pathExtension)
          var entry: [String: Any] = [
            "name": name,
            "mime": mime,
            "bytesBase64": data.base64EncodedString(),
          ]
          if mime == "application/pdf" {
            entry.merge(PupuAttachmentLimits.pdfExtraction(data)) { _, new in new }
          }
          total += data.count
          chosen.append(entry)
        }
        result(chosen)
      case "clipboardAttachments":
        // ⌘V on the composer. The pasteboard is inspected for files and images only: plain text is
        // left to the text field itself, which is why this never returns text. Limits match the
        // picker exactly, so pasting cannot be a way around them.
        let board = NSPasteboard.general
        var chosen: [[String: Any]] = []
        var total = 0
        var seen = 0
        let fileURLs = (board.readObjects(forClasses: [NSURL.self],
                                          options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
        for url in fileURLs {
          seen += 1
          let name = url.lastPathComponent
          if seen > PupuAttachmentLimits.maxFiles {
            chosen.append(["name": name, "reason": PupuAttachmentLimits.tooMany])
            continue
          }
          let scoped = url.startAccessingSecurityScopedResource()
          defer { if scoped { url.stopAccessingSecurityScopedResource() } }
          // Measured BEFORE reading, exactly like the picker: a copied URL pointing at a huge file
          // must be refused without first pulling the whole thing into memory. Reading first and
          // judging afterwards is the bug this replaces.
          guard let values = try? url.resourceValues(forKeys: [.fileSizeKey]), let size = values.fileSize else {
            chosen.append(["name": name, "reason": "读不了这个文件"])
            continue
          }
          if let refusal = PupuAttachmentLimits.refusal(size: size, total: total) {
            chosen.append(["name": name, "reason": refusal])
            continue
          }
          guard let data = try? Data(contentsOf: url), data.count == size else {
            chosen.append(["name": name, "reason": "读取失败或内容大小异常"])
            continue
          }
          let mime = PupuAttachmentLimits.mime(forExtension: url.pathExtension)
          var entry: [String: Any] = [
            "name": name,
            "mime": mime,
            "bytesBase64": data.base64EncodedString(),
          ]
          if mime == "application/pdf" {
            entry.merge(PupuAttachmentLimits.pdfExtraction(data)) { _, new in new }
          }
          total += data.count
          chosen.append(entry)
        }
        if fileURLs.isEmpty, let image = NSImage(pasteboard: board), let tiff = image.tiffRepresentation,
           let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) {
          // An image on the pasteboard is already in memory — the pasteboard hands it over — so
          // there is nothing to measure beforehand, and the same limits are applied to it here.
          seen += 1
          if seen > PupuAttachmentLimits.maxFiles {
            chosen.append(["name": "剪贴板图片.png", "reason": PupuAttachmentLimits.tooMany])
          } else if let refusal = PupuAttachmentLimits.refusal(size: png.count, total: total) {
            chosen.append(["name": "剪贴板图片.png", "reason": refusal])
          } else {
            total += png.count
            chosen.append(["name": "剪贴板图片.png", "mime": "image/png", "bytesBase64": png.base64EncodedString()])
          }
        }
        result(chosen)
      case "runActivity":
        // Reference-counted App Nap suppression: one token per requester id, so releasing
        // one id can never end another task's activity. The option deliberately still
        // allows idle system sleep — this reduces the chance of App Nap, it does not
        // promise that work continues while the machine is asleep.
        guard let payload = call.arguments as? [String: Any], let id = payload["id"] as? String else {
          result(FlutterError(code: "activity", message: "缺少任务标识。", details: nil)); return
        }
        if payload["active"] as? Bool == true {
          if self.activityTokens[id] == nil {
            self.activityTokens[id] = ProcessInfo.processInfo.beginActivity(
              options: .userInitiatedAllowingIdleSystemSleep, reason: "Pupu 正在执行任务")
          }
        } else if let token = self.activityTokens.removeValue(forKey: id) {
          ProcessInfo.processInfo.endActivity(token)
        }
        result(self.activityTokens.count)
      case "listFolders":
        result(self.fileAccess.paths)
      case "removeFolder":
        guard let path = call.arguments as? String else {
          result(FlutterError(code: "folder", message: "请选择要移除的授权文件夹。", details: nil)); return
        }
        self.fileAccess.remove(path); self.pruneCommandTrust(); result(self.fileAccess.paths)
      case "clearFolders":
        self.fileAccess.clear(); self.pruneCommandTrust(); result([])
      case "getCommandTrustedFolders":
        self.pruneCommandTrust()
        result(UserDefaults.standard.stringArray(forKey: "pupu.commandTrustedFolders") ?? [])
      case "revokeCommandTrust":
        if let path = call.arguments as? String {
          let folders = UserDefaults.standard.stringArray(forKey: "pupu.commandTrustedFolders") ?? []
          UserDefaults.standard.set(folders.filter { $0 != path }, forKey: "pupu.commandTrustedFolders")
        }
        result(nil)
      case "cancelCommand":
        if let args = call.arguments as? [String: Any], let id = args["commandId"] as? String {
          if self.desktopCancelled.count > 256 { self.desktopCancelled.removeAll() }
          self.desktopCancelled.insert(id)
          if let alert = self.commandAlerts[id] { self.endSheet(alert.window, returnCode: .cancel) }
          self.commandProcesses[id]?.terminate()
        }
        result(true)
      case "operationTrust":
        self.pruneCommandTrust()
        guard let args = call.arguments as? [String: Any], let action = args["action"] as? String else { result(FlutterError(code: "permissions", message: "授权请求不正确。", details: nil)); return }
        if action == "revoke", let id = args["id"] as? String {
          var grants = self.operationTrust; grants.removeValue(forKey: id); self.operationTrust = grants
        } else if action != "list" { result(FlutterError(code: "permissions", message: "授权操作不正确。", details: nil)); return }
        result(self.operationTrust.keys.sorted().map { id -> [String: Any] in
          ["id": id, "label": self.operationTrust[id]?["label"] as? String ?? "已允许的操作", "scope": self.operationTrust[id]?["scope"] as? String ?? ""]
        })
      case "runCommand":
        // These bounds must match the harness tool schema and the command worker:
        // approving a request that the worker would then reject wastes the click.
        // UTF-8 bytes are never fewer than the other layers' counts, so this bound
        // stays the strictest one and can only reject before the sheet is shown.
        guard let args = call.arguments as? [String: Any], let id = args["commandId"] as? String,
              let command = args["command"] as? String, !command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              command.utf8.count <= 8000, let cwd = args["cwd"] as? String,
              let reason = args["reason"] as? String, reason.count <= 300 else {
          result(FlutterError(code: "command", message: "命令请求不正确。", details: nil)); return
        }
        if let rawTimeout = args["timeoutSeconds"], !(rawTimeout is NSNull),
           !((rawTimeout as? Int).map { (1...600).contains($0) } ?? false) {
          result(FlutterError(code: "command", message: "命令超时必须是 1 到 600 之间的整数秒。", details: nil)); return
        }
        let mode = args["execution"] as? String ?? "sandbox"
        guard ["sandbox", "host"].contains(mode) else { result(FlutterError(code: "command", message: "命令执行方式不正确。", details: nil)); return }
        let outside = mode == "host"
        let support = PupuStorage.support.path
        do {
          let directory = try PupuFileAccess.check(cwd, roots: self.fileAccess.paths, protected: support, writing: true)
          guard (try directory.resourceValues(forKeys: [.isDirectoryKey])).isDirectory == true else { throw CocoaError(.fileReadInvalidFileName) }
          let alert = NSAlert()
          alert.messageText = outside ? "允许 Pupu 在沙箱外运行这条命令？" : "允许 Pupu 运行这条命令？"
          alert.informativeText = "目的：\(reason)\n工作目录：\(directory.path)\n\n命令可读取普通文件、访问网络，包括推送代码；只允许写入当前已授权文件夹。隐私凭据和 Pupu 数据受保护。子进程同样受限，不会自动以无限制方式重试。"
          if outside {
            alert.informativeText = "目的：\(reason)\n工作目录：\(directory.path)\n\n以你的 macOS 用户权限运行，不是管理员提权。可访问该用户可访问的文件、网络和系统服务；原文件夹沙箱限制不再生效。系统隐私权限仍可能要求在 Mac 确认。不会自动在沙箱外重试。"
          }
          let commandView = NSTextView(frame: NSRect(x: 0, y: 0, width: 540, height: 130))
          commandView.string = command; commandView.isEditable = false
          commandView.font = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)
          let scroll = NSScrollView(frame: commandView.frame)
          scroll.hasVerticalScroller = true; scroll.documentView = commandView
          alert.accessoryView = scroll
          alert.addButton(withTitle: "取消"); alert.addButton(withTitle: "运行")
          if !outside { alert.addButton(withTitle: "始终允许此文件夹") }
          let trustRoot = self.fileAccess.paths.filter { directory.path == $0 || directory.path.hasPrefix($0 + "/") }.max(by: { $0.count < $1.count })
          self.pruneCommandTrust()
          self.commandAlerts[id] = alert
          if !outside, let root = trustRoot { alert.informativeText += "\n始终允许范围：\(root)" }
          let perform: (NSApplication.ModalResponse) -> Void = { response in
            self.commandAlerts.removeValue(forKey: id)
            guard self.desktopCancelled.remove(id) == nil, response == .alertSecondButtonReturn || response == .alertThirdButtonReturn else { result(["cancelled": true, "output": "用户取消了命令，未执行。"]); return }
            // Revalidate current grants after approval, not only before the prompt.
            do {
              _ = try PupuFileAccess.check(directory.path, roots: self.fileAccess.paths, protected: support, writing: true)
              if !outside, response == .alertThirdButtonReturn, let root = trustRoot, self.fileAccess.paths.contains(root) {
                var folders = UserDefaults.standard.stringArray(forKey: "pupu.commandTrustedFolders") ?? []
                if !folders.contains(root) { folders.append(root) }
                UserDefaults.standard.set(folders, forKey: "pupu.commandTrustedFolders")
              }
              guard let resources = Bundle.main.resourceURL else { throw CocoaError(.fileNoSuchFile) }
              let process = Process(), output = Pipe(), input = Pipe()
              process.executableURL = resources.appendingPathComponent("pupu-runtime/node")
              process.arguments = ["--no-warnings", resources.appendingPathComponent("pupu-harness/command-worker.mjs").path, "--host-worker"]
              process.currentDirectoryURL = directory
              process.environment = ["PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", "HOME": NSHomeDirectory(), "LANG": "en_US.UTF-8"]
              process.standardInput = input; process.standardOutput = output; process.standardError = FileHandle.nullDevice
              var payloadArgs = args
              payloadArgs["execution"] = mode
              payloadArgs["writableRoots"] = self.fileAccess.paths
              payloadArgs["protectedPaths"] = [support]
              let payload = try JSONSerialization.data(withJSONObject: payloadArgs)
              self.commandProcesses[id] = process
              self.commandPipes[id] = input
              try process.run()
              // The initial payload goes FIRST. The worker takes the first line it reads as its
              // command, so writing the sleep frame ahead of it made the worker parse the frame as
              // a command ("命令参数不正确") — proven by the reviewer's A/B: payload first exited 0,
              // frame first exited 1.
              input.fileHandleForWriting.write(payload + Data([10]))
              // Then the inherited sleep, through the same pipe: a worker created while the machine
              // is asleep must not start with a full budget.
              if self.isSleeping {
                Self.writeLifecycle("sleep", to: input.fileHandleForWriting)
              }
              self.fileQueue.async {
                let data = output.fileHandleForReading.readDataToEndOfFile()
                process.waitUntilExit()
                try? input.fileHandleForWriting.close()
                let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                DispatchQueue.main.async {
                  self.commandProcesses.removeValue(forKey: id)
                  self.commandPipes.removeValue(forKey: id)
                  if let value = value { result(value) }
                  else {
                    let reason = process.terminationReason == .uncaughtSignal ? "信号" : "退出码"
                    result(FlutterError(code: "command", message: "命令工作进程未返回完整结果（\(reason) \(process.terminationStatus)）。命令可能已经执行，请先核对结果，勿自动重试。", details: nil))
                  }
                }
              }
            } catch {
              self.commandProcesses.removeValue(forKey: id)
              // The map entry goes too: leaving it behind would let a later sleep frame look up a
              // worker that never started. The pipe handle itself is declared inside the do-block
              // above and is out of scope here, so that part still relies on the OS reclaiming it
              // (the process never started).
              self.commandPipes.removeValue(forKey: id)
              result(FlutterError(code: "command", message: "命令启动失败，请检查工作目录授权与系统权限。", details: nil))
            }
          }
          let trusted = UserDefaults.standard.stringArray(forKey: "pupu.commandTrustedFolders") ?? []
          if outside {
            var approvalArgs: [String: Any] = ["requestId": id, "command": command, "cwd": directory.path, "execution": mode]
            if let remote = args["_remoteContext"] { approvalArgs["_remoteContext"] = remote }
            let persistedRoot = PupuPersistentGrant.matchingProjectRoot(directory.path, roots: self.fileAccess.paths, grants: self.operationTrust)
            let grant = PupuPersistentGrant.matchingProjects(directory.path, roots: self.fileAccess.paths, grants: self.operationTrust)
              ?? (persistedRoot.map { PupuPersistentGrant.project($0) })
              ?? PupuPersistentGrant.projects(self.fileAccess.paths)
            self.showDesktopAlert(alert, args: approvalArgs, trust: grant, completion: perform)
          } else if args["_remoteContext"] is String {
            // A folder the user already trusted (from the Mac or from the phone) skips the phone
            // prompt, exactly as it skips the Mac sheet.
            if let root = trustRoot, trusted.contains(root) {
              perform(.alertSecondButtonReturn)
            } else {
              self.remoteAlert(alert, args: args, folder: trustRoot, canTrust: trustRoot != nil) { response in
                guard response["approved"] as? Bool == true else { perform(.cancel); return }
                // "Always allow this folder" chosen on the phone lands in the same list as one
                // chosen on the Mac: same pruning, same settings switch, revocable there.
                if response["trust"] as? Bool == true, trustRoot != nil { perform(.alertThirdButtonReturn) }
                else { perform(.alertSecondButtonReturn) }
              }
            }
          }
          else if let root = trustRoot, trusted.contains(root) { perform(.alertSecondButtonReturn) }
          else { self.ignoresMouseEvents = false; NSApp.activate(ignoringOtherApps: true); alert.beginSheetModal(for: self, completionHandler: perform) }
        } catch { result(FlutterError(code: "command", message: "命令工作目录未授权或不可用。", details: nil)) }
      case "fileOp":
        guard let args = call.arguments as? [String: Any] else { result(FlutterError(code: "file", message: "文件请求不正确。", details: nil)); return }
        let roots = self.fileAccess.paths
        let support = PupuStorage.support.resolvingSymlinksInPath().path
        self.fileQueue.async {
          do {
            let value = try PupuFileAccess.operation(args, roots: roots, protected: support)
            DispatchQueue.main.async { result(value) }
          } catch {
            let error = error as NSError
            let code = error.domain == NSCocoaErrorDomain && [NSFileReadNoSuchFileError, NSFileNoSuchFileError].contains(error.code) ? "ENOENT" : "file"
            DispatchQueue.main.async { result(FlutterError(code: code, message: "文件操作失败（\(error.domain):\(error.code)）：请检查文件夹授权、路径和文件状态。", details: nil)) }
          }
        }
      case "getKey":
        self.credentialQueue.async {
          var request = query
          request[kSecReturnData as String] = true
          request[kSecMatchLimit as String] = kSecMatchLimitOne
          var item: CFTypeRef?
          let status = SecItemCopyMatching(request as CFDictionary, &item)
          let key = (item as? Data).flatMap { String(data: $0, encoding: .utf8) }
          DispatchQueue.main.async {
            if status == errSecItemNotFound { result(nil) }
            else if status == errSecSuccess { result(key) }
            else { result(FlutterError(code: "keychain", message: "暂时无法读取密钥，请完成系统钥匙串授权。", details: nil)) }
          }
        }
      case "saveKey":
        guard let key = call.arguments as? String, let bytes = key.data(using: .utf8) else {
          result(FlutterError(code: "keychain", message: "密钥格式不正确。", details: nil)); return
        }
        var status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: bytes] as CFDictionary)
        if status == errSecItemNotFound {
          var item = query
          item[kSecValueData as String] = bytes
          item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
          status = SecItemAdd(item as CFDictionary, nil)
        }
        result(status == errSecSuccess ? nil : FlutterError(code: "keychain", message: "密钥未能保存。", details: nil))
      default: result(FlutterMethodNotImplemented)
      }
    }
    channel = FlutterMethodChannel(name: "pupu/desktop", binaryMessenger: controller.engine.binaryMessenger)
    channel?.setMethodCallHandler { [weak self] call, result in
      guard let self = self else { result(nil); return }
      switch call.method {
      case "getDisplaySettings":
        result(self.displaySettings())
      case "setDisplayMode":
        guard let mode = call.arguments as? String, ["desktop", "island"].contains(mode) else {
          result(FlutterError(code: "DISPLAY_MODE", message: "显示模式不正确", details: nil)); return
        }
        self.speechInput.cancel()
        if mode != self.displayMode {
          if mode == "island" { self.desktopFrame = self.frame }
          self.displayMode = mode
          UserDefaults.standard.set(mode, forKey: "displayMode")
          self.dockedOrigin = nil; self.dockScreen = nil; self.chatReturnOrigin = nil
          self.clearDockClip()
          if mode == "island" { self.placeIsland() }
          else if !self.expandedMode {
            self.level = .floating
            self.setContentSize(NSSize(width: 380, height: 524))
            if let original = self.desktopFrame { self.setFrame(original, display: true) }
            else { self.returnHome() }
          }
        }
        result(self.displaySettings())
      case "setExpanded":
        self.setExpandedMode(call.arguments as? Bool == true)
        result(nil)
      case "setRegions":
        if self.expandedMode { self.ignoresMouseEvents = false; result(nil); return }
        let args = call.arguments as? [String: Any]
        let open = args?["chat"] as? Bool ?? false
        if let pet = args?["petBounds"] as? [String: Double],
           let x = pet["x"], let y = pet["y"], let w = pet["w"], let h = pet["h"] {
          self.petBounds = NSRect(x: x, y: y, width: w, height: h)
        }
        if self.displayMode == "island" {
          self.chatOpen = open
          self.regions = args?["regions"] as? [[String: Any]] ?? []
          self.placeIsland()
          self.ignoresMouseEvents = false
          result(nil); return
        }
        if open && !self.chatOpen {
          self.chatReturnOrigin = self.dockedOrigin
          self.clearDockClip()
          self.bringChatOnscreen()
        } else if !open && self.chatOpen, let origin = self.chatReturnOrigin {
          self.setFrameOrigin(origin)
          self.applyDockClip()
          self.chatReturnOrigin = nil
        }
        self.chatOpen = open
        self.regions = args?["regions"] as? [[String: Any]] ?? []
        self.updatePointer()
        result(nil)
      case "prepareChat":
        if self.expandedMode || self.displayMode == "island" { result(nil); return }
        self.chatReturnOrigin = self.dockedOrigin
        self.openingChat = true
        self.ignoresMouseEvents = false
        self.channel?.invokeMethod("releaseDockClip", arguments: nil)
        let start = self.frame.origin
        let body = PupuDesktopGeometry.bodyRect(origin: start, windowHeight: self.frame.height, pet: self.petBounds)
        let targetScreen = NSScreen.screens.first(where: { $0.frame.contains(NSPoint(x: body.midX, y: body.midY)) }) ?? self.screen ?? NSScreen.main
        let target = targetScreen.map { PupuDesktopGeometry.chatOrigin(start, size: self.frame.size, screen: $0.visibleFrame) } ?? start
        if hypot(target.x - start.x, target.y - start.y) < 1 {
          self.clearDockClip()
          self.openingChat = false
          result(nil)
        } else {
          let began = ProcessInfo.processInfo.systemUptime
          let timer = Timer(timeInterval: 1.0 / 60.0, repeats: true) { [weak self] timer in
            guard let self = self else { timer.invalidate(); result(nil); return }
            let t = min(1, (ProcessInfo.processInfo.systemUptime - began) / 0.24)
            let eased = 1 - pow(1 - t, 3)
            self.setFrameOrigin(NSPoint(x: start.x + (target.x - start.x) * eased,
                                       y: start.y + (target.y - start.y) * eased))
            if t >= 1 {
              timer.invalidate()
              self.transitionTimer = nil
              self.setFrameOrigin(target)
              self.clearDockClip()
              self.openingChat = false
              result(nil)
            }
          }
          self.transitionTimer = timer
          RunLoop.main.add(timer, forMode: .common)
        }
      case "showNotice":
        self.orderFrontRegardless()
        self.channel?.invokeMethod("setPaused", arguments: false)
        result(nil)
      case "openExternalLink":
        guard let value = call.arguments as? String, let url = URL(string: value),
              ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
              url.host != nil, url.user == nil, url.password == nil else {
          result(FlutterError(code: "INVALID_LINK", message: "无法打开这个链接", details: nil)); return
        }
        NSWorkspace.shared.open(url)
        result(nil)
      case "getVoiceSettings":
        result(["shortcut": self.voiceShortcut, "longPress": self.longPressVoice])
      case "setVoiceSettings":
        guard let args = call.arguments as? [String: Any], let shortcut = args["shortcut"] as? String,
              ["control", "option", "controlOption", "controlShift", "commandOption", "off"].contains(shortcut),
              let longPress = args["longPress"] as? Bool else {
          result(FlutterError(code: "VOICE_SETTINGS", message: "快捷键设置不正确", details: nil)); return
        }
        self.speechInput.cancel()
        self.voiceShortcut = shortcut; self.longPressVoice = longPress
        self.shortcutHold = PupuHoldShortcut(cancelled: true)
        UserDefaults.standard.set(shortcut, forKey: "voiceShortcut")
        UserDefaults.standard.set(longPress, forKey: "longPressVoice")
        result(nil)
      case "startSpeechInput":
        guard let id = call.arguments as? Int else { result(false); return }
        self.speechInput.start(id: id, completion: result)
      case "stopSpeechInput":
        self.speechInput.stop(); result(nil)
      case "cancelSpeechInput":
        self.speechInput.cancel(); result(nil)
      case "openSpeechSettings":
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition")!)
        result(nil)
      case "focusChat":
        if !self.expandedMode { self.bringChatOnscreen() }
        self.ignoresMouseEvents = false
        NSApp.activate(ignoringOtherApps: true)
        self.makeKeyAndOrderFront(nil)
        // Complete after AppKit's activation turn, then Flutter attaches its
        // text input client. Do not replace Flutter's own first responder.
        DispatchQueue.main.async { result(nil) }
      default: result(FlutterMethodNotImplemented)
      }
    }
    speechInput.event = { [weak self] value in self?.channel?.invokeMethod("speechEvent", arguments: value) }
    voiceShortcut = UserDefaults.standard.string(forKey: "voiceShortcut") ?? "control"
    longPressVoice = UserDefaults.standard.object(forKey: "longPressVoice") as? Bool ?? true
    displayMode = UserDefaults.standard.string(forKey: "displayMode") == "island" ? "island" : "desktop"
    if displayMode == "island" { placeIsland() }
    screenObserver = NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
      guard let self = self, self.displayMode == "island" else { return }
      self.placeIsland()
      self.channel?.invokeMethod("islandGeometry", arguments: self.displaySettings())
    }
    // Each event carries a monotonic generation so the receiving side can drop stale or
    // out-of-order events; the timestamp is for diagnostics only and is never used to
    // decide whether the machine slept.
    sleepObserver = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.willSleepNotification, object: nil, queue: .main
    ) { [weak self] _ in
      guard let self = self else { return }
      self.sleepGeneration += 1
      self.isSleeping = true
      for (id, pipe) in self.commandPipes where self.commandProcesses[id]?.isRunning == true {
        Self.writeLifecycle("sleep", to: pipe.fileHandleForWriting)
      }
      self.channel?.invokeMethod("sleepLifecycle", arguments: [
        "phase": "sleep",
        "at": Int(Date().timeIntervalSince1970 * 1000),
        "generation": self.sleepGeneration,
      ])
    }
    wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
    ) { [weak self] _ in
      guard let self = self else { return }
      self.sleepGeneration += 1
      self.isSleeping = false
      for (id, pipe) in self.commandPipes where self.commandProcesses[id]?.isRunning == true {
        Self.writeLifecycle("wake", to: pipe.fileHandleForWriting)
      }
      self.channel?.invokeMethod("sleepLifecycle", arguments: [
        "phase": "wake",
        "at": Int(Date().timeIntervalSince1970 * 1000),
        "generation": self.sleepGeneration,
      ])
    }
    installMenu()
    pointerMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseDragged, .leftMouseUp]) { [weak self] event in
      if let self = self, event.window === self { self.handlePointerEvent(event) }
      return event
    }
    pointerTimer = Timer(timeInterval: 1.0 / 60.0, repeats: true) { [weak self] _ in self?.updatePointer(); self?.updateVoiceShortcut(); self?.updatePetHold() }
    RunLoop.main.add(pointerTimer!, forMode: .common)
    orderFrontRegardless()
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
      guard let self = self else { return }
      diagnostic("visible=\(isVisible) panel=\(frame.size) content=\(contentView?.frame.size ?? .zero) hitRegions=\(regions.count)")
    }
  }

  // Release builds stay silent by default. Set the Pupu diagnostic default when
  // dragging or geometry has to be inspected on a real desktop.
  private func diagnostic(_ message: @autoclosure () -> String) {
    guard UserDefaults.standard.bool(forKey: "pupu.diagnosticLogging") else { return }
    print("[pupu] \(message())")
    fflush(stdout)
  }

  private func islandScreen() -> NSScreen? {
    NSScreen.screens.first(where: { $0.safeAreaInsets.top > 0 }) ?? NSScreen.main ?? NSScreen.screens.first
  }

  private func displaySettings() -> [String: Any] {
    let target = islandScreen()
    let inset = target?.safeAreaInsets.top ?? 0
    let notch = target.flatMap { screen -> CGFloat? in
      guard let left = screen.auxiliaryTopLeftArea, let right = screen.auxiliaryTopRightArea else { return nil }
      return max(0, right.minX - left.maxX)
    } ?? 0
    return ["mode": displayMode, "topInset": inset, "notchWidth": notch,
      "barHeight": inset > 0 ? inset : max(22, NSStatusBar.system.thickness)]
  }

  private func placeIsland() {
    guard displayMode == "island", !expandedMode, let target = islandScreen() else { return }
    transitionTimer?.invalidate(); transitionTimer = nil; openingChat = false
    let info = displaySettings()
    let frame = PupuIslandGeometry.frame(screen: target.frame, topInset: info["topInset"] as? CGFloat ?? 0,
      notchWidth: info["notchWidth"] as? CGFloat ?? 0, open: chatOpen, barHeight: info["barHeight"] as? CGFloat ?? 24)
    level = .statusBar
    collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    setFrame(frame, display: true)
    ignoresMouseEvents = false
  }

  private func setExpandedMode(_ expanded: Bool) {
    guard expanded != expandedMode else { return }
    transitionTimer?.invalidate()
    transitionTimer = nil
    openingChat = false
    if expanded {
      compactFrame = frame
      expandedMode = true
      clearDockClip()
      styleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
      titleVisibility = .hidden
      titlebarAppearsTransparent = true
      toolbar = nil
      contentMinSize = NSSize(width: 740, height: 560)
      isOpaque = true
      backgroundColor = .windowBackgroundColor
      hasShadow = true
      level = .normal
      collectionBehavior = [.managed, .fullScreenNone]
      let visible = screen?.visibleFrame ?? NSScreen.main!.visibleFrame
      let size = NSSize(width: min(1060, visible.width - 40), height: min(760, visible.height - 40))
      let target = expandedFrame ?? NSRect(x: visible.midX - size.width / 2, y: visible.midY - size.height / 2, width: size.width, height: size.height)
      setFrame(target, display: true)
      ignoresMouseEvents = false
      makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
    } else {
      expandedFrame = frame
      expandedMode = false
      contentMinSize = .zero
      styleMask = [.borderless]
      titlebarAppearsTransparent = false
      isOpaque = false
      backgroundColor = .clear
      hasShadow = false
      level = .floating
      collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
      setContentSize(NSSize(width: 380, height: 524))
      if let compact = compactFrame { setFrame(compact, display: true) }
      if displayMode == "island" { placeIsland() }
      else if chatOpen { clearDockClip() } else { applyDockClip() }
      updatePointer()
    }
  }

  override func close() {
    // Accessibility and some native close actions call close() directly instead
    // of performClose(_:). Both paths must keep the desktop companion alive.
    if expandedMode {
      setExpandedMode(false)
      channel?.invokeMethod("setExpanded", arguments: false)
    } else { super.close() }
  }

  override func performClose(_ sender: Any?) {
    if expandedMode {
      setExpandedMode(false)
      channel?.invokeMethod("setExpanded", arguments: false)
    } else { super.performClose(sender) }
  }

  private func beginPointerDrag(at point: NSPoint) {
    ignoresMouseEvents = false
    dragOrigin = point
    dragWindowOrigin = frame.origin
    dragMoved = false
    petHold = PupuHoldShortcut()
    _ = petHold.update(held: true, count: 0, time: ProcessInfo.processInfo.systemUptime)
  }

  private func updatePetHold() {
    guard dragOrigin != nil else { return }
    let change = petHold.update(held: longPressVoice && !expandedMode, count: dragMoved ? 1 : 0, time: ProcessInfo.processInfo.systemUptime)
    if change == 1 { channel?.invokeMethod("beginPetVoice", arguments: nil) }
    if change == -1 { channel?.invokeMethod("endPetVoice", arguments: nil) }
  }

  private func handlePointerEvent(_ event: NSEvent) {
    // A hold can open/reposition the chat before mouse-up; release must still finish it.
    if event.type == .leftMouseUp {
      if petHold.update(held: false, count: 0, time: ProcessInfo.processInfo.systemUptime) == -1 {
        channel?.invokeMethod("endPetVoice", arguments: nil)
      }
      finishDrag()
      return
    }
    guard !openingChat else { return }
    if expandedMode {
      let point = NSPoint(x: event.locationInWindow.x, y: frame.height - event.locationInWindow.y)
      let dragHandle = NSRect(x: PupuExpandedGeometry.dragHandleX, y: 0,
                              width: PupuExpandedGeometry.dragHandleWidth,
                              height: PupuExpandedGeometry.dragHandleHeight)
      if event.type == .leftMouseDown && dragHandle.contains(point) {
        performDrag(with: event)
      }
      return
    }
    if displayMode == "island" {
      let point = NSPoint(x: event.locationInWindow.x, y: frame.height - event.locationInWindow.y)
      let height = displaySettings()["barHeight"] as? CGFloat ?? 24
      if event.type == .leftMouseDown && point.y >= 0 && point.y < height {
        beginPointerDrag(at: convertPoint(toScreen: event.locationInWindow))
      } else if event.type == .leftMouseDragged { moveWithPointer(to: convertPoint(toScreen: event.locationInWindow)) }
      return
    }
    if event.type == .leftMouseDown {
      let point = NSPoint(x: event.locationInWindow.x, y: frame.height - event.locationInWindow.y)
      if petBounds.contains(point) { beginPointerDrag(at: convertPoint(toScreen: event.locationInWindow)) }
    } else if event.type == .leftMouseDragged {
      moveWithPointer(to: convertPoint(toScreen: event.locationInWindow))
    }
  }

  private func moveWithPointer(to mouse: NSPoint) {
    guard !petHold.fired, let start = dragOrigin, let origin = dragWindowOrigin else { return }
    guard hypot(mouse.x - start.x, mouse.y - start.y) > (displayMode == "island" ? 8 : 3) || dragMoved else { return }
    if displayMode == "island" { dragMoved = true; return }
    if !dragMoved {
      dockedOrigin = nil
      dockScreen = nil
      chatReturnOrigin = nil
      clearDockClip()
      if chatOpen {
        chatOpen = false
        channel?.invokeMethod("closeChat", arguments: nil)
      }
    }
    dragMoved = true
    let proposed = NSPoint(x: origin.x + mouse.x - start.x, y: origin.y + mouse.y - start.y)
    let targetScreen = NSScreen.screens.first(where: { $0.frame.contains(mouse) }) ?? screen
    if let bounds = targetScreen?.visibleFrame {
      setFrameOrigin(PupuDesktopGeometry.dragOrigin(proposed, windowHeight: frame.height, pet: petBounds, screen: bounds))
    } else { setFrameOrigin(proposed) }
  }

  private func finishDrag() {
    guard dragOrigin != nil else { return }
    dragOrigin = nil
    dragWindowOrigin = nil
    guard dragMoved else { return }
    dragMoved = false
    if displayMode == "island" { return }
    diagnostic("drag ended at \(frame.origin)")
    guard !chatOpen else { bringChatOnscreen(); return }
    let body = PupuDesktopGeometry.bodyRect(origin: frame.origin, windowHeight: frame.height, pet: petBounds)
    let targetScreen = NSScreen.screens.first(where: { $0.frame.contains(NSPoint(x: body.midX, y: body.midY)) }) ?? screen
    guard let bounds = targetScreen?.visibleFrame,
          let target = PupuDesktopGeometry.snapOrigin(frame.origin, windowHeight: frame.height, pet: petBounds, screen: bounds) else { return }
    dockedOrigin = target
    dockScreen = targetScreen
    diagnostic("dock target \(target)")
    // AppKit's implicit origin animation can leave a borderless offscreen window at its old origin.
    // Commit placement first, then switch to the dedicated peek pose at that exact boundary.
    setFrameOrigin(target)
    applyDockClip()
    diagnostic("dock placed \(frame.origin)")
  }

  private func clearDockClip() {
    channel?.invokeMethod("setDockClip", arguments: nil)
  }

  private func applyDockClip() {
    guard let bounds = dockScreen?.visibleFrame, dockedOrigin != nil else { return }
    let origin = frame.origin
    // Clip at the usable desktop boundary, including menu bar, Dock and adjoining displays.
    channel?.invokeMethod("setDockClip", arguments: [
      "x": bounds.minX - origin.x,
      "y": origin.y + frame.height - bounds.maxY,
      "w": bounds.width, "h": bounds.height,
      "side": abs(origin.x + petBounds.midX - bounds.minX) < abs(origin.x + petBounds.midX - bounds.maxX) ? "left" : "right"
    ])
  }

  private func bringChatOnscreen() {
    if displayMode == "island" { placeIsland(); return }
    let body = PupuDesktopGeometry.bodyRect(origin: frame.origin, windowHeight: frame.height, pet: petBounds)
    let targetScreen = NSScreen.screens.first(where: { $0.frame.contains(NSPoint(x: body.midX, y: body.midY)) }) ?? screen ?? NSScreen.main
    if let bounds = targetScreen?.visibleFrame {
      setFrameOrigin(PupuDesktopGeometry.chatOrigin(frame.origin, size: frame.size, screen: bounds))
    }
  }

  private func updatePointer() {
    guard isVisible else { return }
    if expandedMode || displayMode == "island" { ignoresMouseEvents = false; return }
    let mouse = NSEvent.mouseLocation
    if openingChat { ignoresMouseEvents = false; return }
    if dragOrigin != nil {
      // Native mouse-up owns drag completion. Polling button state can finish a drag too early.
      ignoresMouseEvents = false
      return
    }
    if chatOpen {
      // An open input card is a normal interactive window. Keep it mouse-active
      // so fast pointer moves followed by clicks cannot race click-through.
      ignoresMouseEvents = false
      return
    }
    if dockedOrigin != nil, let bounds = dockScreen?.visibleFrame, !bounds.contains(mouse) {
      ignoresMouseEvents = true
      return
    }
    let point = NSPoint(x: mouse.x - frame.minX, y: frame.maxY - mouse.y)
    let hit = regions.contains { region in
      guard let x = region["x"] as? Double, let y = region["y"] as? Double,
            let width = region["w"] as? Double, let height = region["h"] as? Double else { return false }
      let rect = NSRect(x: x, y: y, width: width, height: height)
      if region["ellipse"] as? Bool == true {
        let dx = (point.x - rect.midX) / (width / 2)
        let dy = (point.y - rect.midY) / (height / 2)
        return dx * dx + dy * dy <= 1
      }
      return rect.contains(point)
    }
    if ignoresMouseEvents == hit { ignoresMouseEvents = !hit }
  }

  private func updateVoiceShortcut() {
    let masks: [String: NSEvent.ModifierFlags] = ["control": .control, "option": .option,
      "controlOption": [.control, .option], "controlShift": [.control, .shift], "commandOption": [.command, .option]]
    let flags = NSEvent.modifierFlags.intersection([.control, .option, .command, .shift])
    let held = masks[voiceShortcut].map { flags == $0 } ?? false
    let count = CGEventSource.counterForEventType(.combinedSessionState, eventType: .keyDown)
    let change = shortcutHold.update(held: held, count: count, time: ProcessInfo.processInfo.systemUptime)
    if change == 1 { channel?.invokeMethod("beginVoice", arguments: nil) }
    if change == -1 { channel?.invokeMethod("endVoice", arguments: nil) }
  }

  private func installMenu() {
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    statusItem?.button?.title = "pupu"
    statusItem?.button?.toolTip = "你的桌面小伙伴"
    let menu = NSMenu()
    for (title, action) in [("找 pupu 聊聊", #selector(openChat)), ("设置", #selector(openSettings)), ("隐藏 pupu", #selector(toggleVisible)), ("把 pupu 带回角落", #selector(returnHome))] {
      let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
      item.target = self
      menu.addItem(item)
    }
    menu.addItem(.separator())
    let quit = NSMenuItem(title: "退出 pupu", action: #selector(quitApp), keyEquivalent: "q")
    quit.target = self
    menu.addItem(quit)
    statusItem?.menu = menu
  }

  /// The menu title has to follow the window no matter which entrance brought it back:
  /// 找 pupu 聊聊 / 设置 / 带回角落 all make it visible too, and a stale 「显示 pupu」 would
  /// then hide a window the user is looking at.
  private func syncVisibilityMenu() {
    statusItem?.menu?.items
      .first { $0.action == #selector(toggleVisible) }?.title = isVisible ? "隐藏 pupu" : "显示 pupu"
  }

  @objc private func openChat() {
    orderFrontRegardless()
    syncVisibilityMenu()
    channel?.invokeMethod("setPaused", arguments: false)
    channel?.invokeMethod("openChat", arguments: nil)
  }

  @objc private func openSettings() {
    orderFrontRegardless()
    syncVisibilityMenu()
    channel?.invokeMethod("openSettings", arguments: nil)
  }

  @objc private func toggleVisible() {
    // Hide/show only. This used to also call setPaused, which stopped the companion's clock
    // and made the app look as if it had been shut down rather than tucked away.
    if isVisible { speechInput.cancel(); orderOut(nil) } else { orderFrontRegardless() }
    syncVisibilityMenu()
  }

  @objc private func returnHome() {
    if expandedMode {
      setExpandedMode(false)
      channel?.invokeMethod("setExpanded", arguments: false)
    }
    if displayMode == "island" {
      placeIsland()
      orderFrontRegardless()
      syncVisibilityMenu()
      return
    }
    dockedOrigin = nil
    dockScreen = nil
    chatReturnOrigin = nil
    clearDockClip()
    if let visible = NSScreen.main?.visibleFrame {
      setFrameOrigin(NSPoint(x: visible.maxX - 390, y: visible.minY + 20))
    }
    orderFrontRegardless()
    syncVisibilityMenu()
    channel?.invokeMethod("setPaused", arguments: false)
  }

  @objc private func quitApp() { NSApp.terminate(nil) }

  deinit {
    speechInput.cancel()
    pointerTimer?.invalidate()
    transitionTimer?.invalidate()
    if let monitor = pointerMonitor { NSEvent.removeMonitor(monitor) }
    if let observer = screenObserver { NotificationCenter.default.removeObserver(observer) }
    if let observer = sleepObserver { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
    if let observer = wakeObserver { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
    // Release every activity we still hold: a window that closes mid-task must not leave
    // the process napping-suppressed, and nothing may leak across launches.
    for token in activityTokens.values { ProcessInfo.processInfo.endActivity(token) }
    activityTokens.removeAll()
  }
}

// Apple Speech recognition with app-owned capture and no system Dictation UI.
// Audio stays in memory. This implementation requires on-device recognition.
final class PupuSpeechInput {
  var event: (([String: Any]) -> Void)?
  private var recognizer: SFSpeechRecognizer?
  private var engine: AVAudioEngine?
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var token: UUID?
  private var sessionID = 0
  private var timeout: Timer?
  private var tapped = false
  private var recording = false

  func start(id: Int, completion: @escaping FlutterResult) {
    cancel()
    let current = UUID()
    token = current
    sessionID = id
    // Resolve permissions on main; a released hold must never start recording later.
    SFSpeechRecognizer.requestAuthorization { [weak self] status in
      DispatchQueue.main.async {
        guard let self = self, self.token == current else { completion(false); return }
        guard status == .authorized else {
          self.cancel()
          completion(FlutterError(code: "SPEECH_PERMISSION", message: "请在系统隐私设置中允许 Pupu 使用语音识别。", details: nil))
          return
        }
        AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
          DispatchQueue.main.async {
            guard let self = self, self.token == current else { completion(false); return }
            guard granted else {
              self.cancel()
              completion(FlutterError(code: "MIC_PERMISSION", message: "请在系统隐私设置中允许 Pupu 使用麦克风。", details: nil))
              return
            }
            self.begin(current: current, completion: completion)
          }
        }
      }
    }
  }

  private func begin(current: UUID, completion: @escaping FlutterResult) {
    let language = Locale.preferredLanguages.first ?? Locale.current.identifier
    let locale = Locale(identifier: language.hasPrefix("zh") ? "zh-CN" : language)
    guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.isAvailable,
          recognizer.supportsOnDeviceRecognition else {
      cancel()
      completion(FlutterError(code: "SPEECH_UNAVAILABLE", message: "当前语言的系统离线语音识别不可用，请检查系统语音资源和麦克风。", details: nil))
      return
    }
    self.recognizer = recognizer
    let audio = AVAudioEngine()
    let input = audio.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else {
      cancel()
      completion(FlutterError(code: "MIC_UNAVAILABLE", message: "没有可用的麦克风，请检查系统声音输入。", details: nil))
      return
    }
    let buffer = SFSpeechAudioBufferRecognitionRequest()
    buffer.shouldReportPartialResults = true
    buffer.requiresOnDeviceRecognition = true
    buffer.taskHint = .dictation
    buffer.contextualStrings = ["Pupu", "噗噗"]
    engine = audio
    request = buffer
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { samples, _ in
      buffer.append(samples)
    }
    tapped = true
    task = recognizer.recognitionTask(with: buffer) { [weak self] result, error in
      DispatchQueue.main.async {
        guard let self = self, self.token == current else { return }
        if let result = result {
          self.event?(["id": self.sessionID, "text": result.bestTranscription.formattedString])
          if result.isFinal { self.cancel(); return }
        }
        if error != nil {
          let wasRecording = self.recording
          let id = self.sessionID
          self.cancel()
          if wasRecording { self.event?(["id": id, "error": "语音识别已停止，请重试。已识别的文字会保留。"] ) }
        }
      }
    }
    do {
      audio.prepare()
      try audio.start()
      recording = true
      event?(["id": sessionID, "recording": true])
      timeout = Timer.scheduledTimer(withTimeInterval: 55, repeats: false) { [weak self] _ in self?.stop() }
      completion(true)
    } catch {
      cancel()
      completion(FlutterError(code: "MIC_START", message: "麦克风未能启动，请检查输入设备后重试。", details: nil))
    }
  }

  private func stopCapture() {
    timeout?.invalidate(); timeout = nil
    if let audio = engine {
      audio.stop()
      if tapped { audio.inputNode.removeTap(onBus: 0); tapped = false }
    }
    engine = nil
    if recording { event?(["id": sessionID, "recording": false]) }
    recording = false
  }

  func stop() {
    guard token != nil else { return }
    guard engine != nil else { cancel(); return }
    stopCapture()
    request?.endAudio()
    // Retain the task briefly for the final transcript after the microphone stops.
    timeout = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { [weak self] _ in self?.cancel() }
  }

  func cancel() {
    token = nil
    stopCapture()
    task?.cancel(); task = nil
    request = nil
    recognizer = nil
  }

  deinit { cancel() }
}
