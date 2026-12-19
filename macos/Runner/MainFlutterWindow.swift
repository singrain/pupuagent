import Cocoa
import SwiftUI
import CryptoKit
import FlutterMacOS
import PDFKit
import Security
import Speech
import AVFoundation
// The screen permission request API lives in ApplicationServices.
import ApplicationServices
import UserNotifications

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
  static let tooMany = PupuNative.text("一次最多 5 个文件")

  /// Word documents are carried the same way PDFs are: the system's own Office reader extracts the
  /// text, and this code only passes the result (or the reason there is none) along.
  static let wordMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

  /// Excel workbooks. There is no system spreadsheet reader to call, so the cells are read from the
  /// file's own definition: the shared string table plus each sheet's values. Same contract as Word
  /// and PDF — the sheet's text or the reason there is none, never a fragment that looks complete.
  static let spreadsheetMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

  /// Everything that can be judged from the size alone, before a byte of the file is read.
  static func refusal(size: Int, total: Int) -> String? {
    if size > maxFileBytes { return PupuNative.text("单个文件超过 10MB（实际 {0}MB）", [String(describing: size / 1024 / 1024)]) }
    if total + size > maxTotalBytes { return PupuNative.text("这一次总共超过 20MB") }
    return nil
  }

  static func mime(forExtension ext: String) -> String {
    switch ext.lowercased() {
    case "png": return "image/png"
    case "jpg", "jpeg": return "image/jpeg"
    case "gif": return "image/gif"
    case "pdf": return "application/pdf"
    case "docx": return wordMime
    case "xlsx": return spreadsheetMime
    case "txt", "md", "json", "csv": return "text/plain"
    default: return "application/octet-stream"
    }
  }

  /// Word text from the system's Office reader — never a hand-written parser. Same contract as
  /// `pdfExtraction`: the outcome is either the whole text or an explanation of why there is none.
  static func wordExtraction(_ data: Data) -> [String: Any] {
    let options: [NSAttributedString.DocumentReadingOptionKey: Any] = [
      .documentType: NSAttributedString.DocumentType.officeOpenXML,
    ]
    guard let attributed = try? NSAttributedString(data: data, options: options, documentAttributes: nil) else {
      return ["docxTextError": PupuNative.text("本机解析不了这个 Word 文件（可能已损坏或加密）")]
    }
    let text = attributed.string.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else {
      return ["docxTextError": PupuNative.text("里面没有可提取的文字")]
    }
    guard text.utf8.count <= maxPdfTextBytes else {
      return ["docxTextError": PupuNative.text("这个 Word 的文字太长（超过 8MB），没有内联")]
    }
    return ["docxText": text]
  }

  /// Excel text, assembled from the workbook's own XML. `unzip` only unpacks the archive; the
  /// cells are read here with the same all-or-nothing rule as the other formats.
  static func spreadsheetExtraction(_ data: Data) -> [String: Any] {
    let fileManager = FileManager.default
    let root = fileManager.temporaryDirectory.appendingPathComponent("pupu-xlsx-\(UUID().uuidString)", isDirectory: true)
    defer { try? fileManager.removeItem(at: root) }
    do {
      try fileManager.createDirectory(at: root, withIntermediateDirectories: true)
      let book = root.appendingPathComponent("book.xlsx")
      try data.write(to: book)
      let unpacked = root.appendingPathComponent("unpacked", isDirectory: true)
      let unzip = Process()
      unzip.executableURL = URL(fileURLWithPath: "/usr/bin/unzip")
      unzip.arguments = ["-qq", "-o", book.path, "-d", unpacked.path]
      unzip.standardOutput = FileHandle.nullDevice
      unzip.standardError = FileHandle.nullDevice
      try unzip.run()
      unzip.waitUntilExit()
      guard unzip.terminationStatus == 0 else {
        return ["xlsxTextError": PupuNative.text("本机解析不了这个 Excel 文件（可能已损坏或加密）")]
      }
      let text = sheetText(in: unpacked, shared: sharedStrings(in: unpacked))
      guard !text.isEmpty else {
        return ["xlsxTextError": PupuNative.text("里面没有可提取的文字")]
      }
      guard text.utf8.count <= maxPdfTextBytes else {
        return ["xlsxTextError": PupuNative.text("这个 Excel 的文字太长（超过 8MB），没有内联")]
      }
      return ["xlsxText": text]
    } catch {
      return ["xlsxTextError": PupuNative.text("本机解析不了这个 Excel 文件（可能已损坏或加密）")]
    }
  }

  /// For uploads never unpack an archive tree. Only stream bounded worksheet XML
  /// to paths we create ourselves, then use the same cell reader as local workbooks.
  static func remoteWorkbook(_ data: Data) -> [String: Any] {
    let failure = ["xlsxTextError": PupuNative.text("本机解析不了这个 Excel 文件（可能已损坏或加密）")]
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent("pupu-remote-\(UUID().uuidString)")
    defer { try? fm.removeItem(at: root) }
    do {
      try fm.createDirectory(at: root.appendingPathComponent("xl/worksheets"), withIntermediateDirectories: true)
      let file = root.appendingPathComponent("book.xlsx")
      try data.write(to: file)
      var remaining = 24 * 1024 * 1024
      func read(_ args: [String]) throws -> Data {
        let process = Process(), out = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/unzip")
        process.arguments = args
        process.standardInput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.standardOutput = out
        try process.run()
        var bytes = Data()
        while true {
          let chunk = out.fileHandleForReading.readData(ofLength: 65536)
          if chunk.isEmpty { break }
          remaining -= chunk.count
          if remaining < 0 {
            process.terminate()
            throw CocoaError(.fileReadTooLarge)
          }
          bytes.append(chunk)
        }
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw CocoaError(.fileReadCorruptFile) }
        return bytes
      }
      let listing = try read(["-Z1", file.path])
      let names = String(decoding: listing, as: UTF8.self).components(separatedBy: "\n").filter {
        $0 == "xl/sharedStrings.xml" || $0.range(of: #"^xl/worksheets/sheet[0-9]+\.xml$"#, options: .regularExpression) != nil
      }
      guard names.count <= 64 else { return failure }
      for name in names {
        let xml = try read(["-p", file.path, name])
        guard let text = String(data: xml, encoding: .utf8), !text.contains("<!DOCTYPE"), !text.contains("\0") else { return failure }
        try xml.write(to: root.appendingPathComponent(name))
      }
      let text = sheetText(in: root, shared: sharedStrings(in: root))
      guard !text.isEmpty, text.utf8.count <= maxPdfTextBytes else { return failure }
      return ["xlsxText": text]
    } catch { return failure }
  }

  private static func xmlDocument(_ url: URL) -> XMLDocument? {
    return try? XMLDocument(contentsOf: url, options: [])
  }

  private static func firstString(_ element: XMLElement, _ path: String) -> String? {
    guard let nodes = try? element.nodes(forXPath: path) else { return nil }
    return nodes.first?.stringValue
  }

  private static func joinedText(_ nodes: [XMLNode]?) -> String {
    return (nodes ?? []).compactMap { $0.stringValue }.joined()
  }

  // Excel producers can use a default namespace or a prefix such as x: on every element.
  private static func sharedStrings(in root: URL) -> [String] {
    guard let document = xmlDocument(root.appendingPathComponent("xl/sharedStrings.xml")),
          let items = try? document.nodes(forXPath: "//*[local-name()='si']") else { return [] }
    return items.map { item in
      let runs = (try? item.nodes(forXPath: ".//*[local-name()='t']")) ?? []
      return joinedText(runs)
    }
  }

  private static func sheetText(in root: URL, shared: [String]) -> String {
    let sheetsDirectory = root.appendingPathComponent("xl/worksheets")
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: sheetsDirectory.path) else { return "" }
    let sheets = names.filter { $0.hasSuffix(".xml") }.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    var lines: [String] = []
    for name in sheets {
      guard let document = xmlDocument(sheetsDirectory.appendingPathComponent(name)),
            let rows = try? document.nodes(forXPath: "//*[local-name()='sheetData']/*[local-name()='row']"), !rows.isEmpty else { continue }
      var firstRow = true
      for row in rows {
        guard let cells = try? row.nodes(forXPath: "./*[local-name()='c']") else { continue }
        var values: [String] = []
        for cell in cells {
          guard let element = cell as? XMLElement else { continue }
          let type = element.attribute(forName: "t")?.stringValue ?? ""
          let raw: String
          if type == "s" {
            let index = Int(firstString(element, "./*[local-name()='v']") ?? "") ?? -1
            raw = shared.indices.contains(index) ? shared[index] : ""
          } else if type == "inlineStr" {
            raw = joinedText(try? element.nodes(forXPath: ".//*[local-name()='t']"))
          } else {
            raw = firstString(element, "./*[local-name()='v']") ?? ""
          }
          // Sparse rows omit empty cells. Keep values under their original column.
          if let ref = element.attribute(forName: "r")?.stringValue {
            let column = ref.utf8.prefix(3).prefix { (65...90).contains($0) }
              .reduce(0) { $0 * 26 + Int($1) - 64 }
            if column > values.count + 1 && column <= 16384 {
              values.append(contentsOf: repeatElement("", count: column - values.count - 1))
            }
          }
          values.append(raw.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        let line = values.joined(separator: "\t")
        guard !line.trimmingCharacters(in: .whitespaces).isEmpty else { continue }
        if firstRow {
          if sheets.count > 1 { lines.append("=== \(name.replacingOccurrences(of: ".xml", with: "")) ===") }
          firstRow = false
        }
        lines.append(line)
        if lines.count >= 5000 {
          lines.append("=== （表格太长，后面没有再读） ===")
          return lines.joined(separator: "\n")
        }
      }
    }
    return lines.joined(separator: "\n")
  }

  /// PDF text from the system parser (PDFKit — the engine Preview itself uses). No reader is
  /// written here on purpose: a hand-rolled one could only ever prove it had found *some* text, and
  /// a fragment that still looks complete is worse than a refusal. So the outcome is either the
  /// system's text or an explanation of why there is none — never a partial reading passed off as
  /// the whole file. Scanned pages carry no text to extract; that stays out of scope.
  static func pdfExtraction(_ data: Data) -> [String: Any] {
    guard let document = PDFDocument(data: data) else {
      return ["pdfTextError": PupuNative.text("本机解析不了这个 PDF（可能已损坏或受保护）")]
    }
    guard let text = document.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return ["pdfTextError": PupuNative.text("里面没有可提取的文字（可能是扫描件）")]
    }
    guard text.utf8.count <= maxPdfTextBytes else {
      return ["pdfTextError": PupuNative.text("这个 PDF 的文字太长（超过 8MB），没有内联")]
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

// BEGIN_APPLICATION_SELECTOR
enum PupuApplicationSelector {
  struct Candidate {
    let pid: Int
    let bundleId: String
    let names: [String]
  }
  enum Failure: Error { case notFound, ambiguous }
  static func resolve(_ selector: String, candidates: [Candidate]) throws -> Int {
    let name = selector.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !name.isEmpty else { throw Failure.notFound }
    // Stable identity wins over another application's human-readable alias.
    let exact = candidates.filter { !$0.bundleId.isEmpty && $0.bundleId == name }
    let matches = exact.isEmpty ? candidates.filter { app in
      app.names.contains { !$0.isEmpty && $0.caseInsensitiveCompare(name) == .orderedSame }
    } : exact
    let pids = Set(matches.map { $0.pid }.filter { $0 > 0 })
    guard !pids.isEmpty else { throw Failure.notFound }
    guard pids.count == 1, let pid = pids.first else { throw Failure.ambiguous }
    return pid
  }
}
// END_APPLICATION_SELECTOR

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
    let selectors = Set(resolveNames ? namedApps(parameters) : [])
    let running = selectors.isEmpty ? [] : NSWorkspace.shared.runningApplications.filter { !$0.isTerminated }
    let candidates = running.map { app -> PupuApplicationSelector.Candidate in
      let info = app.bundleURL.flatMap { Bundle(url: $0)?.infoDictionary }
      let names = [app.localizedName, info?["CFBundleName"] as? String,
                   info?["CFBundleDisplayName"] as? String,
                   app.bundleURL?.deletingPathExtension().lastPathComponent,
                   app.executableURL?.deletingPathExtension().lastPathComponent].compactMap { $0 }
      return .init(pid: Int(app.processIdentifier), bundleId: app.bundleIdentifier ?? "", names: names)
    }
    for name in selectors {
      let pid = try PupuApplicationSelector.resolve(name, candidates: candidates)
      requestedTargets.append((pid, nil))
      namedSelectors[pid, default: []].append(name)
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
      var target: [String: Any] = ["pid": pid, "bundleId": app.bundleIdentifier ?? "", "name": app.localizedName ?? PupuNative.text("应用"), "launchDate": app.launchDate?.timeIntervalSince1970 ?? 0]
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
  private let locale: String
  private let pid: Int
  private let windows: [[String: Any]]
  private var outline: NSPanel?
  private var timer: Timer?
  private(set) var approvedWindowId: Int?
  init(pid: Int, windows: [[String: Any]], locale: String = PupuNative.systemLocale) {
    self.pid = pid; self.windows = windows; self.locale = locale
    super.init()
    for (index, window) in windows.enumerated() {
      let title = (window["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      picker.addItem(withTitle: "\(index + 1). \(title.isEmpty ? PupuNative.text("未提供标题的窗口", locale: self.locale) : String(title.prefix(240)))")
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
      note.stringValue = PupuNative.text("窗口已关闭或无法定位，请取消后重新选择。", locale: self.locale); hideOutline(); return
    }
    let driverTitle = (windows[picker.indexOfSelectedItem]["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let title = nativeTitle.isEmpty ? driverTitle : nativeTitle
    picker.selectedItem?.title = "\(picker.indexOfSelectedItem + 1). \(title.isEmpty ? PupuNative.text("无标题窗口（请核对蓝色边框）", locale: self.locale) : String(title.prefix(240)))"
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
      note.stringValue = PupuNative.text("{0}\n位置 ({1}, {2})，大小 {3} × {4}；不截图、不读取正文。", [String(describing: title.isEmpty ? PupuNative.text("系统未提供标题；请核对屏幕上的蓝色边框。", locale: self.locale) : PupuNative.text("对应窗口已用蓝色边框标出。", locale: self.locale)), String(describing: Int(bounds.minX)), String(describing: Int(bounds.minY)), String(describing: Int(bounds.width)), String(describing: Int(bounds.height))], locale: self.locale)
      approvedWindowId = id
    } else {
      hideOutline()
      note.stringValue = title.isEmpty ? PupuNative.text("窗口不在当前屏幕且无标题，无法辨认；请先显示目标窗口再重试。", locale: self.locale) : PupuNative.text("窗口不在当前屏幕，可能已隐藏、最小化或位于其他桌面；请按标题核对。", locale: self.locale)
      if !title.isEmpty { approvedWindowId = id }
    }
  }
  func remoteOptions() -> [[String: Any]] {
    windows.compactMap { window in
      guard let id = window["windowId"] as? Int,
            let raw = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(id)) as? [[String: Any]],
            let (nativeTitle, bounds, _) = PupuWindowIdentity.metadata(raw, pid: pid, windowId: id) else { return nil }
      let title = nativeTitle.isEmpty ? (window["title"] as? String ?? "") : nativeTitle
      return ["windowId": id, "title": title, "description": PupuNative.text("位置 ({0}, {1}) · {2} × {3}", [String(describing: Int(bounds.minX)), String(describing: Int(bounds.minY)), String(describing: Int(bounds.width)), String(describing: Int(bounds.height))], locale: self.locale)]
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

// BEGIN_PUPU_LOCALIZATION
// Product copy is shared with Flutter and the remote web client. Formatting only
// substitutes explicit arguments; it never rewrites user content or tool payloads.
enum PupuNative {
  /// Language chosen in settings; nil follows the system.
  ///
  /// Native dialogs have their own copy outside Flutter: setUiLocale tells them
  /// when the language changes, or the UI and dialogs disagree.
  static var manualLocale: String?
  static var systemLocale: String { resolve(manualLocale ?? Locale.preferredLanguages.first ?? "en") }
  static func resolve(_ raw: String) -> String {
    let parts = raw.replacingOccurrences(of: "_", with: "-").lowercased().split(separator: "-").map(String.init)
    let language = parts.first ?? "en"
    if language == "zh", parts.contains("hans") { return "zh-Hans" }
    if language == "zh" { return parts.contains("hant") || parts.contains(where: { ["tw", "hk", "mo"].contains($0) }) ? "zh-Hant" : "zh-Hans" }
    return ["en", "es", "pt", "ja", "ko"].contains(language) ? language : "en"
  }
  static let messages: [String: [String: String]] = {
    guard let path = Bundle.main.resourceURL?.appendingPathComponent("pupu-harness/remote/remote-web/localization.json"),
          let data = try? Data(contentsOf: path),
          let value = try? JSONSerialization.jsonObject(with: data) as? [String: [String: String]] else { return [:] }
    return value
  }()
  static func text(_ source: String, _ args: [String] = [], locale: String = systemLocale) -> String {
    let tag = resolve(locale)
    let template = tag == "zh-Hans" ? source : messages[source]?[tag] ?? messages[source]?["en"] ?? source
    let pattern = try! NSRegularExpression(pattern: "\\{([0-9]+)\\}")
    var result = template
    for match in pattern.matches(in: template, range: NSRange(template.startIndex..., in: template)).reversed() {
      guard let range = Range(match.range(at: 1), in: template), let index = Int(template[range]), index < args.count,
            let destination = Range(match.range, in: result) else { continue }
      result.replaceSubrange(destination, with: args[index])
    }
    return result
  }
}
// END_PUPU_LOCALIZATION

// BEGIN_OPERATION_TRUST_SCOPE
struct PupuOperationTrustScope {
  static func key(_ title: String, args: [String: Any]) -> String? {
    let ignored: Set<String> = ["requestId", "commandId", "_remoteContext", "_locale", "_operation", "goal", "reason", "_scheduledTask", "_taskDecision"]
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
  static func project(_ root: String, locale: String = PupuNative.systemLocale) -> PupuPersistentGrant {
    let scope: [String: Any] = ["version": 2, "kind": "host-project", "root": root]
    return PupuPersistentGrant(
      key: PupuOperationTrustScope.key("capability-grant", args: scope)!,
      label: PupuNative.text("沙箱外命令 · {0}", [String(describing: URL(fileURLWithPath: root).lastPathComponent)], locale: locale),
      button: PupuNative.text("始终允许此项目的沙箱外命令", locale: locale),
      detail: PupuNative.text("允许从 {0} 及其子目录发起不同命令，不再逐条询问。命令以你的 macOS 用户权限运行，可以访问项目目录之外的文件、网络和系统服务；不是仅限项目目录的沙箱。可随时在 Mac 设置或网页授权中撤销。", [String(describing: root)], locale: locale),
      metadata: scope)
  }
  static func application(bundle: String, path: String, provider: String, images: Bool, locale: String = PupuNative.systemLocale) -> PupuPersistentGrant {
    let scope: [String: Any] = ["version": 2, "kind": "desktop-app", "bundle": bundle, "path": path, "provider": provider, "images": images]
    return PupuPersistentGrant(
      key: PupuOperationTrustScope.key("capability-grant", args: scope)!,
      label: PupuNative.text("电脑操作 · {0}", [String(describing: URL(fileURLWithPath: path).deletingPathExtension().lastPathComponent)], locale: locale),
      button: PupuNative.text("始终允许此应用的读取与操作", locale: locale),
      detail: PupuNative.text("允许读取和操作 {0}（{1}）的窗口：点击、输入、滚动、菜单、窗口调整。界面内容{2}会发送给 {3}。脚本、安装、结束应用不在此授权内。可随时撤销。", [String(describing: bundle), String(describing: path), String(describing: images ? PupuNative.text("和可用截图", locale: locale) : ""), String(describing: PupuNative.text(provider, locale: locale))], locale: locale),
      metadata: scope)
  }
  // An explicit snapshot, never automatically expanded when a folder is added later.
  static func projects(_ roots: [String], locale: String = PupuNative.systemLocale) -> PupuPersistentGrant {
    let roots = Array(Set(roots)).sorted()
    let scope: [String: Any] = ["version": 3, "kind": "host-folders", "roots": roots]
    return PupuPersistentGrant(key: PupuOperationTrustScope.key("capability-grant", args: scope)!,
      label: PupuNative.text("沙箱外命令 · {0} 个已选文件夹", [String(describing: roots.count)], locale: locale),
      button: PupuNative.text("始终允许这 {0} 个文件夹的沙箱外命令", [String(describing: roots.count)], locale: locale),
      detail: PupuNative.text("允许从以下文件夹及子目录发起不同命令，不再因切换工作目录重复询问：\n", locale: locale) + roots.joined(separator: "\n") + PupuNative.text("\n命令以你的 macOS 用户权限运行，可访问目录之外的文件、网络和系统服务，并非文件夹沙箱。以后新增文件夹不自动加入；移除其中任何文件夹即撤销这组授权。可在 Mac 设置或网页授权中撤销。", locale: locale),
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
  func localized(_ locale: String) -> PupuPersistentGrant {
    switch metadata["kind"] as? String {
    case "host-project":
      guard let root = metadata["root"] as? String else { return self }
      return .project(root, locale: locale)
    case "host-folders":
      guard let roots = metadata["roots"] as? [String] else { return self }
      return .projects(roots, locale: locale)
    case "desktop-inventory":
      guard let provider = metadata["provider"] as? String else { return self }
      return .inventory(provider: provider, locale: locale)
    case "desktop-app":
      guard let bundle = metadata["bundle"] as? String, let path = metadata["path"] as? String,
            let provider = metadata["provider"] as? String else { return self }
      return .application(bundle: bundle, path: path, provider: provider,
        images: metadata["images"] as? Bool == true, locale: locale)
    default: return self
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
  static func inventory(provider: String, locale: String = PupuNative.systemLocale) -> PupuPersistentGrant {
    let scope: [String: Any] = ["version": 2, "kind": "desktop-inventory", "provider": provider]
    return PupuPersistentGrant(key: PupuOperationTrustScope.key("capability-grant", args: scope)!,
      label: PupuNative.text("查看应用列表", locale: locale), button: PupuNative.text("始终允许查看应用列表", locale: locale),
      detail: PupuNative.text("允许以后查看正在运行的应用名称和标识，发送给 {0}；不因此允许读取窗口正文或操作应用。可在 Mac 设置或网页授权中撤销。", [String(describing: PupuNative.text(provider, locale: locale))], locale: locale), metadata: scope)
  }
}
// The recovery check has no UI and grants no new operation. Missing session or
// revision evidence fails closed; native target identity is checked separately.
struct PupuRecoveryAuthority {
  static func valid(expected: String?, current: String?, sessionAvailable: Bool, locked: Bool) -> Bool {
    guard sessionAvailable, !locked, let expected = expected, !expected.isEmpty,
          let current = current else { return false }
    return expected == current
  }
}
// END_OPERATION_TRUST_SCOPE

class MainFlutterWindow: NSWindow, UNUserNotificationCenterDelegate {
  private var channel: FlutterMethodChannel?
  private var dataChannel: FlutterMethodChannel?
  /// Detached space windows by spaceId.
  ///
  /// A second request brings the window forward: two would fight over localStorage.
  private var spaceWindows: [String: NSWindow] = [:]
  /// The main engine's messenger, kept since FlutterMethodChannel doesn't
  /// expose it back.
  private var flutterMessenger: FlutterBinaryMessenger?
  private let fileAccess = PupuFileAccess()

  /// Clear old permission records for this bundle.
  ///
  /// Each ad-hoc build is a new identity; old records make the system think it
  /// was already granted.
  private static func resetGrant(_ service: String, _ bundleId: String) {
    let reset = Process()
    reset.executableURL = URL(fileURLWithPath: "/usr/bin/tccutil")
    reset.arguments = ["reset", service, bundleId]
    try? reset.run()
    reset.waitUntilExit()
  }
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
  private var taskDeferredReplies: [String: [String: Any]] = [:]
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
  // MARK: - System notifications

  /// On notification click, tell Flutter which session to open.
  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                              withCompletionHandler completionHandler: @escaping () -> Void) {
    let sessionId = response.notification.request.content.userInfo["sessionId"] as? String ?? ""
    DispatchQueue.main.async {
      if response.actionIdentifier != UNNotificationDismissActionIdentifier {
        do { try PupuSingleInstance.shared?.lock.enqueue(sessionID: sessionId) }
        catch { NSLog("[pupu] notification handoff failed: %@", error.localizedDescription) }
      }
      completionHandler()
    }
  }

  /// Show banners even in the foreground.
  ///
  /// The decision not to disturb is already made above by whether this session is
  /// being watched.
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                              withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    completionHandler([.banner, .sound])
  }

  /// Explain purpose then guide to system permission.
  ///
  /// Must be callable on both channels: settings uses pupu/desktop, and the old
  /// pupu/data-only registration made the button do nothing.
  private func presentPermissionHelp(_ incoming: [String: Any], result: @escaping FlutterResult) {
    var args = incoming
    // This is not an allow-this-action request but go grant the permission:
    // so no always-allow button, and no caching.
    args["_notice"] = true
    let uiLocale = PupuNative.resolve(args["_locale"] as? String ?? PupuNative.systemLocale)
    let alert = NSAlert()
    // Permission is attributed to pupu (driver runs embedded),
    // not a third-party app name the user never installed.
    alert.messageText = PupuNative.text("pupu 需要辅助功能权限", locale: uiLocale)
    alert.informativeText = PupuNative.text("读屏幕上的按钮和文字、替你点按，需要辅助功能；截图需要屏幕录制。两个都只在你让它操作电脑时才会用到，随时可以在系统设置里关掉。点「去授权」会弹出系统授权框，同意后再发一次请求就行。", locale: uiLocale)
    alert.addButton(withTitle: PupuNative.text("稍后", locale: uiLocale))
    alert.addButton(withTitle: PupuNative.text("去授权", locale: uiLocale))
    self.showDesktopAlert(alert, args: args) { response in
      if response == .alertSecondButtonReturn {
        // The dialog callback is off the main thread; the system prompt must be
        // requested on it, or it silently does nothing.
        DispatchQueue.main.async {
          // Clear both: screen recording also sticks to old records.
          if let bundleId = Bundle.main.bundleIdentifier {
            if !AXIsProcessTrusted() { Self.resetGrant("Accessibility", bundleId) }
            if #available(macOS 10.15, *), !CGPreflightScreenCaptureAccess() { Self.resetGrant("ScreenCapture", bundleId) }
          }
          let promptKey = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
          _ = AXIsProcessTrustedWithOptions([promptKey: true] as CFDictionary)
          if #available(macOS 10.15, *) { _ = CGRequestScreenCaptureAccess() }
          // The system prompt may not lead there; open Settings yourself too.
          if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
          }
        }
      }
      result(true)
    }
  }

  private func showDesktopAlert(_ alert: NSAlert, args: [String: Any], choice: PupuWindowChoice? = nil, trust: PupuPersistentGrant? = nil, scheduledTrusted: Bool = false, completion: @escaping (NSApplication.ModalResponse) -> Void) {
    let uiLocale = PupuNative.resolve(args["_locale"] as? String ?? PupuNative.systemLocale)
    let trust = trust?.localized(uiLocale)
    guard let id = args["requestId"] as? String, !id.isEmpty else { completion(.cancel); return }
    if desktopCancelled.remove(id) != nil { completion(.cancel); return }
    var scope = args
    if let choice = choice { scope["_windowChoices"] = choice.remoteOptions() }
    let actionKey = PupuOperationTrustScope.key(args["_operation"] as? String ?? alert.messageText, args: scope)
    if args["_scheduledTask"] is [String: Any] {
      scope["_grantRevision"] = PupuOperationTrustScope.key("task-grants", args: ["operations": operationTrust, "folders": fileAccess.paths, "commands": UserDefaults.standard.stringArray(forKey: "pupu.commandTrustedFolders") ?? []])
    }
    let exactKey = PupuOperationTrustScope.key(args["_operation"] as? String ?? alert.messageText, args: scope)
    let legacyKey = PupuOperationTrustScope.key(alert.messageText, args: scope)
    let key = trust?.key ?? exactKey
    // Exact v1 grants still work for the exact same invocation. They never become a v2 grant.
    let saved = trust.flatMap { PupuPersistentGrant.saved($0, in: operationTrust) } ?? exactKey.flatMap { operationTrust[$0] } ?? legacyKey.flatMap { operationTrust[$0] }
    // Informational dialogs have no always-allow:
    // remembering it would silence the reminder without granting anything.
    let isNotice = args["_notice"] as? Bool == true
    let savedGrant: [String: Any]? = isNotice ? nil : saved
    if args["_scheduledTask"] is [String: Any] {
      let decision = args["_taskDecision"] as? [String: Any]
      if decision?["scopeKey"] as? String != exactKey || decision?["approved"] as? Bool != true || (decision?["basis"] as? String == "trusted" && !scheduledTrusted && saved == nil) {
        var already = scheduledTrusted || saved != nil
        var selected: Int? = nil
        if let choice = choice {
          let windows = choice.remoteOptions()
          selected = saved?["windowId"] as? Int
          if let selectedId = selected, choice.selectRemote(selectedId) { }
          else if windows.count == 1, let only = windows[0]["windowId"] as? Int, choice.selectRemote(only) { selected = only }
          else { already = false }
        }
        func text(_ view: NSView) -> String { (view as? NSTextView)?.string ?? view.subviews.map { text($0) }.joined(separator: "\n") }
        var payload: [String: Any] = ["kind": "approval", "scopeKey": exactKey ?? "", "actionKey": actionKey ?? "", "title": alert.messageText,
          "detail": alert.informativeText + "\n" + (alert.accessoryView.map { text($0) } ?? "") + "\n" + (trust?.detail ?? ""),
          "windows": choice?.remoteOptions() ?? [], "canTrust": key != nil, "alreadyApproved": already]
        if let selected = selected { payload["windowId"] = selected }
        taskDeferredReplies[id] = payload; completion(.cancel); return
      }
    }
    if let saved = savedGrant {
      if let choice = choice {
        let windows = choice.remoteOptions()
        let selected = saved["windowId"] as? Int
        if let selected = selected, choice.selectRemote(selected) { completion(.alertSecondButtonReturn); return }
        if windows.count == 1, let only = windows[0]["windowId"] as? Int, choice.selectRemote(only) { completion(.alertSecondButtonReturn); return }
        // A live app grant does not guess which of several windows the user wants.
        alert.informativeText += PupuNative.text("\n你已授权此应用；请仅选择本次任务的目标窗口。", locale: uiLocale)
      } else { completion(.alertSecondButtonReturn); return }
    }
    let trustLabel = trust?.button ?? PupuNative.text("始终允许此操作（准确参数）", locale: uiLocale)
    let trustScope = trust?.detail ?? PupuNative.text("只对相同操作、参数与目标生效；变化后重新申请。可在设置撤销。macOS 系统权限仍由系统决定。", locale: uiLocale)
    let summary = (args["command"] as? String).map { PupuNative.text("工作目录：{0}\n命令：{1}", [String(describing: args["cwd"] as? String ?? ""), String(describing: $0)]) }
      ?? alert.informativeText
    let savedScope = trust?.detail ?? String(summary.prefix(2000))
    alert.informativeText += "\n\n" + trustScope
    // Informational dialog gets no always-allow: nothing trustworthy to remember.
    if key != nil && !isNotice { alert.addButton(withTitle: trustLabel) }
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
    if args["_scheduledTask"] is [String: Any] {
      if let decision = args["_taskDecision"] as? [String: Any],
         let exactKey = exactKey, decision["scopeKey"] as? String == exactKey,
         decision["approved"] as? Bool == true {
        if let choice = choice {
          guard let selected = decision["windowId"] as? Int, choice.selectRemote(selected) else { completion(.cancel); return }
        }
        finish(decision["trust"] as? Bool == true ? .alertThirdButtonReturn : .alertSecondButtonReturn)
        return
      }
      var payload: [String: Any] = ["kind": "approval", "scopeKey": exactKey ?? "", "actionKey": actionKey ?? "", "title": alert.messageText,
        "detail": summary + "\n\n" + trustScope, "windows": choice?.remoteOptions() ?? [], "canTrust": key != nil]
      if let accessory = alert.accessoryView {
        func text(_ view: NSView) -> String { (view as? NSTextView)?.string ?? view.subviews.map { text($0) }.joined(separator: "\n") }
        payload["detail"] = summary + "\n" + text(accessory) + "\n" + trustScope
      }
      taskDeferredReplies[id] = payload
      completion(.cancel)
      return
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
    // Attach the sheet to a window actually in front (sub-windows included);
    // attaching to self silently does nothing otherwise.
    let host = NSApp.keyWindow ?? self.attachedSheet ?? self
    alert.beginSheetModal(for: host) { response in
      self.desktopAlerts.removeValue(forKey: id)
      finish(response)
    }
  }
  private var commandAlerts: [String: NSAlert] = [:]
  private let fileQueue = DispatchQueue(label: "pupu.files")
  private let credentialQueue = DispatchQueue(label: "pupu.credentials")
  /// The keychain slot for one service.
  ///
  /// A nil account means the slot of whichever service is currently active, which is also the
  /// shape older callers send. Named slots exist so a second service can keep its own key: with
  /// a single slot, setting up another service silently erased the first one's credential and
  /// made switching back impossible without asking for it again.
  private func credentialQuery(_ arguments: Any?) -> [String: Any] {
    let account = (arguments as? [String: Any])?["account"] as? String
      ?? arguments as? String
      ?? "current"
    return [kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "com.personalagent.pupu.model",
      kSecAttrAccount as String: account]
  }
  private var statusItem: NSStatusItem?
  private var pointerTimer: Timer?
  private var transitionTimer: Timer?
  private var openingChat = false
  private var pointerMonitor: Any?
  // Sleep lifecycle: the native side is the primary source for pausing the run's timers,
  // so the Dart/Node layers are never judged by a clock gap alone. Lock screen is not
  // wired here on purpose — lock screen is not sleep.
  private var sleepObserver: Any?
  private var unlockObserver: NSObjectProtocol?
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
  private let liveSpeech = PupuLiveSpeech()
  private var liveOverlay: PupuLiveOverlay?
  private var liveHud: PupuLiveHud?
  private var expandedMode = false

  /// Record the real current window form.
  ///
  /// Exit overwrites once so prefs never miss a big window.
  func persistExpandedState() {
    UserDefaults.standard.set(expandedMode, forKey: "pupu.expanded")
    UserDefaults.standard.synchronize()
  }
  private var displayMode = "desktop"

  /// What the top-left X does: empty = unset, ask once,
  /// then honour the answer (changeable in settings).
  private var closeAction: String {
    get {
      switch UserDefaults.standard.string(forKey: "pupu.closeAction") ?? "" {
      case "close": return "close"
      case "collapse": return "collapse"
      default: return ""
      }
    }
    set { UserDefaults.standard.set(newValue, forKey: "pupu.closeAction") }
  }
  /// Already asked Dart for the dialog; further clicks wait.
  private var closePromptPending = false

  /// Whether Pupu keeps a Dock icon. On by default: the app is a normal app unless the user says
  /// otherwise. Turning it off drops the process to an accessory app, which is what it used to be
  /// unconditionally — except now it is the user's choice, not a fixed property of the bundle.
  private var dockIconVisible: Bool {
    get { UserDefaults.standard.object(forKey: "pupu.dockIconVisible") as? Bool ?? true }
    set { UserDefaults.standard.set(newValue, forKey: "pupu.dockIconVisible") }
  }

  /// Applies the stored choice. `LSUIElement` is false in the bundle, so this is the only thing
  /// deciding the activation policy — a stored value and a plist value cannot disagree.
  private func applyDockIconVisibility() {
    NSApp.setActivationPolicy(dockIconVisible ? .regular : .accessory)
    // Clear the dock badge in iconless mode so it doesn't reappear later.
    if !dockIconVisible { NSApp.dockTile.badgeLabel = nil }
  }

  /// Unread badge: empty/null clears. Not drawn when the dock icon is off.
  private func setDockBadge(_ text: String?) {
    guard dockIconVisible else { return }
    let value = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    NSApp.dockTile.badgeLabel = value.isEmpty ? nil : value
  }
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
  // The pet's state when the card opened: closing restores it rather than
  // snapping to the edge.
  private var preChatOrigin: NSPoint?
  private var preChatWasDocked = false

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

  override func becomeKey() {
    super.becomeKey()
    // Window focused, not everything read: ask the UI to recount.
    channel?.invokeMethod("badgeCleared", arguments: nil)
  }

  override func awakeFromNib() {
    super.awakeFromNib()
    NSLog("[pupu] primary MainFlutterWindow.awakeFromNib, pid=%d", getpid())
    PupuSingleInstance.shared?.receive = { [weak self] sessionID in
      guard let self = self else { return }
      NSApp.activate(ignoringOtherApps: true)
      self.restoreCompanion()
      self.makeKeyAndOrderFront(nil)
      if !sessionID.isEmpty { self.channel?.invokeMethod("notificationClicked", arguments: sessionID) }
    }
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
    self.flutterMessenger = controller.engine.binaryMessenger
    controller.backgroundColor = .clear
    contentViewController = controller
    setContentSize(NSSize(width: 380, height: 524))
    setFrame(NSRect(x: visible.maxX - 390, y: visible.minY + 20, width: 380, height: 524), display: true)
    RegisterGeneratedPlugins(registry: controller)
    // Space view: one WKWebView per space with a custom scheme for origin isolation.
    let spaceRegistrar = controller.registrar(forPlugin: "PupuSpacePlugin")
    spaceRegistrar.register(
      PupuSpaceViewFactory(messenger: controller.engine.binaryMessenger),
      withId: "pupu/space"
    )
    NSLog("[pupu] space view factory registered")
    dataChannel = FlutterMethodChannel(name: "pupu/data", binaryMessenger: controller.engine.binaryMessenger)
    // Notification clicks open their session, so the delegate is this window.
    UNUserNotificationCenter.current().delegate = self
    dataChannel?.setMethodCallHandler { call, rawResult in
      let incoming = call.arguments as? [String: Any] ?? [:]
      let pendingId = incoming["requestId"] as? String ?? incoming["commandId"] as? String ?? ""
      let result: FlutterResult = { value in
        if let pending = self.taskDeferredReplies.removeValue(forKey: pendingId) { rawResult(["taskDeferred": pending]) }
        else { rawResult(value) }
      }
      if incoming["_scheduledTask"] is [String: Any],
         ["desktopAuthorize", "desktopSelectWindow", "desktopConfirmAction", "desktopConfirmTool", "desktopOpenApplication"].contains(call.method),
         (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool == true {
        result(["taskDeferred": ["kind": "environment", "reason": "screen_locked", "scopeKey": "screen_locked", "title": PupuNative.text("等待解锁 Mac"), "detail": PupuNative.text("解锁后可继续；已执行的操作不会重做。")]])
        return
      }
      let uiLocale = PupuNative.resolve((call.arguments as? [String: Any])?["_locale"] as? String ?? PupuNative.systemLocale)
      switch call.method {
      case "paths":
        do {
          let support = PupuStorage.support
          try FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
          guard let resources = Bundle.main.resourceURL else { throw CocoaError(.fileNoSuchFile) }
          result(["data": support.path, "harness": resources.appendingPathComponent("pupu-harness/server.mjs").path,
                  "node": resources.appendingPathComponent("pupu-runtime/node").path,
                  "roots": self.fileAccess.paths, "timeZone": TimeZone.current.identifier])
        } catch { result(FlutterError(code: "storage", message: PupuNative.text("无法打开 Pupu 的本地数据。", locale: uiLocale), details: nil)) }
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
        self.presentPermissionHelp(call.arguments as? [String: Any] ?? [:], result: result)
      case "desktopApplications":
        let args = call.arguments as? [String: Any] ?? [:]
        let provider = String((args["provider"] as? String ?? "当前服务商").prefix(100))
        let alert = NSAlert()
        alert.messageText = PupuNative.text("允许 Pupu 查看正在运行的应用名称？", locale: uiLocale)
        alert.informativeText = PupuNative.text("只读取应用名称和标识，不读取窗口正文。结果会随对话保存在本机，并发送给你配置的模型服务商（{0}）。本次不会截图、点击或输入。", [String(describing: PupuNative.text(provider, locale: uiLocale))], locale: uiLocale)
        alert.addButton(withTitle: PupuNative.text("取消", locale: uiLocale)); alert.addButton(withTitle: PupuNative.text("允许本次查看", locale: uiLocale))
        self.showDesktopAlert(alert, args: args, trust: .inventory(provider: provider)) { response in
          guard response == .alertSecondButtonReturn else {
            result(FlutterError(code: "desktop_denied", message: PupuNative.text("你取消了本次桌面查看。", locale: uiLocale), details: nil)); return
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
          result(FlutterError(code: "desktop_target", message: PupuNative.text("没有找到这个已安装应用，请核对应用名称。", locale: uiLocale), details: nil)); return
        }
        let name = FileManager.default.displayName(atPath: url.path)
        let alert = NSAlert()
        alert.messageText = PupuNative.text("允许 Pupu 打开「{0}」？", [String(describing: name)], locale: uiLocale)
        alert.informativeText = PupuNative.text("应用标识：{0}\n系统将打开或切换到此应用。{1}不会执行脚本；仅允许这次打开不会授予窗口读写权限。若选择始终允许，范围包含该应用的日常读取与操作，后续按需选择目标窗口。", [String(describing: bundle), String(describing: bundle == "com.apple.finder" ? PupuNative.text("访达将显示你的主文件夹。", locale: uiLocale) : "")], locale: uiLocale)
        alert.addButton(withTitle: PupuNative.text("取消", locale: uiLocale)); alert.addButton(withTitle: PupuNative.text("打开应用", locale: uiLocale))
        self.showDesktopAlert(alert, args: args, trust: self.applicationGrant(bundle, provider: args["provider"] as? String ?? "当前服务商", path: url)) { response in
          guard response == .alertSecondButtonReturn,
                NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) == url,
                Bundle(url: url)?.bundleIdentifier == bundle else {
            result(FlutterError(code: "desktop_denied", message: PupuNative.text("本次未获批准或应用已变化，不会打开。", locale: uiLocale), details: nil)); return
          }
          let config = NSWorkspace.OpenConfiguration()
          config.activates = true
          let completed: (NSRunningApplication?, Error?) -> Void = { app, error in
            DispatchQueue.main.async {
              guard error == nil, let app = app, app.bundleIdentifier == bundle else {
                result(FlutterError(code: "desktop_open", message: PupuNative.text("系统未能确认应用已打开，不会自动重试。", locale: uiLocale), details: nil)); return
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
          result(FlutterError(code: "desktop_target", message: PupuNative.text("该应用尚未运行，请先自行打开。", locale: uiLocale), details: nil)); return
        }
        let provider = String((args["provider"] as? String ?? "当前服务商").prefix(100))
        let control = args["control"] as? Bool == true
        let alert = NSAlert()
        alert.messageText = control ? PupuNative.text("选择让 Pupu 操作的窗口", locale: uiLocale) : PupuNative.text("允许 Pupu 查看「{0}」的窗口列表？", [String(describing: app.localizedName ?? bundle)], locale: uiLocale)
        alert.informativeText = PupuNative.text("先选窗口，再读正文。正文会保存在本机并发送给 {0}。不截图、不点击。请勿选择含密码的窗口。缺辅助功能权限会失败。", [String(describing: PupuNative.text(provider, locale: uiLocale))], locale: uiLocale)
        if control { alert.informativeText = PupuNative.text("任务：{0}\n先列出「{1}」的窗口供你选择。只对选定窗口操作，可随时停止。不截图、不运行脚本。窗口文字会发送给 {2} 并存本机。", [String(describing: String((args["goal"] as? String ?? "").prefix(300))), String(describing: app.localizedName ?? bundle), String(describing: PupuNative.text(provider, locale: uiLocale))], locale: uiLocale) }
        alert.addButton(withTitle: PupuNative.text("取消", locale: uiLocale)); alert.addButton(withTitle: PupuNative.text("选择窗口", locale: uiLocale))
        self.showDesktopAlert(alert, args: args, trust: self.applicationGrant(bundle, provider: provider, path: app.bundleURL)) { response in
          guard response == .alertSecondButtonReturn, !app.isTerminated else {
            result(FlutterError(code: "desktop_denied", message: PupuNative.text("本次界面读取未获批准。", locale: uiLocale), details: nil)); return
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
          result(FlutterError(code: "desktop_target", message: PupuNative.text("原应用或窗口已变化，请重新发起查看。", locale: uiLocale), details: nil)); return
        }
        let provider = String((args["provider"] as? String ?? "当前服务商").prefix(100))
        let control = args["control"] as? Bool == true
        let alert = NSAlert()
        alert.messageText = control ? PupuNative.text("选择本次允许操作的窗口", locale: uiLocale) : PupuNative.text("选择本次允许读取的窗口", locale: uiLocale)
        alert.informativeText = PupuNative.text("应用：{0}，共 {1} 个窗口。只读取下方选定窗口的文字，发送给 {2} 并保存在本机对话中。不截图、不点击、不输入。", [String(describing: app.localizedName ?? bundle), String(describing: windows.count), String(describing: PupuNative.text(provider, locale: uiLocale))], locale: uiLocale)
        if control { alert.informativeText = PupuNative.text("任务：{0}\n应用：{1}，共 {2} 个窗口。只操作选定窗口。界面文字会发送给 {3} 并存本机。不截图、不按坐标。最长 10 分钟、空闲 2 分钟、最多 60 次操作。", [String(describing: String((args["goal"] as? String ?? "").prefix(300))), String(describing: app.localizedName ?? bundle), String(describing: windows.count), String(describing: PupuNative.text(provider, locale: uiLocale))], locale: uiLocale) }
        alert.informativeText += "\n" + PupuNative.text("请核对所选窗口的位置、大小或蓝色边框后再允许；没有标题也可以选择。", locale: uiLocale)
        let choice = PupuWindowChoice(pid: rawPid, windows: windows, locale: uiLocale)
        alert.accessoryView = choice.view
        alert.addButton(withTitle: PupuNative.text("取消", locale: uiLocale)); alert.addButton(withTitle: control ? PupuNative.text("允许操作选定窗口", locale: uiLocale) : PupuNative.text("允许读取选定窗口", locale: uiLocale))
        self.showDesktopAlert(alert, args: args, choice: choice, trust: self.applicationGrant(bundle, provider: provider, path: app.bundleURL)) { response in
          choice.refresh()
          let chosenId = choice.approvedWindowId
          choice.close()
          guard response == .alertSecondButtonReturn, let chosenId = chosenId, !app.isTerminated,
                self.desktopReadApprovals[pid_t(rawPid)] == bundle else {
            result(FlutterError(code: "desktop_denied", message: PupuNative.text("你取消了本次窗口读取。", locale: uiLocale), details: nil)); return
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
          result(FlutterError(code: "codex_open", message: PupuNative.text("无法在客户端打开，Codex对话ID已保留。", locale: uiLocale), details: nil)); return
        }
        result(true)
      case "codexAuthorize":
        guard let args = call.arguments as? [String: Any], let kind = args["kind"] as? String,
              ["task", "approval", "configure"].contains(kind),
              JSONSerialization.isValidJSONObject(args),
              let data = try? JSONSerialization.data(withJSONObject: args, options: [.prettyPrinted, .sortedKeys]), data.count <= 150000,
              let details = String(data: data, encoding: .utf8) else {
          result(FlutterError(code: "codex_request", message: PupuNative.text("Codex请求不正确。", locale: uiLocale), details: nil)); return
        }
        if kind == "task" || kind == "approval" {
          guard let cwd = args["cwd"] as? String,
                (try? PupuFileAccess.check(cwd, roots: self.fileAccess.paths, protected: PupuStorage.support.path, writing: true)) != nil else {
            result(FlutterError(code: "codex_project", message: PupuNative.text("请先授权Codex要使用的项目文件夹。", locale: uiLocale), details: nil)); return
          }
        }
        let alert = NSAlert()
        alert.messageText = kind == "configure" ? PupuNative.text("连接这个 Codex 程序？", locale: uiLocale) : kind == "approval" ? PupuNative.text("Codex 请求进一步操作", locale: uiLocale) : PupuNative.text("把这个任务交给 Codex？", locale: uiLocale)
        alert.informativeText = PupuNative.text("任务和结果交给本机 Codex，并存两处本地记录。后台任务用写入沙箱；客户端原对话沿用自己的权限。恢复 CLI 对话前先停其他终端。取消不派发，结果未知不重发。{0}", [String(describing: args["desktopNew"] as? Bool == true ? PupuNative.text("新对话先在后台执行，完成后在客户端打开，避免两个实例同时接管。", locale: uiLocale) : "")], locale: uiLocale)
        let preview = NSTextView(frame: NSRect(x: 0, y: 0, width: 540, height: 240))
        preview.isEditable = false; preview.font = .systemFont(ofSize: 13)
        if kind == "task" {
          preview.string = PupuNative.text("项目：{0}\n运行方式：{1}\n对话：{2}\n\n任务：\n{3}", [String(describing: args["cwd"] as? String ?? ""), String(describing: args["backend"] as? String == "desktop" ? PupuNative.text("Codex 客户端", locale: uiLocale) : PupuNative.text("Codex 后台", locale: uiLocale)), String(describing: args["threadId"] as? String ?? PupuNative.text("新建", locale: uiLocale)), String(describing: args["message"] as? String ?? "")], locale: uiLocale)
        } else if kind == "configure" {
          preview.string = PupuNative.text("使用这个已安装的 Codex 程序：\n{0}", [String(describing: args["binary"] as? String ?? "")], locale: uiLocale)
        } else {
          preview.string = PupuNative.text("Codex 请求的具体操作与修改：\n", locale: uiLocale) + details
        }
        let scroll = NSScrollView(frame: preview.frame); scroll.hasVerticalScroller = true; scroll.documentView = preview
        alert.accessoryView = scroll
        let resumeCLI = kind == "task" && args["backend"] as? String == "cli" && args["target"] as? String == "existing"
        alert.addButton(withTitle: PupuNative.text("取消", locale: uiLocale)); alert.addButton(withTitle: resumeCLI ? PupuNative.text("原 CLI 已停止，继续", locale: uiLocale) : PupuNative.text("允许这次", locale: uiLocale))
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
          result(FlutterError(code: "desktop_parameters", message: PupuNative.text("电脑操作参数不正确，本次不会执行。", locale: uiLocale), details: nil)); return
        }
        let targets: [[String: Any]]
        do {
          let known = args["knownTargets"] as? [[String: Any]] ?? []
          guard PupuComputerTargets.valid(known) else { throw CocoaError(.fileNoSuchFile) }
          targets = try PupuComputerTargets.capture(parameters, resolveNames: PupuPersistentGrant.routine(name, parameters)) + known
        }
        catch PupuApplicationSelector.Failure.notFound {
          result(FlutterError(code: "desktop_app_not_found", message: PupuNative.text("没有找到与名称匹配的运行中应用，请提供应用标识或重新选择。", locale: uiLocale), details: nil)); return
        }
        catch PupuApplicationSelector.Failure.ambiguous {
          result(FlutterError(code: "desktop_app_ambiguous", message: PupuNative.text("有多个运行中应用匹配这个名称，请提供进程标识或重新选择。", locale: uiLocale), details: nil)); return
        }
        catch { result(FlutterError(code: "desktop_target", message: PupuNative.text("目标应用或窗口已变化，请重新读取并核对。", locale: uiLocale), details: nil)); return }
        let labels = ["list_apps":PupuNative.text("查看应用列表", locale: uiLocale), "list_windows":PupuNative.text("查看窗口列表", locale: uiLocale), "launch_app":PupuNative.text("打开应用或指定目标", locale: uiLocale),
          "kill_app":PupuNative.text("结束应用", locale: uiLocale), "bring_to_front":PupuNative.text("切换到目标窗口", locale: uiLocale), "set_window_frame":PupuNative.text("移动或调整窗口", locale: uiLocale), "invoke_menu":PupuNative.text("操作应用菜单", locale: uiLocale),
          "click":PupuNative.text("点击", locale: uiLocale), "double_click":PupuNative.text("双击", locale: uiLocale), "right_click":PupuNative.text("右键", locale: uiLocale), "drag":PupuNative.text("拖动", locale: uiLocale), "type_text":PupuNative.text("输入文字", locale: uiLocale), "press_key":PupuNative.text("按键", locale: uiLocale), "hotkey":PupuNative.text("按组合键", locale: uiLocale), "set_value":PupuNative.text("设置控件值", locale: uiLocale), "scroll":PupuNative.text("滚动", locale: uiLocale),
          "clipboard_read":PupuNative.text("读取剪贴板", locale: uiLocale), "clipboard_write":PupuNative.text("写入剪贴板", locale: uiLocale), "get_desktop_state":PupuNative.text("截图整个桌面", locale: uiLocale), "get_window_state":PupuNative.text("读取窗口状态", locale: uiLocale), "verify_state":PupuNative.text("检查操作效果", locale: uiLocale), "zoom":PupuNative.text("查看窗口截图局部", locale: uiLocale),
          "get_browser_state":PupuNative.text("读取浏览器页面", locale: uiLocale), "browser_prepare":PupuNative.text("连接或准备浏览器", locale: uiLocale), "browser_navigate":PupuNative.text("打开网页", locale: uiLocale), "browser_click":PupuNative.text("点击网页元素", locale: uiLocale), "browser_type":PupuNative.text("输入网页内容", locale: uiLocale), "browser_dialog":PupuNative.text("处理网页弹窗", locale: uiLocale), "browser_set_input_files":PupuNative.text("向网页选择本地文件", locale: uiLocale), "browser_download":PupuNative.text("下载文件", locale: uiLocale), "browser_pointer":PupuNative.text("操作网页指针", locale: uiLocale), "page":PupuNative.text("执行浏览器兼容操作", locale: uiLocale),
          "run_steps":PupuNative.text("执行这一批量步骤", locale: uiLocale), "run_script":PupuNative.text("执行下方整段电脑操作脚本", locale: uiLocale), "start_recording":PupuNative.text("开始录制操作", locale: uiLocale), "stop_recording":PupuNative.text("结束录制", locale: uiLocale), "replay_trajectory":PupuNative.text("重放已保存的操作轨迹", locale: uiLocale), "install_extension":PupuNative.text("预览或安装指定组件", locale: uiLocale), "install_ffmpeg":PupuNative.text("安装 FFmpeg 录制组件", locale: uiLocale), "check_permissions":PupuNative.text("检查或请求系统权限", locale: uiLocale)]
        let label = name == "click" && parameters["action"] as? String == "open" ? PupuNative.text("打开指定项目", locale: uiLocale) : labels[name] ?? PupuNative.text("执行电脑工具操作", locale: uiLocale)
        let scope = targets.map { target in
          "\(target["name"] as? String ?? PupuNative.text("应用", locale: uiLocale))（\(target["bundleId"] as? String ?? "")）\((target["windowId"] as? Int).map { PupuNative.text(" · 窗口 #{0}", [String(describing: $0)], locale: uiLocale) } ?? "")"
        }.joined(separator: "\n")
        let provider = String((args["provider"] as? String ?? "当前服务商").prefix(100))
        let alert = NSAlert()
        alert.messageText = PupuNative.text("允许 Pupu {0}？", [String(describing: label)], locale: uiLocale)
        alert.informativeText = PupuNative.text("目的：{0}\n{1}\n{2}\n工具：{3}。批准后执行一次，结果未知不重跑。结果会发送给 {4}。{5}\n最长 10 分钟、空闲 2 分钟、最多 60 次调用；批准脚本会执行整段。", [String(describing: goal), String(describing: scope.isEmpty ? PupuNative.text("范围见下方完整参数；可能涉及桌面、剪贴板或组件状态。", locale: uiLocale) : scope), String(describing: String((args["knownContext"] as? String ?? "").prefix(2000))), String(describing: name), String(describing: PupuNative.text(provider, locale: uiLocale)), String(describing: args["imagesSupported"] as? Bool == true ? PupuNative.text("截图可发送给当前视觉模型。", locale: uiLocale) : PupuNative.text("当前模型不支持图像，截图不会作为图像发送给它。", locale: uiLocale))], locale: uiLocale)
        let preview = NSTextView(frame: NSRect(x: 0, y: 0, width: 500, height: 220))
        preview.isEditable = false; preview.font = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)
        preview.string = json + ((parameters["script"] as? String).map { PupuNative.text("\n\n即将执行的整段脚本：\n", locale: uiLocale) + $0 } ?? "") + ((args["componentPlan"] as? String).map { PupuNative.text("\n\n此前组件预览（来源与许可）：\n", locale: uiLocale) + $0 } ?? "")
        let scroll = NSScrollView(frame: preview.frame); scroll.hasVerticalScroller = true; scroll.documentView = preview
        let holder = NSView(frame: NSRect(x: 0, y: 0, width: 500, height: 220))
        holder.addSubview(scroll)
        var choice: PupuWindowChoice?
        if targets.count == 1, let pid = targets[0]["pid"] as? Int, let id = targets[0]["windowId"] as? Int {
          let selected = PupuWindowChoice(pid: pid, windows: [["windowId": id, "title": ""]], locale: uiLocale)
          choice = selected; holder.setFrameSize(NSSize(width: 500, height: 325))
          selected.view.setFrameOrigin(NSPoint(x: 0, y: 225)); holder.addSubview(selected.view)
        }
        alert.accessoryView = holder
        alert.addButton(withTitle: PupuNative.text("取消并停止", locale: uiLocale)); alert.addButton(withTitle: name == "run_script" ? PupuNative.text("批准整段脚本", locale: uiLocale) : PupuNative.text("允许这次操作", locale: uiLocale))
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
          guard response == .alertSecondButtonReturn else {
            result(FlutterError(code: "desktop_denied", message: PupuNative.text("操作已取消或目标变化，本轮电脑控制已停止。", locale: uiLocale), details: nil)); return
          }
          guard PupuComputerTargets.valid(targets) else {
            result(FlutterError(code: "desktop_target", message: PupuNative.text("原窗口控制已结束或目标不正确，本次不会执行。", locale: uiLocale), details: nil)); return
          }
          result(["approved": true, "targets": targets, "authorizationRevision": PupuOperationTrustScope.key("desktop-grants", args: ["grants": self.operationTrust]) ?? ""])
        }
      case "desktopValidateTool":
        let recoveryArgs = call.arguments as? [String: Any] ?? [:]
        if recoveryArgs["_desktopRecovery"] as? Bool == true {
          let session = CGSessionCopyCurrentDictionary() as? [String: Any]
          guard PupuRecoveryAuthority.valid(expected: recoveryArgs["authorizationRevision"] as? String,
                current: PupuOperationTrustScope.key("desktop-grants", args: ["grants": self.operationTrust]),
                sessionAvailable: session != nil, locked: session?["CGSSessionScreenIsLocked"] as? Bool ?? false) else {
            result(FlutterError(code: "desktop_target", message: PupuNative.text("原窗口控制已结束或目标不正确，本次不会执行。", locale: uiLocale), details: nil)); return
          }
        }
        guard let args = call.arguments as? [String: Any], let targets = args["targets"] as? [[String: Any]], PupuComputerTargets.valid(targets) else {
          result(FlutterError(code: "desktop_target", message: PupuNative.text("电脑操作目标已变化，未继续执行。", locale: uiLocale), details: nil)); return
        }
        if recoveryArgs["_desktopRecovery"] as? Bool == true { result(["recoveryValid": true]) } else { result(true) }
      case "desktopConfirmAction":
        guard let args = call.arguments as? [String: Any], let rawPid = args["pid"] as? Int,
              rawPid > 0, rawPid <= Int(Int32.max), let bundle = args["bundleId"] as? String,
              let windowId = args["windowId"] as? Int, self.desktopControlWindows[pid_t(rawPid)] == windowId,
              self.desktopReadApprovals[pid_t(rawPid)] == bundle,
              let app = NSRunningApplication(processIdentifier: pid_t(rawPid)), !app.isTerminated, app.bundleIdentifier == bundle,
              let action = args["action"] as? String, ["click", "open", "type_text", "press_key", "scroll"].contains(action),
              let element = args["element"] as? String, element.count <= 500 else {
          result(FlutterError(code: "desktop_target", message: PupuNative.text("原窗口控制已结束或目标不正确，本次不会执行。", locale: uiLocale), details: nil)); return
        }
        let names = ["click": PupuNative.text("点击", locale: uiLocale), "open": PupuNative.text("打开文件或文件夹", locale: uiLocale), "type_text": PupuNative.text("输入文字", locale: uiLocale), "press_key": PupuNative.text("按键", locale: uiLocale), "scroll": PupuNative.text("滚动", locale: uiLocale)]
        let alert = NSAlert()
        alert.messageText = PupuNative.text("允许 Pupu 执行这一步？", locale: uiLocale)
        alert.informativeText = PupuNative.text("应用：{0} · 窗口 #{1}\n操作：{2}\n请核对下方目标及内容，确认后立即执行；不会自动重复执行。不想继续可点取消，本次窗口控制会结束。", [String(describing: app.localizedName ?? bundle), String(describing: windowId), String(describing: names[action] ?? action)], locale: uiLocale)
        let preview = NSTextView(frame: NSRect(x: 0, y: 0, width: 460, height: 145))
        preview.isEditable = false
        preview.font = NSFont.systemFont(ofSize: 13)
        let extra = action == "type_text" ? PupuNative.text("\n输入内容：\n{0}", [String(describing: String((args["text"] as? String ?? "").prefix(4000)))], locale: uiLocale) : action == "press_key" ? PupuNative.text("\n按键：{0}", [String(describing: args["key"] as? String ?? "")], locale: uiLocale) : action == "scroll" ? PupuNative.text("\n方向：{0}，步数：{1}", [String(describing: args["direction"] as? String ?? ""), String(describing: args["amount"] as? Int ?? 3)], locale: uiLocale) : ""
        preview.string = PupuNative.text("目标元素：{0}{1}", [String(describing: element), String(describing: extra)], locale: uiLocale)
        let scroll = NSScrollView(frame: preview.frame)
        scroll.hasVerticalScroller = true; scroll.documentView = preview
        alert.accessoryView = scroll
        alert.addButton(withTitle: PupuNative.text("取消", locale: uiLocale)); alert.addButton(withTitle: PupuNative.text("执行这一步", locale: uiLocale))
        self.showDesktopAlert(alert, args: args, trust: self.applicationGrant(bundle, provider: args["provider"] as? String ?? "当前服务商", path: app.bundleURL)) { response in
          guard response == .alertSecondButtonReturn else {
            result(FlutterError(code: "desktop_denied", message: PupuNative.text("这一步已取消，本次窗口控制已结束，不会执行。", locale: uiLocale), details: nil)); return
          }
          guard !app.isTerminated, self.desktopControlWindows[pid_t(rawPid)] == windowId else {
            result(FlutterError(code: "desktop_target", message: PupuNative.text("原窗口控制已结束或目标不正确，本次不会执行。", locale: uiLocale), details: nil)); return
          }
          result(true)
        }
      case "desktopValidateTarget", "desktopReleaseTarget":
        guard let args = call.arguments as? [String: Any], let rawPid = args["pid"] as? Int,
              rawPid > 0, rawPid <= Int(Int32.max), let bundle = args["bundleId"] as? String else {
          result(FlutterError(code: "desktop_target", message: PupuNative.text("桌面读取目标无效。", locale: uiLocale), details: nil)); return
        }
        let pid = pid_t(rawPid)
        if call.method == "desktopReleaseTarget" { self.desktopReadApprovals.removeValue(forKey: pid); self.desktopControlWindows.removeValue(forKey: pid); result(true); return }
        guard self.desktopReadApprovals[pid] == bundle, let app = NSRunningApplication(processIdentifier: pid),
              !app.isTerminated, app.bundleIdentifier == bundle else {
          result(FlutterError(code: "desktop_target", message: PupuNative.text("原应用已退出或本次授权已失效，请重新确认。", locale: uiLocale), details: nil)); return
        }
        result(true)
      case "remoteGrantFolder":
        guard let args = call.arguments as? [String: Any], args["_remoteContext"] is String,
              let path = args["path"] as? String, path.hasPrefix("/") else {
          result(FlutterError(code: "folder", message: PupuNative.text("远程文件夹请求无效。", locale: uiLocale), details: nil)); return
        }
        let url = URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL
        guard url.path != "/", url.path != NSHomeDirectory(), !NSHomeDirectory().hasPrefix(url.path + "/"),
              (try? PupuFileAccess.check(url.path, roots: [url.path], protected: PupuStorage.support.path)) != nil,
              (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else {
          result(FlutterError(code: "folder", message: PupuNative.text("请选择存在的具体文件夹，不能授权整个磁盘、主目录或 Pupu 数据目录。", locale: uiLocale), details: nil)); return
        }
        let alert = NSAlert(); alert.messageText = PupuNative.text("允许 Pupu 访问这个 Mac 文件夹？", locale: uiLocale)
        alert.informativeText = PupuNative.text("Mac 路径：{0}\n授权后可以读写此文件夹。命令和电脑操作仍需单独批准。移除授权不会删除文件；macOS 隐私权限首次仍需在 Mac 本机开启。", [String(describing: url.path)], locale: uiLocale)
        self.remoteAlert(alert, args: args) { response in
          guard response["approved"] as? Bool == true,
                url.resolvingSymlinksInPath().path == url.path,
                (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else {
            result(FlutterError(code: "folder", message: PupuNative.text("文件夹授权已取消或路径变化。", locale: uiLocale), details: nil)); return
          }
          do { try self.fileAccess.add([url]); result(self.fileAccess.paths) }
          catch { result(FlutterError(code: "folder", message: PupuNative.text("系统未允许访问此文件夹，请在 Mac 检查权限。", locale: uiLocale), details: nil)) }
        }
      case "requestFolder":
        // Model-initiated permission request: confirm if a valid folder is given,
        // else let the user pick.
        guard let args = call.arguments as? [String: Any] else {
          result(FlutterError(code: "folder", message: PupuNative.text("文件夹请求无效。", locale: uiLocale), details: nil)); return
        }
        let reason = (args["reason"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let hinted = (args["path"] as? String).flatMap { value -> URL? in
          guard value.hasPrefix("/") else { return nil }
          return URL(fileURLWithPath: value).resolvingSymlinksInPath().standardizedFileURL
        }
        func grantable(_ url: URL) -> Bool {
          guard url.path != "/", url.path != NSHomeDirectory(), !NSHomeDirectory().hasPrefix(url.path + "/"),
                (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true,
                (try? PupuFileAccess.check(url.path, roots: [url.path], protected: PupuStorage.support.path)) != nil else { return false }
          return true
        }
        self.ignoresMouseEvents = false
        NSApp.activate(ignoringOtherApps: true)
        if let url = hinted, grantable(url) {
          let alert = NSAlert()
          alert.messageText = PupuNative.text("Pupu 想要访问这个文件夹", locale: uiLocale)
          alert.informativeText = reason.isEmpty
            ? PupuNative.text("Mac 路径：{0}\n授权后可以读写此文件夹。命令和电脑操作仍需单独批准。移除授权不会删除文件；macOS 隐私权限首次仍需在 Mac 本机开启。", [String(describing: url.path)], locale: uiLocale)
            : PupuNative.text("Mac 路径：{0}\n原因：{1}\n授权后可以读写此文件夹。命令和电脑操作仍需单独批准。", [String(describing: url.path), String(describing: reason)], locale: uiLocale)
          alert.addButton(withTitle: PupuNative.text("授权", locale: uiLocale))
          alert.addButton(withTitle: PupuNative.text("取消", locale: uiLocale))
          alert.beginSheetModal(for: self) { response in
            guard response == .alertFirstButtonReturn else {
              result(FlutterError(code: "folder", message: PupuNative.text("用户没有授权这个文件夹，不要重复请求。", locale: uiLocale), details: nil)); return
            }
            do { try self.fileAccess.add([url]); result(self.fileAccess.paths) }
            catch { result(FlutterError(code: "folder", message: PupuNative.text("系统未允许访问此文件夹，请在 Mac 检查权限。", locale: uiLocale), details: nil)) }
          }
        } else {
          let panel = NSOpenPanel()
          panel.title = PupuNative.text("让 Pupu 访问文件夹", locale: uiLocale)
          panel.message = reason.isEmpty ? PupuNative.text("可按住 Command 多选；新授权会保留已有文件夹。", locale: uiLocale) : reason
          panel.prompt = PupuNative.text("授权文件夹", locale: uiLocale)
          panel.canChooseDirectories = true
          panel.canChooseFiles = false
          panel.allowsMultipleSelection = true
          panel.begin { response in
            guard response == .OK, !panel.urls.isEmpty else {
              result(FlutterError(code: "folder", message: PupuNative.text("用户没有授权文件夹，不要重复请求。", locale: uiLocale), details: nil)); return
            }
            do { try self.fileAccess.add(panel.urls); result(self.fileAccess.paths) }
            catch { result(FlutterError(code: "folder", message: PupuNative.text("所选文件夹没能全部完成授权，已有授权保持不变。", locale: uiLocale), details: nil)) }
          }
        }
      case "chooseFolder":
        self.ignoresMouseEvents = false
        NSApp.activate(ignoringOtherApps: true)
        let panel = NSOpenPanel()
        panel.title = PupuNative.text("让 Pupu 访问文件夹", locale: uiLocale)
        panel.message = PupuNative.text("可按住 Command 多选；新授权会保留已有文件夹。", locale: uiLocale)
        panel.prompt = PupuNative.text("授权文件夹", locale: uiLocale)
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = true
        panel.begin { response in
          guard response == .OK, !panel.urls.isEmpty else { result(nil); return }
          do { try self.fileAccess.add(panel.urls); result(self.fileAccess.paths) }
          catch { result(FlutterError(code: "folder", message: PupuNative.text("所选文件夹没能全部完成授权，已有授权保持不变。", locale: uiLocale), details: nil)) }
        }
      case "remoteSpaceStorage":
        guard let args = call.arguments as? [String: Any], args["_remoteContext"] is String,
              let id = args["spaceId"] as? String, let keys = args["keys"] as? [String] else { result(nil); return }
        PupuSpaceStorageReader().read(id: id, keys: keys, completion: result)
      case "remoteSpaceSnapshot":
        guard let args = call.arguments as? [String: Any], args["_remoteContext"] is String,
              let id = args["spaceId"] as? String else { result(nil); return }
        PupuSpaceView.snapshot(id: id, completion: result)
      case "remoteDocumentText":
        guard let args = call.arguments as? [String: Any], args["_remoteContext"] is String,
              let kind = args["kind"] as? String, ["pdf", "docx", "xlsx"].contains(kind),
              let encoded = args["bytesBase64"] as? String,
              let data = Data(base64Encoded: encoded), !data.isEmpty,
              data.count <= PupuAttachmentLimits.maxFileBytes else { result(nil); return }
        DispatchQueue.global(qos: .userInitiated).async {
          let extracted: [String: Any]
          switch kind {
          case "pdf": extracted = PupuAttachmentLimits.pdfExtraction(data)
          case "docx": extracted = PupuAttachmentLimits.wordExtraction(data)
          default: extracted = PupuAttachmentLimits.remoteWorkbook(data)
          }
          DispatchQueue.main.async { result(extracted) }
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
            chosen.append(["name": name, "reason": PupuNative.text("读不了这个文件", locale: uiLocale)])
            continue
          }
          if let refusal = PupuAttachmentLimits.refusal(size: size, total: total) {
            chosen.append(["name": name, "reason": refusal])
            continue
          }
          guard let data = try? Data(contentsOf: url), data.count == size else {
            chosen.append(["name": name, "reason": PupuNative.text("读取失败或内容大小异常", locale: uiLocale)])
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
          } else if mime == PupuAttachmentLimits.wordMime {
            entry.merge(PupuAttachmentLimits.wordExtraction(data)) { _, new in new }
          } else if mime == PupuAttachmentLimits.spreadsheetMime {
            entry.merge(PupuAttachmentLimits.spreadsheetExtraction(data)) { _, new in new }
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
            chosen.append(["name": name, "reason": PupuNative.text("读不了这个文件", locale: uiLocale)])
            continue
          }
          if let refusal = PupuAttachmentLimits.refusal(size: size, total: total) {
            chosen.append(["name": name, "reason": refusal])
            continue
          }
          guard let data = try? Data(contentsOf: url), data.count == size else {
            chosen.append(["name": name, "reason": PupuNative.text("读取失败或内容大小异常", locale: uiLocale)])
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
          } else if mime == PupuAttachmentLimits.wordMime {
            entry.merge(PupuAttachmentLimits.wordExtraction(data)) { _, new in new }
          } else if mime == PupuAttachmentLimits.spreadsheetMime {
            entry.merge(PupuAttachmentLimits.spreadsheetExtraction(data)) { _, new in new }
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
            chosen.append(["name": PupuNative.text("剪贴板图片.png", locale: uiLocale), "reason": PupuAttachmentLimits.tooMany])
          } else if let refusal = PupuAttachmentLimits.refusal(size: png.count, total: total) {
            chosen.append(["name": PupuNative.text("剪贴板图片.png", locale: uiLocale), "reason": refusal])
          } else {
            total += png.count
            chosen.append(["name": PupuNative.text("剪贴板图片.png", locale: uiLocale), "mime": "image/png", "bytesBase64": png.base64EncodedString()])
          }
        }
        result(chosen)
      case "runActivity":
        // Reference-counted App Nap suppression: one token per requester id, so releasing
        // one id can never end another task's activity. The option deliberately still
        // allows idle system sleep — this reduces the chance of App Nap, it does not
        // promise that work continues while the machine is asleep.
        guard let payload = call.arguments as? [String: Any], let id = payload["id"] as? String else {
          result(FlutterError(code: "activity", message: PupuNative.text("缺少任务标识。", locale: uiLocale), details: nil)); return
        }
        if payload["active"] as? Bool == true {
          if self.activityTokens[id] == nil {
            self.activityTokens[id] = ProcessInfo.processInfo.beginActivity(
              options: .userInitiatedAllowingIdleSystemSleep, reason: PupuNative.text("Pupu 正在执行任务", locale: uiLocale))
          }
        } else if let token = self.activityTokens.removeValue(forKey: id) {
          ProcessInfo.processInfo.endActivity(token)
        }
        result(self.activityTokens.count)
      case "listFolders":
        result(self.fileAccess.paths)
      case "removeFolder":
        guard let path = call.arguments as? String else {
          result(FlutterError(code: "folder", message: PupuNative.text("请选择要移除的授权文件夹。", locale: uiLocale), details: nil)); return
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
        guard let args = call.arguments as? [String: Any], let action = args["action"] as? String else { result(FlutterError(code: "permissions", message: PupuNative.text("授权请求不正确。", locale: uiLocale), details: nil)); return }
        if action == "revoke", let id = args["id"] as? String {
          var grants = self.operationTrust; grants.removeValue(forKey: id); self.operationTrust = grants
        } else if action != "list" { result(FlutterError(code: "permissions", message: PupuNative.text("授权操作不正确。", locale: uiLocale), details: nil)); return }
        result(self.operationTrust.keys.sorted().map { id -> [String: Any] in
          let saved = self.operationTrust[id] ?? [:]
          let view = PupuPersistentGrant(key: id, label: saved["label"] as? String ?? PupuNative.text("已允许的操作", locale: uiLocale),
            button: "", detail: saved["scope"] as? String ?? "", metadata: saved).localized(uiLocale)
          return ["id": id, "label": view.label, "scope": view.detail]
        })
      case "commandTrust":
        // Before asking in chat, check folder trust; sandbox-external commands always
        // ask.
        guard let args = call.arguments as? [String: Any], let cwd = args["cwd"] as? String else {
          result(FlutterError(code: "trust", message: PupuNative.text("授权请求不正确。", locale: uiLocale), details: nil)); return
        }
        guard (args["execution"] as? String) != "host" else { result(["trusted": false]); return }
        self.pruneCommandTrust()
        do {
          let directory = try PupuFileAccess.check(cwd, roots: self.fileAccess.paths, protected: PupuStorage.support.path, writing: true)
          let root = self.fileAccess.paths.filter { directory.path == $0 || directory.path.hasPrefix($0 + "/") }.max(by: { $0.count < $1.count })
          let trusted = UserDefaults.standard.stringArray(forKey: "pupu.commandTrustedFolders") ?? []
          result(["trusted": root.map { trusted.contains($0) } ?? false])
        } catch { result(["trusted": false]) }
      case "runCommand":
        // These bounds must match the harness tool schema and the command worker:
        // approving a request that the worker would then reject wastes the click.
        // UTF-8 bytes are never fewer than the other layers' counts, so this bound
        // stays the strictest one and can only reject before the sheet is shown.
        guard let args = call.arguments as? [String: Any], let id = args["commandId"] as? String,
              let command = args["command"] as? String, !command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              command.utf8.count <= 8000, let cwd = args["cwd"] as? String,
              let reason = args["reason"] as? String, reason.count <= 300 else {
          result(FlutterError(code: "command", message: PupuNative.text("命令请求不正确。", locale: uiLocale), details: nil)); return
        }
        if let rawTimeout = args["timeoutSeconds"], !(rawTimeout is NSNull),
           !((rawTimeout as? Int).map { (1...600).contains($0) } ?? false) {
          result(FlutterError(code: "command", message: PupuNative.text("命令超时必须是 1 到 600 之间的整数秒。", locale: uiLocale), details: nil)); return
        }
        let mode = args["execution"] as? String ?? "sandbox"
        guard ["sandbox", "host"].contains(mode) else { result(FlutterError(code: "command", message: PupuNative.text("命令执行方式不正确。", locale: uiLocale), details: nil)); return }
        let outside = mode == "host"
        let support = PupuStorage.support.path
        do {
          let directory = try PupuFileAccess.check(cwd, roots: self.fileAccess.paths, protected: support, writing: true)
          guard (try directory.resourceValues(forKeys: [.isDirectoryKey])).isDirectory == true else { throw CocoaError(.fileReadInvalidFileName) }
          let alert = NSAlert()
          alert.messageText = outside ? PupuNative.text("允许 Pupu 在沙箱外运行这条命令？", locale: uiLocale) : PupuNative.text("允许 Pupu 运行这条命令？", locale: uiLocale)
          alert.informativeText = PupuNative.text("目的：{0}\n工作目录：{1}\n\n命令可读取普通文件、访问网络，包括推送代码；只允许写入当前已授权文件夹。隐私凭据和 Pupu 数据受保护。子进程同样受限，不会自动以无限制方式重试。", [String(describing: reason), String(describing: directory.path)], locale: uiLocale)
          if outside {
            alert.informativeText = PupuNative.text("目的：{0}\n工作目录：{1}\n\n以你的 macOS 用户权限运行，不是管理员提权。可访问该用户可访问的文件、网络和系统服务；原文件夹沙箱限制不再生效。系统隐私权限仍可能要求在 Mac 确认。不会自动在沙箱外重试。", [String(describing: reason), String(describing: directory.path)], locale: uiLocale)
          }
          let commandView = NSTextView(frame: NSRect(x: 0, y: 0, width: 540, height: 130))
          commandView.string = command; commandView.isEditable = false
          commandView.font = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)
          let scroll = NSScrollView(frame: commandView.frame)
          scroll.hasVerticalScroller = true; scroll.documentView = commandView
          alert.accessoryView = scroll
          alert.addButton(withTitle: PupuNative.text("取消", locale: uiLocale)); alert.addButton(withTitle: PupuNative.text("运行", locale: uiLocale))
          if !outside { alert.addButton(withTitle: PupuNative.text("始终允许此文件夹", locale: uiLocale)) }
          let trustRoot = self.fileAccess.paths.filter { directory.path == $0 || directory.path.hasPrefix($0 + "/") }.max(by: { $0.count < $1.count })
          self.pruneCommandTrust()
          self.commandAlerts[id] = alert
          if !outside, let root = trustRoot { alert.informativeText += PupuNative.text("\n始终允许范围：{0}", [String(describing: root)], locale: uiLocale) }
          let perform: (NSApplication.ModalResponse) -> Void = { response in
            self.commandAlerts.removeValue(forKey: id)
            guard self.desktopCancelled.remove(id) == nil, response == .alertSecondButtonReturn || response == .alertThirdButtonReturn else { result(["cancelled": true, "output": PupuNative.text("用户取消了命令，未执行。", locale: uiLocale)]); return }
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
              process.arguments = ["--no-warnings", resources.appendingPathComponent("pupu-harness/tool/command-worker.mjs").path, "--host-worker"]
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
              // a command (invalid command arguments) — proven by the reviewer's A/B: payload first exited 0,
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
                    let reason = process.terminationReason == .uncaughtSignal ? PupuNative.text("信号", locale: uiLocale) : PupuNative.text("退出码", locale: uiLocale)
                    result(FlutterError(code: "command", message: PupuNative.text("命令工作进程未返回完整结果（{0} {1}）。命令可能已经执行，请先核对结果，勿自动重试。", [String(describing: reason), String(describing: process.terminationStatus)], locale: uiLocale), details: nil))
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
              result(FlutterError(code: "command", message: PupuNative.text("命令启动失败，请检查工作目录授权与系统权限。", locale: uiLocale), details: nil))
            }
          }
          let trusted = UserDefaults.standard.stringArray(forKey: "pupu.commandTrustedFolders") ?? []
          if args["_channelApproved"] as? Bool == true {
            // Already approved via chat text: no dialog — nobody would click it and
            // the command would hang.
            if args["_channelTrust"] as? Bool == true, !outside, trustRoot != nil { perform(.alertThirdButtonReturn) }
            else { perform(.alertSecondButtonReturn) }
          }
          else if outside {
            var approvalArgs: [String: Any] = ["requestId": id, "command": command, "cwd": directory.path, "execution": mode, "_locale": uiLocale, "_operation": "runCommand"]
            if let remote = args["_remoteContext"] { approvalArgs["_remoteContext"] = remote }
            for key in ["_scheduledTask", "_taskDecision"] { if let value = args[key] { approvalArgs[key] = value } }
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
          else if args["_scheduledTask"] is [String: Any] {
            var taskArgs = args; taskArgs["requestId"] = id
            self.showDesktopAlert(alert, args: taskArgs, scheduledTrusted: trustRoot.map { trusted.contains($0) } ?? false, completion: perform)
          }
          else if let root = trustRoot, trusted.contains(root) { perform(.alertSecondButtonReturn) }
          else { self.ignoresMouseEvents = false; NSApp.activate(ignoringOtherApps: true); alert.beginSheetModal(for: self, completionHandler: perform) }
        } catch { result(FlutterError(code: "command", message: PupuNative.text("命令工作目录未授权或不可用。", locale: uiLocale), details: nil)) }
      case "fileOp":
        guard let args = call.arguments as? [String: Any] else { result(FlutterError(code: "file", message: PupuNative.text("文件请求不正确。", locale: uiLocale), details: nil)); return }
        let roots = self.fileAccess.paths
        let support = PupuStorage.support.resolvingSymlinksInPath().path
        self.fileQueue.async {
          do {
            let value = try PupuFileAccess.operation(args, roots: roots, protected: support)
            DispatchQueue.main.async { result(value) }
          } catch {
            let error = error as NSError
            let code = error.domain == NSCocoaErrorDomain && [NSFileReadNoSuchFileError, NSFileNoSuchFileError].contains(error.code) ? "ENOENT" : "file"
            DispatchQueue.main.async { result(FlutterError(code: code, message: PupuNative.text("文件操作失败（{0}:{1}）：请检查文件夹授权、路径和文件状态。", [String(describing: error.domain), String(describing: error.code)], locale: uiLocale), details: nil)) }
          }
        }
      case "getKey":
        let query = self.credentialQuery(call.arguments)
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
            else { result(FlutterError(code: "keychain", message: PupuNative.text("暂时无法读取密钥，请完成系统钥匙串授权。", locale: uiLocale), details: nil)) }
          }
        }
      case "saveKey":
        // Either a bare string (the active slot, the shape older builds send) or a map naming an
        // account. Named accounts let one service's key sit beside another's instead of the
        // newer setup erasing the older one.
        let account = (call.arguments as? [String: Any])?["account"] as? String
        let secret = (call.arguments as? [String: Any])?["key"] as? String ?? call.arguments as? String
        guard let key = secret, !key.isEmpty, let bytes = key.data(using: .utf8) else {
          result(FlutterError(code: "keychain", message: PupuNative.text("密钥格式不正确。", locale: uiLocale), details: nil)); return
        }
        let query = self.credentialQuery(account)
        var status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: bytes] as CFDictionary)
        if status == errSecItemNotFound {
          var item = query
          item[kSecValueData as String] = bytes
          item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
          status = SecItemAdd(item as CFDictionary, nil)
        }
        result(status == errSecSuccess ? nil : FlutterError(code: "keychain", message: PupuNative.text("密钥未能保存。", locale: uiLocale), details: nil))
      default: result(FlutterMethodNotImplemented)
      }
    }
    channel = FlutterMethodChannel(name: "pupu/desktop", binaryMessenger: controller.engine.binaryMessenger)
    channel?.setMethodCallHandler { [weak self] call, result in
      guard let self = self else { result(nil); return }
      switch call.method {
      case "notificationHandlerReady":
        PupuSingleInstance.shared?.readyForSessions = true
        result(nil)
      case "desktopPermissionHelp":
        self.presentPermissionHelp(call.arguments as? [String: Any] ?? [:], result: result)
      case "getDisplaySettings":
        result(self.displaySettings())
      case "setUiLocale":
        // The argument is a plain string (a resolved locale tag); nothing to unwrap.
        if let locale = call.arguments as? String, !locale.isEmpty {
          PupuNative.manualLocale = locale
        }
        result(nil)
      case "requestNotificationAuth":
        // Ask once; after that only System Settings can change it.
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
          DispatchQueue.main.async { result(granted) }
        }
      case "showNotification":
        let args = call.arguments as? [String: Any] ?? [:]
        let title = String((args["title"] as? String ?? "pupu").prefix(120))
        let body = String((args["body"] as? String ?? "").prefix(240))
        let sessionId = args["sessionId"] as? String ?? ""
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        // Store the session id with the notification so a click knows where to go.
        if !sessionId.isEmpty { content.userInfo = ["sessionId": sessionId] }
        let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { error in
          if let error = error { NSLog("[pupu] notification failed: \(error.localizedDescription)") }
        }
        result(nil)
      // Double-click title band to zoom: fullSizeContentView covers the title bar,
      // so Flutter forwards it from the top band.
      case "zoomWindow":
        self.zoom(nil)
        result(nil)
      // Pick a directory for a space: return the path only; the harness decides
      // validity.
      //
      // Once registered only on pupu/data while Dart calls pupu/desktop, this always
      // answered unsupported.
      // Detach a space into its own window.
      //
      // Same storage, not a copy: same spaceId as host, so localStorage is shared.
      case "openSpaceWindow":
        guard let args = call.arguments as? [String: Any],
              let spaceId = args["spaceId"] as? String, !spaceId.isEmpty,
              let path = args["path"] as? String, !path.isEmpty else {
          result(FlutterError(code: "BAD_SPACE", message: "空间参数不对", details: nil)); return
        }
        if let existing = self.spaceWindows[spaceId] {
          existing.makeKeyAndOrderFront(nil)
          result(true)
          return
        }
        let visible = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1200, height: 800)
        let frame = NSRect(x: visible.midX - 480, y: visible.midY - 340, width: 960, height: 680)
        let window = NSWindow(
          contentRect: frame,
          styleMask: [.titled, .closable, .resizable, .miniaturizable],
          backing: .buffered,
          defer: false
        )
        window.title = args["title"] as? String ?? "空间"
        // Closing doesn't destroy it: reuse the window next time, keeping scroll and page state.
        window.isReleasedWhenClosed = false
        window.delegate = self
        let view = PupuSpaceView(frame: NSRect(origin: .zero, size: frame.size), args: args, detached: true)
        if let messenger = self.flutterMessenger {
          let channel = FlutterMethodChannel(
            name: "pupu/space/window-\(spaceId)",
            binaryMessenger: messenger
          )
          view.bind(channel)
          // Page -> Dart uses the same exit; Dart tells spaces apart by spaceId.
          view.events = FlutterMethodChannel(name: "pupu/space-events", binaryMessenger: messenger)
          channel.setMethodCallHandler { [weak view] call, res in
            guard let view = view else {
              res(FlutterError(code: "gone", message: "窗口已关闭", details: nil)); return
            }
            view.handle(call.method, args: call.arguments as? [String: Any] ?? [:], result: res)
          }
        }
        window.contentView = view
        self.spaceWindows[spaceId] = window
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        result(true)
      case "pickSpaceFolder":
        // This handler doesn't unwrap the locale like pupu/data does, so take it here.
        let locale = PupuNative.resolve((call.arguments as? [String: Any])?["_locale"] as? String ?? PupuNative.systemLocale)
        self.ignoresMouseEvents = false
        NSApp.activate(ignoringOtherApps: true)
        let panel = NSOpenPanel()
        panel.title = PupuNative.text("选择要放到空间里的目录", locale: locale)
        panel.message = PupuNative.text("目录里要有 index.html。", locale: locale)
        panel.prompt = PupuNative.text("导入", locale: locale)
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.begin { response in
          guard response == .OK, let url = panel.urls.first else { result(nil); return }
          result(url.path)
        }
      // Open the space folder in Finder.
      //
      // Absolute paths only, directories only: these are the user's own files.
      case "openSpaceFolder":
        guard let args = call.arguments as? [String: Any],
              let path = args["path"] as? String,
              path.hasPrefix("/") else {
          result(FlutterError(code: "BAD_PATH", message: PupuNative.text("路径不对。"), details: nil)); return
        }
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: path, isDirectory: &isDir), isDir.boolValue else {
          result(FlutterError(code: "NOT_DIR", message: PupuNative.text("这个目录不在了。"), details: nil)); return
        }
        NSWorkspace.shared.open(URL(fileURLWithPath: path, isDirectory: true))
        result(nil)
      // Trash the whole space directory.
      //
      // Use recycle (recoverable) even after confirmation.
      case "trashSpaceFolder":
        guard let args = call.arguments as? [String: Any],
              let path = args["path"] as? String,
              path.hasPrefix("/"),
              path.count > 1 else {
          result(FlutterError(code: "BAD_PATH", message: PupuNative.text("路径不对。"), details: nil)); return
        }
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: path, isDirectory: &isDir), isDir.boolValue else {
          result(FlutterError(code: "NOT_DIR", message: PupuNative.text("这个目录已经不在了。"), details: nil)); return
        }
        let url = URL(fileURLWithPath: path, isDirectory: true)
        NSWorkspace.shared.recycle([url]) { _, error in
          DispatchQueue.main.async {
            if let error = error {
              result(FlutterError(code: "TRASH_FAILED", message: PupuNative.text("没能移到废纸篓：{0}", [error.localizedDescription]), details: nil))
            } else {
              result(true)
            }
          }
        }
      // Sidebar group collapse state: default expanded, remember only user toggles,
      // so default false, not a guessed preference.
      case "getSidebarSections":
        let defaults = UserDefaults.standard
        result([
          "sessionsCollapsed": defaults.bool(forKey: "pupu.sidebar.sessionsCollapsed"),
          "spacesCollapsed": defaults.bool(forKey: "pupu.sidebar.spacesCollapsed"),
        ])
      case "setSidebarSection":
        guard let args = call.arguments as? [String: Any],
              let name = args["name"] as? String,
              ["sessions", "spaces"].contains(name),
              let collapsed = args["collapsed"] as? Bool else {
          result(FlutterError(code: "BAD_SECTION", message: PupuNative.text("折叠设置不正确"), details: nil)); return
        }
        UserDefaults.standard.set(collapsed, forKey: "pupu.sidebar.\(name)Collapsed")
        result(collapsed)
      case "getDockIcon":
        result(self.dockIconVisible)
      case "getCloseAction":
        result(self.closeAction)
      case "setCloseAction":
        guard let action = call.arguments as? String, ["", "collapse", "close"].contains(action) else {
          result(FlutterError(code: "CLOSE_ACTION", message: PupuNative.text("关闭按钮设置不正确"), details: nil)); return
        }
        self.closeAction = action
        result(self.closeAction)
      case "resolveClose":
        self.resolveCloseRequest(call.arguments as? String)
        result(nil)
      case "setDockIcon":
        guard let visible = call.arguments as? Bool else {
          result(FlutterError(code: "DOCK_ICON", message: PupuNative.text("Dock 图标设置不正确"), details: nil)); return
        }
        self.dockIconVisible = visible
        self.applyDockIconVisibility()
        result(self.dockIconVisible)
      case "setDockBadge":
        // null or empty = no unread; "•" is the small red dot.
        self.setDockBadge(call.arguments as? String)
        result(nil)
      case "setDisplayMode":
        guard let mode = call.arguments as? String, ["desktop", "island"].contains(mode) else {
          result(FlutterError(code: "DISPLAY_MODE", message: PupuNative.text("显示模式不正确"), details: nil)); return
        }
        self.speechInput.cancel()
        if mode != self.displayMode {
          if mode == "island" { self.desktopFrame = self.frame }
          self.displayMode = mode
          UserDefaults.standard.set(mode, forKey: "displayMode")
          self.dockedOrigin = nil; self.dockScreen = nil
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
      case "settlePet":
        // Back from the big window: snap to the nearest edge (compute directly, no
        // flicker).
        guard self.displayMode == "desktop" else { result(nil); return }
        // Snap means forgetting the original slot: closing the card must not pull it back.
        self.preChatOrigin = nil
        self.preChatWasDocked = true
        guard let side = self.settleToEdge(of: self.screen) else { result(nil); return }
        result(["side": side])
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
          // Remember the pre-card state and restore it; docked if dockedOrigin is set.
          self.preChatOrigin = self.frame.origin
          self.preChatWasDocked = self.dockedOrigin != nil
          self.clearDockClip()
          self.bringChatOnscreen()
        } else if !open && self.chatOpen {
          self.foldChat()
        }
        self.chatOpen = open
        self.regions = args?["regions"] as? [[String: Any]] ?? []
        self.updatePointer()
        result(nil)
      case "prepareChat":
        if self.expandedMode || self.displayMode == "island" { result(nil); return }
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
      case "reloadSpace":
        if let id = call.arguments as? String { PupuSpaceView.reload(id) }
        result(nil)
      case "spacePermissions":
        if let args = call.arguments as? [String: Any] {
          SpacePermissions(args).manage(in: self)
        }
        result(nil)
      case "resetSpacePermissions":
        if let id = call.arguments as? String { SpacePermissions(["spaceId": id]).reset() }
        result(nil)
      case "openExternalLink":
        guard let value = call.arguments as? String, let url = URL(string: value),
              ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
              url.host != nil, url.user == nil, url.password == nil else {
          result(FlutterError(code: "INVALID_LINK", message: PupuNative.text("无法打开这个链接"), details: nil)); return
        }
        NSWorkspace.shared.open(url)
        result(nil)
      case "getVoiceSettings":
        result(["shortcut": self.voiceShortcut, "longPress": self.longPressVoice])
      case "setVoiceSettings":
        guard let args = call.arguments as? [String: Any], let shortcut = args["shortcut"] as? String,
              ["control", "option", "controlOption", "controlShift", "commandOption", "off"].contains(shortcut),
              let longPress = args["longPress"] as? Bool else {
          result(FlutterError(code: "VOICE_SETTINGS", message: PupuNative.text("快捷键设置不正确"), details: nil)); return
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
      case "liveListenStart":
        self.liveSpeech.start(completion: result)
      case "liveListenStop":
        self.liveSpeech.stop(); result(nil)
      case "liveSetLanguage":
        if let tag = call.arguments as? String { self.liveSpeech.setLanguage(tag) }
        result(nil)
      case "liveSpeak":
        if let text = call.arguments as? String { self.liveSpeech.speak(text) }
        result(nil)
      case "liveStopSpeaking":
        self.liveSpeech.stopSpeaking(); result(nil)
      case "liveSetAudioMode":
        if let args = call.arguments as? [String: Any] {
          let mode = args["mode"] as? String ?? "standard"
          let input = (args["inputSampleRate"] as? NSNumber)?.doubleValue ?? 16000
          let output = (args["outputSampleRate"] as? NSNumber)?.doubleValue ?? 24000
          self.liveSpeech.setAudioMode(mode: mode, inputSampleRate: input, outputSampleRate: output)
        }
        result(nil)
      case "livePlayAudio":
        if let args = call.arguments as? [String: Any], let data = args["data"] as? String {
          let rate = (args["sampleRate"] as? NSNumber)?.doubleValue ?? 24000
          self.liveSpeech.playAudio(base64: data, sampleRate: rate)
        }
        result(nil)
      case "livePauseSpeaking":
        self.liveSpeech.pauseSpeaking(); result(nil)
      case "liveResumeSpeaking":
        self.liveSpeech.resumeSpeaking(); result(nil)
      case "liveOverlay":
        if let args = call.arguments as? [String: Any],
           let command = args["command"] as? [String: Any] {
          if self.liveOverlay == nil { self.liveOverlay = PupuLiveOverlay() }
          self.liveOverlay?.show(command: command, screenshot: args["screenshot"] as? [String: Any], windowBounds: args["windowBounds"] as? [String: Any])
        }
        result(nil)
      case "liveOverlayClear":
        self.liveOverlay?.clear(); result(nil)
      case "liveHudUpdate":
        if self.liveHud == nil {
          self.liveHud = PupuLiveHud { [weak self] payload in
            self?.channel?.invokeMethod("liveHudAction", arguments: payload)
          }
        }
        let hudArgs = call.arguments as? [String: Any] ?? [:]
        // The HUD hiding is the user's clear signal that Live ended: release
        // the microphone/recognizers here as well, not only in Dart.
        if (hudArgs["active"] as? Bool) == false {
          self.liveSpeech.stop()
          self.liveSpeech.stopSpeaking()
        }
        self.liveHud?.update(hudArgs)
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
    liveSpeech.event = { [weak self] value in self?.channel?.invokeMethod("liveSpeechEvent", arguments: value) }
    voiceShortcut = UserDefaults.standard.string(forKey: "voiceShortcut") ?? "control"
    longPressVoice = UserDefaults.standard.object(forKey: "longPressVoice") as? Bool ?? true
    displayMode = UserDefaults.standard.string(forKey: "displayMode") == "island" ? "island" : "desktop"
    applyDockIconVisibility()
    // Don't show the island first if the last close was a big window: Dart restores
    // it on first frame.
    if displayMode == "island" && !UserDefaults.standard.bool(forKey: "pupu.expanded") { placeIsland() }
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
    unlockObserver = DistributedNotificationCenter.default().addObserver(forName: NSNotification.Name("com.apple.screenIsUnlocked"), object: nil, queue: .main) { [weak self] _ in
      self?.dataChannel?.invokeMethod("taskEnvironmentReady", arguments: nil)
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
      "barHeight": inset > 0 ? inset : max(22, NSStatusBar.system.thickness),
      "expanded": UserDefaults.standard.bool(forKey: "pupu.expanded")]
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
    // Collapse is not an idempotent no-op: Dart and native can disagree, so always pull
    // the window back to the resting form.
    if expanded && expandedMode { return }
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
      // Closed as a big window → open as one next time. Write to disk now (UserDefaults
      // buffers, a force-kill loses it).
      UserDefaults.standard.set(true, forKey: "pupu.expanded")
      UserDefaults.standard.synchronize()
    } else {
      // Only record the expanded geometry when actually collapsing, or a repeated false
      // overwrites it with the small frame.
      if expandedMode { expandedFrame = frame }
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
      UserDefaults.standard.set(false, forKey: "pupu.expanded")
      UserDefaults.standard.synchronize()
    }
  }

  override func close() {
    // Accessibility and some native close actions call close() directly instead
    // of performClose(_:). Both paths must keep the desktop companion alive.
    if expandedMode { requestClose() } else { super.close() }
  }

  override func performClose(_ sender: Any?) {
    if expandedMode { requestClose() } else { super.performClose(sender) }
  }

  /// The three X actions: collapse, close (dock only), ask once.
  /// The asking half is Dart's (native dialogs don't match the app look).
  private func requestClose() {
    switch closeAction {
    case "close": hideCompanion()
    case "collapse": collapseFromExpanded()
    default:
      // Don't re-ask while waiting for Dart's answer.
      if closePromptPending { return }
      closePromptPending = true
      channel?.invokeMethod("closeRequested", arguments: nil)
    }
  }

  private func collapseFromExpanded() {
    setExpandedMode(false)
    channel?.invokeMethod("setExpanded", arguments: false)
  }

  /// Close is not quit and not collapse: hide the window as-is, so Dock brings the
  /// same big window back instead of losing the expanded state.
  private func hideCompanion() {
    speechInput.cancel()
    orderOut(nil)
    syncVisibilityMenu()
  }

  /// Dart answered: do it and remember not to ask again.
  private func resolveCloseRequest(_ action: String?) {
    closePromptPending = false
    switch action {
    case "close":
      closeAction = "close"
      hideCompanion()
    case "collapse":
      closeAction = "collapse"
      collapseFromExpanded()
    default:
      break  // cancelled: do nothing, remember nothing, ask again next time.
    }
  }

  /// Back from the dock icon: recover a window hidden by Close.
  func restoreCompanion() {
    if displayMode == "island" { placeIsland() }
    orderFrontRegardless()
    syncVisibilityMenu()
    channel?.invokeMethod("setPaused", arguments: false)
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

  /// Collapse the card. Two outcomes:
  /// - plain close (x, click pet): restore the pre-card state;
  /// - rest goes through settlePet: always snap to the nearest edge.
  private func foldChat() {
    if preChatWasDocked {
      // Was docked: recompute the nearest edge (screen may have changed).
      settleToEdge(of: screen)
    } else if let origin = preChatOrigin {
      clearDockClip()
      setFrameOrigin(origin)
    } else {
      // Unknown prior state (mode just switched): fall back to snapping.
      settleToEdge(of: screen)
    }
    preChatOrigin = nil
    preChatWasDocked = false
  }

  /// Snap the pet window to the nearest edge and return which side.
  ///
  /// Used by both collapse and big-window return: one computation, one result.
  @discardableResult
  private func settleToEdge(of preferred: NSScreen?) -> String? {
    let body = PupuDesktopGeometry.bodyRect(
      origin: frame.origin, windowHeight: frame.height, pet: petBounds)
    let onScreen: NSScreen? = NSScreen.screens.first {
      $0.frame.contains(NSPoint(x: body.midX, y: body.midY))
    }
    let targetScreen: NSScreen? = onScreen ?? preferred ?? NSScreen.main
    guard let targetScreen else { return nil }
    let bounds = targetScreen.visibleFrame
    let edge = body.midX - bounds.minX <= bounds.maxX - body.midX ? bounds.minX : bounds.maxX
    let target = NSPoint(x: frame.origin.x + edge - body.midX, y: frame.origin.y)
    dockedOrigin = target
    dockScreen = targetScreen
    setFrameOrigin(target)
    applyDockClip()
    return edge == bounds.minX ? "left" : "right"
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

  // Reuse the existing pointer poll. Only the pet's relative attention or
  // drag impulse crosses the channel, never the cursor's screen position.
  private var lastPetSample = [0, 0, 0]
  private var previousDragPoint: NSPoint?
  private func samplePetMotion(_ mouse: NSPoint) {
    var sample = [0, 0, 0]
    if !expandedMode && displayMode != "island" {
      let body = PupuDesktopGeometry.bodyRect(origin: frame.origin, windowHeight: frame.height, pet: petBounds)
      if dragMoved, let last = previousDragPoint {
        sample = [2, Int(max(-16, min(16, mouse.x - last.x))), Int(max(-16, min(16, last.y - mouse.y)))]
      } else if dragOrigin == nil {
        let dx = mouse.x - body.midX, dy = body.midY - mouse.y
        if hypot(dx, dy) < 112 && (dockScreen?.visibleFrame.contains(mouse) ?? true) {
          sample = [1, Int(dx / 4), Int(dy / 4)]
        }
      }
    }
    previousDragPoint = dragOrigin == nil ? nil : mouse
    if sample != lastPetSample {
      lastPetSample = sample
      channel?.invokeMethod("petMotion", arguments: sample)
    }
  }

  private func updatePointer() {
    guard isVisible else { return }
    let mouse = NSEvent.mouseLocation
    samplePetMotion(mouse)
    if expandedMode || displayMode == "island" { ignoresMouseEvents = false; return }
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
    statusItem?.button?.toolTip = PupuNative.text("你的桌面小伙伴")
    let menu = NSMenu()
    for (title, action) in [(PupuNative.text("找 pupu 聊聊"), #selector(openChat)), (PupuNative.text("设置"), #selector(openSettings)), (PupuNative.text("隐藏 pupu"), #selector(toggleVisible)), (PupuNative.text("把 pupu 带回角落"), #selector(returnHome))] {
      let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
      item.target = self
      menu.addItem(item)
    }
    menu.addItem(.separator())
    let quit = NSMenuItem(title: PupuNative.text("退出 pupu"), action: #selector(quitApp), keyEquivalent: "q")
    quit.target = self
    menu.addItem(quit)
    statusItem?.menu = menu
  }

  /// The menu title has to follow the window no matter which entrance brought it back:
  /// Find pupu to chat / settings / bring back all make it visible too, and a stale "Show pupu" would
  /// then hide a window the user is looking at.
  private func syncVisibilityMenu() {
    statusItem?.menu?.items
      .first { $0.action == #selector(toggleVisible) }?.title = isVisible ? PupuNative.text("隐藏 pupu") : PupuNative.text("显示 pupu")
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
    if let observer = unlockObserver { DistributedNotificationCenter.default().removeObserver(observer) }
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
          completion(FlutterError(code: "SPEECH_PERMISSION", message: PupuNative.text("请在系统隐私设置中允许 Pupu 使用语音识别。"), details: nil))
          return
        }
        AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
          DispatchQueue.main.async {
            guard let self = self, self.token == current else { completion(false); return }
            guard granted else {
              self.cancel()
              completion(FlutterError(code: "MIC_PERMISSION", message: PupuNative.text("请在系统隐私设置中允许 Pupu 使用麦克风。"), details: nil))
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
    let tag = PupuNative.resolve(language)
    let locale = Locale(identifier: tag == "zh-Hant" ? "zh-TW" : tag == "zh-Hans" ? "zh-CN" : language)
    guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.isAvailable,
          recognizer.supportsOnDeviceRecognition else {
      cancel()
      completion(FlutterError(code: "SPEECH_UNAVAILABLE", message: PupuNative.text("当前语言的系统离线语音识别不可用，请检查系统语音资源和麦克风。"), details: nil))
      return
    }
    self.recognizer = recognizer
    let audio = AVAudioEngine()
    let input = audio.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else {
      cancel()
      completion(FlutterError(code: "MIC_UNAVAILABLE", message: PupuNative.text("没有可用的麦克风，请检查系统声音输入。"), details: nil))
      return
    }
    let buffer = SFSpeechAudioBufferRecognitionRequest()
    buffer.shouldReportPartialResults = true
    buffer.requiresOnDeviceRecognition = true
    buffer.taskHint = .dictation
    buffer.contextualStrings = ["Pupu", PupuNative.text("噗噗")]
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
          if wasRecording { self.event?(["id": id, "error": PupuNative.text("语音识别已停止，请重试。已识别的文字会保留。")] ) }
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
      completion(FlutterError(code: "MIC_START", message: PupuNative.text("麦克风未能启动，请检查输入设备后重试。"), details: nil))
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


// MARK: - Cleaning up detached space windows

/// Forget a detached space window when it closes.
///
/// Otherwise reopening does nothing: a closed window ignores makeKeyAndOrderFront.
extension MainFlutterWindow: NSWindowDelegate {
  func windowWillClose(_ notification: Notification) {
    guard let closing = notification.object as? NSWindow else { return }
    for (spaceId, window) in spaceWindows where window === closing {
      spaceWindows.removeValue(forKey: spaceId)
      // Tell Dart this space is back to embedded rendering.
      // Otherwise the chat window keeps showing the detached notice after the window
      // is gone.
      if let messenger = flutterMessenger {
        FlutterMethodChannel(name: "pupu/space-events", binaryMessenger: messenger)
          .invokeMethod("spaceWindowClosed", arguments: ["spaceId": spaceId])
      }
    }
  }
}


// MARK: - Live mode voice

// Continuous on-device speech for Live: keeps listening until stopped and emits
// speechStart / partial / speechEnd / utterance.
//
// One utterance = audio energy above the threshold until ~1.05s of silence. When
// silence arrives we end the request and wait for the recognizer's final result
// (its last words lag the audio, so emitting the partial immediately used to cut
// the tail off and feed the model a different sentence). A timer falls back to
// the latest partial if no final arrives. Voice processing removes the speaker
// echo so the user can talk over our own spoken reply.
/// Plays provider PCM16 (mono) chunks coming from a native realtime model.
/// Buffers are queued on an AVAudioPlayerNode so a stream of small chunks
/// sounds continuous instead of restarting an AVAudioPlayer per chunk.
final class PupuPcmPlayer {
  private let engine = AVAudioEngine()
  private let player = AVAudioPlayerNode()
  private var format: AVAudioFormat?
  private var engineStarted = false
  private var attached = false

  func play(base64: String, sampleRate: Double) {
    guard sampleRate > 0, let data = Data(base64Encoded: base64), !data.isEmpty else { return }
    if format == nil || abs((format?.sampleRate ?? 0) - sampleRate) > 1 {
      if attached {
        player.stop()
        engine.stop()
        engine.detach(player)
        attached = false
        engineStarted = false
      }
      guard let fmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false) else { return }
      format = fmt
      engine.attach(player)
      engine.connect(player, to: engine.mainMixerNode, format: fmt)
      engine.prepare()
      attached = true
    }
    guard let fmt = format else { return }
    if !engineStarted {
      do { try engine.start(); engineStarted = true } catch { return }
    }
    let frames = data.count / MemoryLayout<Int16>.size
    guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(frames)) else { return }
    buffer.frameLength = AVAudioFrameCount(frames)
    guard let dst = buffer.floatChannelData?[0] else { return }
    data.withUnsafeBytes { raw in
      guard let base = raw.baseAddress else { return }
      let src = base.bindMemory(to: Int16.self, capacity: frames)
      for i in 0..<frames { dst[i] = Float(src[i]) / 32768.0 }
    }
    player.scheduleBuffer(buffer, completionHandler: nil)
    if !player.isPlaying { player.play() }
  }

  func stop() {
    guard attached else { return }
    player.stop()
    engine.stop()
    engineStarted = false
  }
}

// VOICE_ENDPOINTING_BEGIN
/// Stops a spoken turn at a natural boundary instead of a fixed silence cut.
///
/// Live standard mode turns energy VAD into an utterance; cutting exactly at
/// 0.5 s made short pauses in the middle of a sentence send half a request.
/// This keeps a complete sentence quick, waits a little longer when the
/// transcript looks unfinished, and gives a still-changing transcript time to
/// settle (the same idea as Smart Turn, without another model dependency).
struct PupuVoiceEndpointing {
  static let baseHangover: TimeInterval = 0.55
  static let continuationHangover: TimeInterval = 1.45
  static let transcriptSettle: TimeInterval = 0.85
  static let maxGrace: TimeInterval = 2.2
  static let maxUtterance: TimeInterval = 20

  static func shouldEnd(silentSeconds: TimeInterval, sinceTextChange: TimeInterval, transcript: String, utteranceDuration: TimeInterval) -> Bool {
    if utteranceDuration >= maxUtterance { return true }
    guard silentSeconds >= baseHangover else { return false }
    let incomplete = isIncomplete(transcript)
    let needed = incomplete ? continuationHangover : baseHangover
    if silentSeconds < needed { return false }
    if incomplete && sinceTextChange < 0.35 && silentSeconds < maxGrace { return false }
    if !incomplete && sinceTextChange < transcriptSettle && silentSeconds < baseHangover + 0.45 { return false }
    return true
  }

  static func isIncomplete(_ raw: String) -> Bool {
    let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { return false }
    let pausePunctuation = ["，", ",", "、", "：", ":", "；", ";", "—", "-", "（", "(", "【", "[", "…", "..."]
    if pausePunctuation.contains(where: { text.hasSuffix($0) }) { return true }
    let chineseDangling = ["然后", "但是", "不过", "因为", "所以", "如果", "就是", "还有", "而且", "或者", "比如", "那个", "这个", "我想", "我要", "帮我", "请", "把", "给", "跟", "和", "对", "在", "从", "到", "被", "让", "以及", "与"]
    if chineseDangling.contains(where: { text.hasSuffix($0) }) { return true }
    let words = text.lowercased().split(whereSeparator: { $0.isWhitespace }).map(String.init)
    let englishDangling: Set<String> = ["and", "but", "or", "so", "because", "if", "then", "that", "which", "who", "to", "of", "for", "with", "the", "a", "an", "is", "are", "was", "were", "will", "would", "can", "could", "should", "i", "you", "we", "they", "my", "your"]
    if let last = words.last, englishDangling.contains(last) { return true }
    return false
  }
}
// VOICE_ENDPOINTING_END

final class PupuLiveSpeech {
  var event: (([String: Any]) -> Void)?
  private var recognizer: SFSpeechRecognizer?
  private var recognizer2: SFSpeechRecognizer?
  private var engine: AVAudioEngine?
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var request2: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var task2: SFSpeechRecognitionTask?
  private var secondaryEnabled = false
  private var textPrimary = ""
  private var textSecondary = ""
  private var confidencePrimary: Float = 0
  private var confidenceSecondary: Float = 0
  private var finalPrimary = false
  private var finalSecondary = false
  private var token: UUID?
  private var listening = false
  private var tapped = false
  private var generation = 0
  private var text = ""
  private var finalizing = false
  private var utteranceActive = false
  private var noiseDb: Float = -60
  private var voicedSeconds: TimeInterval = 0
  private var silentSeconds: TimeInterval = 0
  private var steadySeconds: TimeInterval = 0
  private var steadyLoDb: Float = 0
  private var steadyHiDb: Float = 0
  private var peakDb: Float = -120
  private var utteranceStartedAt: TimeInterval = 0
  private var lastTextAt: TimeInterval = 0
  private var taskStartedAt: TimeInterval = 0
  private var energySeen = false
  private var pendingPreRoll: [AVAudioPCMBuffer] = []
  private var silenceTimer: Timer?
  private var finalTimer: Timer?
  private var restartWork: DispatchWorkItem?
  private var failures = 0
  private var languageTag = ""
  private let requestLock = NSLock()
  private let synthesizer = AVSpeechSynthesizer()
  private let pcmPlayer = PupuPcmPlayer()
  private var lastSpeechActivityAt: TimeInterval = 0
  private var nativeStreaming = false
  private var nativeInputRate: Double = 16000
  private var nativeConverter: AVAudioConverter?
  private var nativeTargetFormat: AVAudioFormat?

  // Energy VAD parameters mirror Freefall's audio/vad.py: an adaptive noise
  // floor, 90 ms of speech to open, 500 ms of silence to close (shorter cut
  // words after a brief pause in their benchmarks), steady-noise escape, and
  // a 20 s cap on one utterance.
  private static let voiceMarginDb: Float = 12
  private static let voiceMinDb: Float = -45
  private static let startSeconds: TimeInterval = 0.09
  private static let noiseEscapeSeconds: TimeInterval = 0.75
  private static let noiseEscapeDb: Float = 10
  private static let noiseSteadyDb: Float = 6
  private static let maxUtteranceSeconds: TimeInterval = 20
  private static let transcriptGap: TimeInterval = 2.5

  func setAudioMode(mode: String, inputSampleRate: Double, outputSampleRate: Double) {
    nativeStreaming = mode == "native"
    if inputSampleRate > 0 { nativeInputRate = inputSampleRate }
    if !nativeStreaming { pcmPlayer.stop() }
  }

  func playAudio(base64: String, sampleRate: Double) {
    pcmPlayer.play(base64: base64, sampleRate: sampleRate)
  }

  func start(completion: @escaping FlutterResult) {
    if listening { completion(true); return }
    let current = UUID()
    token = current
    if nativeStreaming {
      AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
        DispatchQueue.main.async {
          guard let self = self, self.token == current else { completion(false); return }
          guard granted else {
            completion(FlutterError(code: "MIC_PERMISSION", message: PupuNative.text("请在系统隐私设置中允许 Pupu 使用麦克风。"), details: nil))
            return
          }
          do {
            try self.beginNative()
            completion(true)
          } catch {
            self.stop()
            completion(FlutterError(code: "MIC_UNAVAILABLE", message: PupuNative.text("麦克风没能开启，可以直接打字和我说话。"), details: nil))
          }
        }
      }
      return
    }
    SFSpeechRecognizer.requestAuthorization { [weak self] status in
      DispatchQueue.main.async {
        guard let self = self, self.token == current else { completion(false); return }
        guard status == .authorized else {
          completion(FlutterError(code: "SPEECH_PERMISSION", message: PupuNative.text("请在系统隐私设置中允许 Pupu 使用语音识别。"), details: nil))
          return
        }
        AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
          DispatchQueue.main.async {
            guard let self = self, self.token == current else { completion(false); return }
            guard granted else {
              completion(FlutterError(code: "MIC_PERMISSION", message: PupuNative.text("请在系统隐私设置中允许 Pupu 使用麦克风。"), details: nil))
              return
            }
            do {
              try self.begin()
              completion(true)
            } catch {
              self.stop()
              completion(FlutterError(code: "SPEECH_UNAVAILABLE", message: PupuNative.text("当前语言的系统离线语音识别不可用，请检查系统语音资源和麦克风。"), details: nil))
            }
          }
        }
      }
    }
  }

  private func resolvedLanguage() -> String {
    let language = Locale.preferredLanguages.first ?? Locale.current.identifier
    let tag = PupuNative.resolve(language)
    if languageTag == "en" { return "en-US" }
    if languageTag == "zh" { return tag == "zh-Hant" ? "zh-TW" : "zh-CN" }
    return tag == "zh-Hant" ? "zh-TW" : tag == "zh-Hans" ? "zh-CN" : language
  }

  private func secondaryLanguage(for primary: String) -> String? {
    let lower = primary.lowercased()
    if lower.hasPrefix("zh") { return "en-US" }
    if lower.hasPrefix("en") { return "zh-CN" }
    return nil
  }

  func setLanguage(_ tag: String) {
    let normalized = (tag == "zh" || tag == "en") ? tag : ""
    guard normalized != languageTag else { return }
    languageTag = normalized
    if listening {
      stop()
      try? (nativeStreaming ? beginNative() : begin())
    }
  }

  /// Native realtime models need raw PCM, not on-device recognition: the same
  /// microphone tap resamples to the provider input rate and emits base64
  /// chunks while the model does its own VAD/turn taking.
  private func beginNative() throws {
    let audio = AVAudioEngine()
    let input = audio.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0,
          let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: nativeInputRate, channels: 1, interleaved: true),
          let converter = AVAudioConverter(from: format, to: target) else {
      throw NSError(domain: "pupu.live.speech", code: 3)
    }
    nativeTargetFormat = target
    nativeConverter = converter
    engine = audio
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] samples, _ in
      self?.consumeNative(samples)
    }
    tapped = true
    audio.prepare()
    try audio.start()
    listening = true
    failures = 0
    event?(["type": "listening"])
  }

  private func consumeNative(_ samples: AVAudioPCMBuffer) {
    guard listening, nativeStreaming, let converter = nativeConverter, let target = nativeTargetFormat else { return }
    let sourceRate = samples.format.sampleRate
    let ratio = sourceRate > 0 ? target.sampleRate / sourceRate : 1
    let capacity = AVAudioFrameCount((Double(samples.frameLength) * ratio).rounded(.up)) + 64
    guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
    var fed = false
    var error: NSError?
    let status = converter.convert(to: out, error: &error) { _, outStatus in
      if fed {
        outStatus.pointee = .noDataNow
        return nil
      }
      fed = true
      outStatus.pointee = .haveData
      return samples
    }
    guard status != .error, out.frameLength > 0, let ptr = out.int16ChannelData?[0] else { return }
    let data = Data(bytes: ptr, count: Int(out.frameLength) * MemoryLayout<Int16>.size)
    let encoded = data.base64EncodedString()
    DispatchQueue.main.async { [weak self] in
      guard let self = self, self.listening, self.nativeStreaming else { return }
      self.event?(["type": "audio", "data": encoded])
    }
  }

  private func begin() throws {
    let locale = Locale(identifier: resolvedLanguage())
    guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else {
      throw NSError(domain: "pupu.live.speech", code: 1)
    }
    self.recognizer = recognizer
    // Auto mode runs a second on-device recognizer in the other language
    // (zh <-> en) on the same audio; the higher-confidence transcript wins.
    recognizer2 = nil
    secondaryEnabled = false
    textPrimary = ""
    textSecondary = ""
    confidencePrimary = 0
    confidenceSecondary = 0
    finalPrimary = false
    finalSecondary = false
    if languageTag.isEmpty {
      let primaryId = resolvedLanguage()
      if let secondaryId = secondaryLanguage(for: primaryId),
         let second = SFSpeechRecognizer(locale: Locale(identifier: secondaryId)),
         second.isAvailable, second.supportsOnDeviceRecognition {
        recognizer2 = second
        secondaryEnabled = true
      }
    }
    let audio = AVAudioEngine()
    let input = audio.inputNode
    // Keep the plain hardware format: enabling voice processing changed the buffer
    // layout and left the level check blind, so no utterance ever ended.
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else {
      throw NSError(domain: "pupu.live.speech", code: 2)
    }
    engine = audio
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] samples, _ in
      self?.consume(samples)
    }
    tapped = true
    audio.prepare()
    try audio.start()
    listening = true
    failures = 0
    resetVad()
    text = ""
    finalizing = false
    taskStartedAt = 0
    energySeen = false
    pendingPreRoll = []
    beginRecognition()
    silenceTimer?.invalidate()
    silenceTimer = Timer.scheduledTimer(withTimeInterval: 0.15, repeats: true) { [weak self] _ in
      self?.tick()
    }
    event?(["type": "listening"])
  }

  private func resetVad() {
    utteranceActive = false
    voicedSeconds = 0
    silentSeconds = 0
    steadySeconds = 0
    steadyLoDb = 0
    steadyHiDb = 0
    peakDb = -120
    utteranceStartedAt = 0
  }

  private func consume(_ samples: AVAudioPCMBuffer) {
    guard listening else { return }
    requestLock.lock()
    if finalizing {
      // Audio captured while the previous request is finishing goes into a
      // short pre-roll for the next recognition task, never lost.
      if let copy = Self.copyBuffer(samples), pendingPreRoll.count < 48 {
        pendingPreRoll.append(copy)
      }
      requestLock.unlock()
      return
    }
    request?.append(samples)
    if secondaryEnabled { request2?.append(samples) }
    requestLock.unlock()
    let duration = samples.format.sampleRate > 0 ? Double(samples.frameLength) / samples.format.sampleRate : 0
    guard duration > 0 else { return }
    let db = Self.dbfs(of: samples)
    DispatchQueue.main.async { [weak self] in self?.processChunk(db: db, duration: duration) }
  }

  private static func dbfs(of samples: AVAudioPCMBuffer) -> Float? {
    let frames = Int(samples.frameLength)
    guard frames > 0 else { return nil }
    let channels = max(1, Int(samples.format.channelCount))
    var sum: Double = 0
    var count = 0
    if let data = samples.floatChannelData {
      for c in 0..<channels {
        let channel = data[c]
        for i in 0..<frames {
          let value = Double(channel[i])
          sum += value * value
        }
        count += frames
      }
    } else if let data = samples.int16ChannelData {
      for c in 0..<channels {
        let channel = data[c]
        for i in 0..<frames {
          let value = Double(channel[i]) / 32768.0
          sum += value * value
        }
        count += frames
      }
    } else {
      return nil
    }
    guard count > 0 else { return nil }
    let rms = sqrt(sum / Double(count))
    return Float(20.0 * log10(max(rms, 0.0000001)))
  }

  private static func copyBuffer(_ samples: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
    guard let copy = AVAudioPCMBuffer(pcmFormat: samples.format, frameCapacity: samples.frameLength) else { return nil }
    copy.frameLength = samples.frameLength
    let frames = Int(samples.frameLength)
    let channels = Int(samples.format.channelCount)
    if let src = samples.floatChannelData, let dst = copy.floatChannelData {
      for c in 0..<channels { memcpy(dst[c], src[c], frames * MemoryLayout<Float>.size) }
      return copy
    }
    if let src = samples.int16ChannelData, let dst = copy.int16ChannelData {
      for c in 0..<channels { memcpy(dst[c], src[c], frames * MemoryLayout<Int16>.size) }
      return copy
    }
    return nil
  }

  private func processChunk(db: Float?, duration: TimeInterval) {
    guard listening, !finalizing else { return }
    guard let db = db else { return }
    energySeen = true
    // While our own TTS is playing the speaker output can return through the
    // microphone. Require a louder, longer voice before treating it as the
    // user barging in, so Pupu does not interrupt itself.
    let now = Date().timeIntervalSince1970
    let ownVoice = synthesizer.isSpeaking || (now - lastSpeechActivityAt < 0.8)
    let margin = Self.voiceMarginDb + (ownVoice ? 8 : 0)
    let floor = Self.voiceMinDb + (ownVoice ? 6 : 0)
    let voiced = db > max(floor, noiseDb + margin)
    if !utteranceActive {
      if !voiced { noiseDb = 0.95 * noiseDb + 0.05 * db }
      voicedSeconds = voiced ? voicedSeconds + duration : 0
      peakDb = voiced ? max(peakDb, db) : -120
      let requiredStart = ownVoice ? Self.startSeconds * 2 : Self.startSeconds
      if voicedSeconds >= requiredStart {
        utteranceActive = true
        silentSeconds = 0
        steadySeconds = 0
        steadyLoDb = db
        steadyHiDb = db
        peakDb = db
        utteranceStartedAt = Date().timeIntervalSince1970
        event?(["type": "speechStart"])
      }
      return
    }
    if Date().timeIntervalSince1970 - utteranceStartedAt > Self.maxUtteranceSeconds {
      endUtterance()
      return
    }
    if voiced {
      silentSeconds = 0
      peakDb = max(peakDb, db)
    } else {
      silentSeconds += duration
    }
    if db <= peakDb - Self.noiseEscapeDb {
      if steadySeconds == 0 {
        steadyLoDb = db
        steadyHiDb = db
      } else {
        steadyLoDb = min(steadyLoDb, db)
        steadyHiDb = max(steadyHiDb, db)
      }
      steadySeconds += duration
      if steadySeconds >= Self.noiseEscapeSeconds, steadyHiDb - steadyLoDb <= Self.noiseSteadyDb {
        endUtterance()
        return
      }
    } else {
      steadySeconds = 0
    }
    let sinceTextChange = lastTextAt > 0 ? now - lastTextAt : 999
    if PupuVoiceEndpointing.shouldEnd(
      silentSeconds: silentSeconds,
      sinceTextChange: sinceTextChange,
      transcript: text,
      utteranceDuration: max(0, now - utteranceStartedAt)
    ) {
      endUtterance()
    }
  }

  private func tick() {
    guard listening, !finalizing else { return }
    let now = Date().timeIntervalSince1970
    if synthesizer.isSpeaking { lastSpeechActivityAt = now }
    if !energySeen, !text.isEmpty, now - lastTextAt > Self.transcriptGap {
      // No usable audio levels at all (unusual format): fall back to the
      // transcript stopping rather than hanging forever.
      endUtterance()
      return
    }
    // A long empty recognition task can quietly stop; recycle it.
    if taskStartedAt > 0, now - taskStartedAt > 50, !utteranceActive { scheduleRestart(after: 0.05) }
  }

  private func endUtterance() {
    guard listening, !finalizing else { return }
    guard utteranceActive || !text.isEmpty else { return }
    utteranceActive = false
    finalizing = true
    event?(["type": "speechEnd"])
    finalPrimary = false
    finalSecondary = false
    requestLock.lock()
    request?.endAudio()
    request2?.endAudio()
    requestLock.unlock()
    finalTimer?.invalidate()
    finalTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: false) { [weak self] _ in
      self?.finishUtterance()
    }
  }

  private func finishUtterance() {
    guard listening else { return }
    finalTimer?.invalidate()
    finalTimer = nil
    let hadText = !text.isEmpty
    guard finalizing || hadText else { return }
    finalizing = false
    finalPrimary = false
    finalSecondary = false
    resetVad()
    let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
    text = ""
    textPrimary = ""
    textSecondary = ""
    confidencePrimary = 0
    confidenceSecondary = 0
    lastTextAt = 0
    if !value.isEmpty { event?(["type": "utterance", "text": value]) }
    scheduleRestart(after: 0.03)
  }

  private func makeRecognitionRequest() -> SFSpeechAudioBufferRecognitionRequest {
    let buffer = SFSpeechAudioBufferRecognitionRequest()
    buffer.shouldReportPartialResults = true
    buffer.requiresOnDeviceRecognition = true
    buffer.taskHint = .dictation
    if #available(macOS 13.0, *) { buffer.addsPunctuation = true }
    buffer.contextualStrings = ["Pupu", "噗噗", "Safari", "Chrome", "Reddit", "GitHub", "Google", "YouTube", "Gmail", "WeChat", "微信", "Finder", "设置", "bilibili", "tab", "Tab", "Live"]
    return buffer
  }

  private func beginRecognition() {
    guard listening, let recognizer = recognizer else { return }
    generation += 1
    taskStartedAt = Date().timeIntervalSince1970
    let gen = generation
    let primary = makeRecognitionRequest()
    let secondary = secondaryEnabled ? makeRecognitionRequest() : nil
    requestLock.lock()
    request = primary
    request2 = secondary
    let preRoll = pendingPreRoll
    pendingPreRoll = []
    for samples in preRoll {
      primary.append(samples)
      secondary?.append(samples)
    }
    requestLock.unlock()
    task?.cancel()
    task = recognizer.recognitionTask(with: primary) { [weak self] result, error in
      DispatchQueue.main.async { self?.handle(result: result, error: error, generation: gen, channel: 0) }
    }
    task2?.cancel()
    if let secondary = secondary, let second = recognizer2 {
      task2 = second.recognitionTask(with: secondary) { [weak self] result, error in
        DispatchQueue.main.async { self?.handle(result: result, error: error, generation: gen, channel: 1) }
      }
    } else {
      task2 = nil
    }
  }

  private func confidence(of result: SFSpeechRecognitionResult) -> Float {
    let segments = result.bestTranscription.segments
    guard !segments.isEmpty else { return 0 }
    var sum: Float = 0
    var weight: Float = 0
    for segment in segments {
      let w = Float(max(segment.duration, 0.05))
      sum += segment.confidence * w
      weight += w
    }
    return weight > 0 ? sum / weight : 0
  }

  private func chosenText() -> String {
    let primary = textPrimary.trimmingCharacters(in: .whitespacesAndNewlines)
    let secondary = textSecondary.trimmingCharacters(in: .whitespacesAndNewlines)
    if primary.isEmpty { return secondary }
    if secondary.isEmpty || !secondaryEnabled { return primary }
    // The recognizer that actually understood the speech is usually clearly
    // more confident. A close call keeps the system-language recognizer,
    // whose contextual words also handle mixed Chinese/English sentences.
    if confidenceSecondary > confidencePrimary + 0.08 { return secondary }
    return primary
  }

  private func refreshChosenText() {
    let chosen = chosenText()
    guard chosen != text else { return }
    text = chosen
    guard !chosen.isEmpty else { return }
    lastTextAt = Date().timeIntervalSince1970
    if utteranceActive || finalizing { event?(["type": "partial", "text": chosen]) }
  }

  private func handle(result: SFSpeechRecognitionResult?, error: Error?, generation gen: Int, channel: Int) {
    guard listening, gen == generation else { return }
    if channel == 1 {
      if error != nil {
        disableSecondary()
        return
      }
      guard let result = result else { return }
      textSecondary = result.bestTranscription.formattedString
      confidenceSecondary = confidence(of: result)
      refreshChosenText()
      if result.isFinal {
        finalSecondary = true
        if finalizing && finalPrimary { finishUtterance() }
      }
      return
    }
    if let result = result {
      failures = 0
      textPrimary = result.bestTranscription.formattedString
      confidencePrimary = confidence(of: result)
      refreshChosenText()
      if result.isFinal {
        finalPrimary = true
        if finalizing {
          if !secondaryEnabled || finalSecondary { finishUtterance() }
        } else if utteranceActive || !text.isEmpty {
          finishUtterance()
        } else {
          scheduleRestart(after: 0.05)
        }
        return
      }
    }
    if error != nil {
      if finalizing || utteranceActive || !text.isEmpty {
        finishUtterance()
      } else {
        failures += 1
        if failures >= 3 {
          failures = 0
          event?(["type": "error", "message": PupuNative.text("语音识别已停止，请重试。已识别的文字会保留。")])
        }
        scheduleRestart(after: 0.5)
      }
    }
  }

  private func disableSecondary() {
    secondaryEnabled = false
    task2?.cancel()
    task2 = nil
    requestLock.lock()
    request2 = nil
    requestLock.unlock()
    textSecondary = ""
    confidenceSecondary = 0
    refreshChosenText()
    if finalizing && finalPrimary { finishUtterance() }
  }

  private func scheduleRestart(after delay: TimeInterval) {
    generation += 1
    restartWork?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self = self, self.listening else { return }
      self.beginRecognition()
    }
    restartWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
  }

  func stop() {
    token = nil
    listening = false
    generation += 1
    restartWork?.cancel()
    restartWork = nil
    silenceTimer?.invalidate()
    silenceTimer = nil
    finalTimer?.invalidate()
    finalTimer = nil
    if let audio = engine {
      audio.stop()
      if tapped {
        audio.inputNode.removeTap(onBus: 0)
        tapped = false
      }
    }
    engine = nil
    task?.cancel()
    task2?.cancel()
    task = nil
    task2 = nil
    requestLock.lock()
    let first = request
    let second = request2
    request = nil
    request2 = nil
    pendingPreRoll = []
    requestLock.unlock()
    first?.endAudio()
    second?.endAudio()
    recognizer = nil
    recognizer2 = nil
    secondaryEnabled = false
    text = ""
    textPrimary = ""
    textSecondary = ""
    confidencePrimary = 0
    confidenceSecondary = 0
    finalPrimary = false
    finalSecondary = false
    utteranceActive = false
    finalizing = false
    nativeConverter = nil
    nativeTargetFormat = nil
    resetVad()
    // Stop listening must not stop an answer that is still being read aloud;
    // callers that exit Live call stopSpeaking explicitly.
    event?(["type": "stopped"])
  }

  private func speakable(_ text: String) -> String {
    var value = text
    let simple: [(String, String)] = [
      ("```[\\s\\S]*?(?:```|$)", " "),
      ("`([^`]*)`", "$1"),
      ("!\\[([^\\]]*)\\]\\([^)]*\\)", "$1"),
      ("\\[([^\\]]+)\\]\\([^)]*\\)", "$1"),
      ("(?m)^#{1,6}\\s+", ""),
      ("(?m)^\\s*[-*•]\\s+", ""),
      ("\\*\\*|__|~~", ""),
      ("<[^>]+>", " "),
      ("[|>]", " "),
    ]
    for (pattern, replacement) in simple {
      value = value.replacingOccurrences(of: pattern, with: replacement, options: .regularExpression)
    }
    return value.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// Prefer the best installed voice for the active language: enhanced or
  /// premium voices sound much more natural than the default compact one.
  private static func preferredVoice(for language: String) -> AVSpeechSynthesisVoice? {
    let normalized = language.lowercased().replacingOccurrences(of: "_", with: "-")
    let prefix = normalized.split(separator: "-").first.map(String.init) ?? normalized
    let candidates = AVSpeechSynthesisVoice.speechVoices().filter {
      let id = $0.language.lowercased().replacingOccurrences(of: "_", with: "-")
      return id.hasPrefix(normalized) || id.hasPrefix(prefix)
    }
    guard !candidates.isEmpty else { return nil }
    func score(_ voice: AVSpeechSynthesisVoice) -> Int {
      let exact = voice.language.lowercased().replacingOccurrences(of: "_", with: "-").hasPrefix(normalized) ? 10 : 0
      return Int(voice.quality.rawValue) * 100 + exact
    }
    return candidates.max { score($0) < score($1) }
  }

  func speak(_ text: String) {
    if nativeStreaming { return }
    let value = speakable(text)
    guard !value.isEmpty else { return }
    lastSpeechActivityAt = Date().timeIntervalSince1970
    let language = resolvedLanguage()
    let voice = Self.preferredVoice(for: language) ?? AVSpeechSynthesisVoice(language: language)
    // Queue sentence-sized pieces instead of replacing the current utterance:
    // a long reply starts speaking from the first sentence and the rest follows
    // without a gap. Barge-in/interrupt calls stopSpeaking explicitly.
    let ns = value as NSString
    let pattern = try? NSRegularExpression(pattern: "[^。！？!?\\n]+[。！？!?\\n]*")
    let matches = pattern?.matches(in: value, range: NSRange(location: 0, length: ns.length)) ?? []
    var pieces = matches.map { ns.substring(with: $0.range).trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
    if pieces.isEmpty { pieces = [value] }
    for piece in pieces {
      let utterance = AVSpeechUtterance(string: piece)
      utterance.voice = voice
      utterance.rate = AVSpeechUtteranceDefaultSpeechRate * 1.05
      synthesizer.speak(utterance)
    }
  }

  func stopSpeaking() {
    // .immediate drops the current utterance and the queued sentences with it.
    if synthesizer.isSpeaking || synthesizer.isPaused {
      synthesizer.stopSpeaking(at: .immediate)
    }
    pcmPlayer.stop()
    lastSpeechActivityAt = Date().timeIntervalSince1970
  }

  func pauseSpeaking() {
    if synthesizer.isSpeaking { synthesizer.pauseSpeaking(at: .immediate) }
  }

  func resumeSpeaking() {
    if synthesizer.isPaused { synthesizer.continueSpeaking() }
  }
}

// MARK: - Live mode overlay

struct PupuLiveOverlayShape {
  var verb = ""
  var x: CGFloat = 0
  var y: CGFloat = 0
  var w: CGFloat = 0
  var h: CGFloat = 0
  var r: CGFloat = 0
  var x2: CGFloat = 0
  var y2: CGFloat = 0
  var label = ""
}

final class PupuLiveOverlayView: NSView {
  var shapes: [PupuLiveOverlayShape] = []

  override var isFlipped: Bool { true }

  override func draw(_ dirtyRect: NSRect) {
    NSColor.clear.setFill()
    dirtyRect.fill()
    let color = NSColor.systemOrange
    for shape in shapes {
      color.setStroke()
      let path = NSBezierPath()
      path.lineWidth = 3
      path.lineJoinStyle = .round
      path.lineCapStyle = .round
      switch shape.verb {
      case "point":
        path.appendOval(in: NSRect(x: shape.x - 18, y: shape.y - 18, width: 36, height: 36))
        path.stroke()
        let dot = NSBezierPath(ovalIn: NSRect(x: shape.x - 3, y: shape.y - 3, width: 6, height: 6))
        color.setFill()
        dot.fill()
      case "box", "highlight":
        path.appendRect(NSRect(x: shape.x, y: shape.y, width: shape.w, height: shape.h))
        path.stroke()
      case "circle":
        path.appendOval(in: NSRect(x: shape.x - shape.r, y: shape.y - shape.r, width: shape.r * 2, height: shape.r * 2))
        path.stroke()
      case "arrow":
        path.move(to: NSPoint(x: shape.x, y: shape.y))
        path.line(to: NSPoint(x: shape.x2, y: shape.y2))
        let angle = atan2(shape.y2 - shape.y, shape.x2 - shape.x)
        let length: CGFloat = 12
        path.move(to: NSPoint(x: shape.x2, y: shape.y2))
        path.line(to: NSPoint(x: shape.x2 - length * cos(angle - .pi / 6), y: shape.y2 - length * sin(angle - .pi / 6)))
        path.move(to: NSPoint(x: shape.x2, y: shape.y2))
        path.line(to: NSPoint(x: shape.x2 - length * cos(angle + .pi / 6), y: shape.y2 - length * sin(angle + .pi / 6)))
        path.stroke()
      default:
        continue
      }
      if !shape.label.isEmpty {
        let attributes: [NSAttributedString.Key: Any] = [
          .font: NSFont.systemFont(ofSize: 13, weight: .medium),
          .foregroundColor: NSColor.white,
        ]
        let text = shape.label as NSString
        let size = text.size(withAttributes: attributes)
        let origin = NSPoint(x: shape.x + 14, y: max(4, shape.y - size.height - 6))
        let background = NSBezierPath(roundedRect: NSRect(x: origin.x - 6, y: origin.y - 3, width: size.width + 12, height: size.height + 6), xRadius: 6, yRadius: 6)
        NSColor.black.withAlphaComponent(0.72).setFill()
        background.fill()
        text.draw(at: origin, withAttributes: attributes)
      }
    }
  }
}

final class PupuLiveOverlay {
  private let panel: NSPanel
  private let view = PupuLiveOverlayView()
  private var clearWork: DispatchWorkItem?

  init() {
    panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.ignoresMouseEvents = true
    panel.isFloatingPanel = true
    panel.hidesOnDeactivate = false
    panel.level = .floating
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    panel.contentView = view
  }

  private func number(_ command: [String: Any], _ key: String) -> CGFloat {
    if let value = command[key] as? NSNumber { return CGFloat(truncating: value) }
    if let value = command[key] as? Double { return CGFloat(value) }
    if let value = command[key] as? Int { return CGFloat(value) }
    return 0
  }

  func show(command: [String: Any], screenshot: [String: Any]?, windowBounds: [String: Any]? = nil) {
    guard let screen = NSScreen.main else { return }
    let verb = command["verb"] as? String ?? ""
    if verb == "clear" { clear(); return }
    let shotW = (screenshot?["width"] as? NSNumber).map { CGFloat(truncating: $0) } ?? 0
    let shotH = (screenshot?["height"] as? NSNumber).map { CGFloat(truncating: $0) } ?? 0
    let boundsX = (windowBounds?["x"] as? NSNumber).map { CGFloat(truncating: $0) } ?? 0
    let boundsY = (windowBounds?["y"] as? NSNumber).map { CGFloat(truncating: $0) } ?? 0
    let boundsW = (windowBounds?["width"] as? NSNumber).map { CGFloat(truncating: $0) } ?? 0
    let boundsH = (windowBounds?["height"] as? NSNumber).map { CGFloat(truncating: $0) } ?? 0
    // Window-scoped frames are window-local: map them into the window's place
    // on screen before drawing into the full-screen overlay.
    let useWindow = windowBounds != nil && shotW > 0 && shotH > 0 && boundsW > 0 && boundsH > 0
    let sx = useWindow ? boundsW / shotW : (shotW > 0 ? screen.frame.width / shotW : 1)
    let sy = useWindow ? boundsH / shotH : (shotH > 0 ? screen.frame.height / shotH : 1)
    let mapX: (CGFloat) -> CGFloat = { value in
      useWindow ? boundsX + value * sx - screen.frame.minX : value * sx
    }
    let mapY: (CGFloat) -> CGFloat = { value in
      useWindow ? boundsY + value * sy : value * sy
    }
    let sxScale = (sx + sy) / 2
    var shape = PupuLiveOverlayShape()
    shape.verb = verb
    shape.x = mapX(number(command, "x"))
    shape.y = mapY(number(command, "y"))
    shape.w = number(command, "w") * sx
    shape.h = number(command, "h") * sy
    shape.r = number(command, "r") * sxScale
    if verb == "arrow" {
      shape.x = mapX(number(command, "x1"))
      shape.y = mapY(number(command, "y1"))
      shape.x2 = mapX(number(command, "x2"))
      shape.y2 = mapY(number(command, "y2"))
    }
    if let label = command["label"] as? String { shape.label = label }
    let frame = NSRect(x: screen.frame.minX, y: screen.frame.minY, width: screen.frame.width, height: screen.frame.height)
    panel.setFrame(frame, display: true)
    panel.orderFrontRegardless()
    view.shapes.append(shape)
    view.needsDisplay = true
    clearWork?.cancel()
    let work = DispatchWorkItem { [weak self] in self?.view.shapes.removeAll(); self?.view.needsDisplay = true; self?.panel.orderOut(nil) }
    clearWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 9, execute: work)
  }

  func clear() {
    clearWork?.cancel()
    clearWork = nil
    view.shapes.removeAll()
    view.needsDisplay = true
    panel.orderOut(nil)
  }
}

// MARK: - Live system-wide HUD

struct LiveHudLine: Identifiable, Equatable {
  let id: UUID
  let role: String
  let text: String

  init(id: UUID = UUID(), role: String, text: String) {
    self.id = id
    self.role = role
    self.text = text
  }
}

struct LiveHudConfirm: Equatable {
  var title: String
  var detail: String
}

final class LiveHudModel: ObservableObject {
  @Published var active = false
  @Published var phase = "listening"
  @Published var phaseLabel = ""
  @Published var task = ""
  @Published var say = ""
  @Published var action = ""
  @Published var notice = ""
  @Published var listening = false
  @Published var mic = false
  @Published var screen = false
  @Published var control = false
  @Published var languageLabel = ""
  @Published var lines: [LiveHudLine] = []
  @Published var confirm: LiveHudConfirm?
  @Published var labels: [String: String] = [:]

  func update(_ args: [String: Any]) {
    active = args["active"] as? Bool ?? false
    phase = args["phase"] as? String ?? "listening"
    phaseLabel = args["phaseLabel"] as? String ?? ""
    task = args["task"] as? String ?? ""
    say = args["say"] as? String ?? ""
    action = args["action"] as? String ?? ""
    notice = args["notice"] as? String ?? ""
    listening = args["listening"] as? Bool ?? false
    mic = args["mic"] as? Bool ?? false
    screen = args["screen"] as? Bool ?? false
    control = args["control"] as? Bool ?? false
    languageLabel = args["languageLabel"] as? String ?? ""
    labels = args["labels"] as? [String: String] ?? [:]
    let incoming = args["lines"] as? [[String: Any]] ?? []
    let previous = lines
    lines = incoming.enumerated().map { index, item in
      let role = item["role"] as? String ?? ""
      let text = item["text"] as? String ?? ""
      if index < previous.count, previous[index].role == role, previous[index].text == text {
        return previous[index]
      }
      return LiveHudLine(role: role, text: text)
    }
    if let raw = args["confirm"] as? [String: Any] {
      confirm = LiveHudConfirm(
        title: raw["title"] as? String ?? "",
        detail: raw["detail"] as? String ?? ""
      )
    } else {
      confirm = nil
    }
  }
}

struct LiveHudView: View {
  @ObservedObject var model: LiveHudModel
  let onAction: ([String: Any]) -> Void
  @State private var draft = ""
  @State private var pulse = false

  private let green = Color(red: 0.204, green: 0.780, blue: 0.349)

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      header
      capabilityBar
      if !model.task.isEmpty {
        Text(model.task)
          .font(.system(size: 13.5))
          .foregroundColor(.primary)
          .lineLimit(2)
      }
      if !model.say.isEmpty {
        Text(model.say)
          .font(.system(size: 14))
          .foregroundColor(.primary)
          .padding(.horizontal, 12)
          .padding(.vertical, 9)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .fill(Color.accentColor.opacity(0.10))
          )
      }
      if !model.lines.isEmpty {
        ScrollViewReader { proxy in
          ScrollView {
            VStack(alignment: .leading, spacing: 4) {
              ForEach(model.lines) { line in
                Text(line.text)
                  .font(.system(size: line.role == "action" ? 11.5 : 13))
                  .foregroundColor(line.role == "action" ? .secondary : .primary)
                  .frame(maxWidth: .infinity, alignment: .leading)
                  .id(line.id)
              }
            }
            .padding(.vertical, 2)
          }
          .frame(maxHeight: 200)
          .onChange(of: model.lines.last?.id) { _ in
            if let last = model.lines.last {
              proxy.scrollTo(last.id, anchor: .bottom)
            }
          }
        }
      }
      if !model.action.isEmpty {
        Text(model.action)
          .font(.system(size: 11.5))
          .foregroundColor(.secondary)
          .lineLimit(2)
      }
      if !model.notice.isEmpty {
        Text(model.notice)
          .font(.system(size: 12.5))
          .foregroundColor(.red)
      }
      if let confirm = model.confirm {
        VStack(alignment: .leading, spacing: 6) {
          Text(confirm.title).font(.system(size: 13, weight: .semibold))
          if !confirm.detail.isEmpty {
            Text(confirm.detail)
              .font(.system(size: 12))
              .foregroundColor(.secondary)
          }
          HStack(spacing: 10) {
            Spacer()
            Button(model.labels["deny"] ?? "Deny") {
              onAction(["action": "confirm", "approved": false])
            }
            .buttonStyle(.plain)
            .foregroundColor(.secondary)
            Button(model.labels["allow"] ?? "Allow") {
              onAction(["action": "confirm", "approved": true])
            }
            .buttonStyle(.plain)
            .foregroundColor(.white)
            .padding(.horizontal, 12)
            .padding(.vertical, 5)
            .background(
              RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(Color.accentColor)
            )
          }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .fill(Color(nsColor: .controlBackgroundColor))
            .overlay(
              RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color(nsColor: .separatorColor), lineWidth: 0.6)
            )
        )
      }
      HStack(spacing: 8) {
        Image(systemName: model.listening ? "waveform" : "mic.slash")
          .font(.system(size: 14))
          .foregroundColor(model.listening ? Color.accentColor : Color.secondary)
        TextField("", text: $draft, prompt: Text(model.labels["hint"] ?? ""))
          .textFieldStyle(.plain)
          .font(.system(size: 13.5))
          .padding(.horizontal, 12)
          .padding(.vertical, 9)
          .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .stroke(Color(nsColor: .separatorColor), lineWidth: 1)
          )
          .onSubmit { submit() }
        Button(action: submit) {
          Image(systemName: "arrow.up")
            .font(.system(size: 14, weight: .semibold))
            .foregroundColor(Color(nsColor: .windowBackgroundColor))
            .frame(width: 30, height: 30)
            .background(Circle().fill(Color.primary))
        }
        .buttonStyle(.plain)
        .help(model.labels["send"] ?? "Send")
      }
    }
    .padding(16)
    .frame(width: 560, alignment: .topLeading)
    // Drag by any empty area (controls on top still receive their clicks).
    .background(WindowDragHandle())
    .background(
      RoundedRectangle(cornerRadius: 20, style: .continuous)
        .fill(Color(nsColor: .windowBackgroundColor))
    )
    .onAppear {
      withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) {
        pulse = true
      }
    }
  }

  private var capabilityBar: some View {
    HStack(spacing: 8) {
      capabilityButton(
        key: "mic", title: model.labels["mic"] ?? "Mic",
        symbol: model.mic ? "mic.fill" : "mic.slash.fill", on: model.mic,
        hint: model.labels["micHint"] ?? ""
      ) { onAction(["action": "capability", "capability": "mic", "enabled": !model.mic]) }
      capabilityButton(
        key: "screen", title: model.labels["screen"] ?? "Screen",
        symbol: model.screen ? "rectangle.on.rectangle" : "rectangle", on: model.screen,
        hint: model.labels["screenHint"] ?? ""
      ) { onAction(["action": "capability", "capability": "screen", "enabled": !model.screen]) }
      capabilityButton(
        key: "control", title: model.labels["control"] ?? "Control",
        symbol: "cursorarrow", on: model.control,
        hint: model.labels["controlHint"] ?? ""
      ) { onAction(["action": "capability", "capability": "control", "enabled": !model.control]) }
      Spacer(minLength: 4)
    }
  }

  private func capabilityButton(
    key: String, title: String, symbol: String, on: Bool, hint: String,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 4) {
        Image(systemName: symbol).font(.system(size: 11, weight: .semibold))
        Text(title).font(.system(size: 11.5, weight: .medium))
      }
      .foregroundColor(on ? Color.accentColor : Color.secondary)
      .padding(.horizontal, 9)
      .padding(.vertical, 5)
      .background(
        RoundedRectangle(cornerRadius: 8, style: .continuous)
          .fill(on ? Color.accentColor.opacity(0.13) : Color(nsColor: .controlBackgroundColor))
      )
      .overlay(
        RoundedRectangle(cornerRadius: 8, style: .continuous)
          .stroke(on ? Color.accentColor.opacity(0.65) : Color(nsColor: .separatorColor), lineWidth: 1)
      )
    }
    .buttonStyle(.plain)
    .help(hint)
    .accessibilityLabel(title)
  }

  private var header: some View {
    HStack(spacing: 8) {
      Circle()
        .fill(green)
        .frame(width: 9, height: 9)
        .opacity(pulse ? 1.0 : 0.45)
      Text("Live").font(.system(size: 16, weight: .bold))
      Text(model.phaseLabel).font(.system(size: 12.5)).foregroundColor(.secondary)
      Spacer(minLength: 8)
      Button(model.languageLabel) { onAction(["action": "language"]) }
        .buttonStyle(.plain)
        .font(.system(size: 12))
        .foregroundColor(.secondary)
        .help(model.labels["languageTip"] ?? "")
      Button(model.labels["interrupt"] ?? "Interrupt") {
        onAction(["action": "interrupt"])
      }
      .buttonStyle(.plain)
      .font(.system(size: 12.5))
      .foregroundColor(.secondary)
      Button(model.labels["stop"] ?? "Exit Live") {
        onAction(["action": "stop"])
      }
      .buttonStyle(.plain)
      .font(.system(size: 12.5))
      .foregroundColor(.secondary)
    }
  }

  private func submit() {
    let value = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return }
    draft = ""
    onAction(["action": "send", "text": value])
  }
}

final class LiveHudPanel: NSPanel {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }
}

/// AppKit drag handle behind the SwiftUI content: dragging any empty area calls
/// performDrag, because NSHostingView blocks isMovableByWindowBackground.
final class PupuHudDragView: NSView {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) {
    window?.performDrag(with: event)
  }
}

struct WindowDragHandle: NSViewRepresentable {
  func makeNSView(context: Context) -> PupuHudDragView { PupuHudDragView() }
  func updateNSView(_ nsView: PupuHudDragView, context: Context) {}
}

final class PupuLiveHud {
  private let panel: LiveHudPanel
  private let model = LiveHudModel()
  private var onAction: (([String: Any]) -> Void)?
  private var placed = false
  private lazy var hosting: NSHostingView<AnyView> = {
    let root = LiveHudView(model: model) { [weak self] payload in self?.onAction?(payload) }
    let view = NSHostingView(
      rootView: AnyView(root.frame(width: 560).fixedSize(horizontal: false, vertical: true))
    )
    view.translatesAutoresizingMaskIntoConstraints = true
    view.frame = NSRect(x: 0, y: 0, width: 560, height: 260)
    view.wantsLayer = true
    view.layer?.backgroundColor = NSColor.clear.cgColor
    view.layer?.isOpaque = false
    view.layer?.cornerRadius = 20
    view.layer?.masksToBounds = true
    return view
  }()

  init(onAction: @escaping ([String: Any]) -> Void) {
    self.onAction = onAction
    panel = LiveHudPanel(
      contentRect: NSRect(x: 0, y: 0, width: 560, height: 260),
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered,
      defer: false
    )
    panel.isOpaque = false
    panel.backgroundColor = .clear
    // Same native window shadow the expanded main window uses; the SwiftUI
    // drop shadow was the oversized projection seen before.
    panel.hasShadow = true
    panel.isFloatingPanel = true
    panel.hidesOnDeactivate = false
    panel.level = .floating
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    panel.isMovableByWindowBackground = true
    panel.contentView = hosting
  }

  func update(_ args: [String: Any]) {
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      self.model.update(args)
      guard self.model.active else {
        self.panel.orderOut(nil)
        return
      }
      self.show()
      DispatchQueue.main.async { [weak self] in self?.resize() }
    }
  }

  private func show() {
    if !placed {
      placed = true
      let screen = (NSScreen.main ?? NSScreen.screens.first)?.visibleFrame
        ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
      let width: CGFloat = 560
      let height: CGFloat = 260
      let frame = NSRect(
        x: screen.midX - width / 2,
        y: screen.maxY - height - 28,
        width: width,
        height: height
      )
      panel.setFrame(frame, display: true)
    }
    panel.orderFrontRegardless()
    panel.invalidateShadow()
  }

  private func resize() {
    hosting.layoutSubtreeIfNeeded()
    let fit = hosting.fittingSize
    let height = min(680, max(140, max(fit.height, estimateHeight())))
    var frame = panel.frame
    let top = frame.maxY
    frame.size = NSSize(width: 560, height: height)
    frame.origin.y = top - height
    panel.setFrame(frame, display: true)
    panel.invalidateShadow()
  }

  private func estimateHeight() -> CGFloat {
    var height: CGFloat = 136
    if !model.task.isEmpty { height += 30 }
    if !model.say.isEmpty { height += 52 }
    if !model.lines.isEmpty { height += min(CGFloat(model.lines.count), 9) * 22 + 10 }
    if !model.action.isEmpty { height += 18 }
    if !model.notice.isEmpty { height += 20 }
    if model.confirm != nil { height += 92 }
    return height
  }
}
