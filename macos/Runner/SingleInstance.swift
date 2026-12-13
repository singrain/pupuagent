import Cocoa
import Darwin

final class PupuInstanceLock {
  private let descriptor: Int32
  let isPrimary: Bool
  let directory: URL

  static func defaultDirectory() throws -> URL {
    guard let account = getpwuid(getuid()), let home = account.pointee.pw_dir else {
      throw CocoaError(.fileReadUnknown)
    }
    return URL(fileURLWithPath: String(cString: home), isDirectory: true)
      .appendingPathComponent("Library/Application Support/com.personalagent.pupu/Instance", isDirectory: true)
  }

  init(directory: URL) throws {
    self.directory = directory
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                            attributes: [.posixPermissions: 0o700])
    let path = directory.appendingPathComponent("instance.lock").path
    descriptor = open(path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
    guard descriptor >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    var metadata = stat()
    guard fstat(descriptor, &metadata) == 0,
          metadata.st_uid == getuid(), metadata.st_mode & S_IFMT == S_IFREG,
          metadata.st_nlink == 1 else {
      close(descriptor)
      throw POSIXError(.EACCES)
    }
    if flock(descriptor, LOCK_EX | LOCK_NB) == 0 {
      let owner = Data(String(getpid()).utf8)
      let ownerDescriptor = descriptor
      let written = owner.withUnsafeBytes { pwrite(ownerDescriptor, $0.baseAddress, $0.count, 0) }
      guard written == owner.count, ftruncate(descriptor, off_t(owner.count)) == 0 else {
        let failure = errno
        close(descriptor)
        throw POSIXError(POSIXErrorCode(rawValue: failure) ?? .EIO)
      }
      isPrimary = true
    } else {
      let failure = errno
      guard failure == EWOULDBLOCK else {
        close(descriptor)
        throw POSIXError(POSIXErrorCode(rawValue: failure) ?? .EIO)
      }
      isPrimary = false
    }
  }

  deinit { close(descriptor) }

  var ownerPID: pid_t? {
    var bytes = [UInt8](repeating: 0, count: 32)
    let count = pread(descriptor, &bytes, bytes.count, 0)
    guard count > 0 else { return nil }
    return pid_t(String(decoding: bytes.prefix(count), as: UTF8.self))
  }

  func enqueue(sessionID: String?) throws {
    let stamp = String(format: "%020.6f", Date().timeIntervalSince1970)
    let request = directory.appendingPathComponent(stamp + "-" + UUID().uuidString + ".json")
    let payload = ["sessionId": String((sessionID ?? "").prefix(1024))]
    try JSONSerialization.data(withJSONObject: payload).write(to: request, options: .atomic)
  }

  func drain(readyForSessions: Bool, receive: (String) -> Void) throws {
    let requests = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
      .filter { $0.pathExtension == "json" }
      .sorted { $0.lastPathComponent < $1.lastPathComponent }
    for request in requests {
      guard let data = try? Data(contentsOf: request), data.count <= 8192,
            let payload = (try? JSONSerialization.jsonObject(with: data)) as? [String: String],
            let sessionID = payload["sessionId"] else {
        NSLog("[pupu] discarding invalid instance handoff: %@", request.lastPathComponent)
        try FileManager.default.removeItem(at: request)
        continue
      }
      if !sessionID.isEmpty && !readyForSessions { continue }
      receive(sessionID)
      try FileManager.default.removeItem(at: request)
    }
  }
}

final class PupuSingleInstance {
  static var shared: PupuSingleInstance?
  let lock: PupuInstanceLock
  var readyForSessions = false
  var receive: ((String) -> Void)?
  private var timer: Timer?

  init(lock: PupuInstanceLock) { self.lock = lock }

  func start() {
    timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
      guard let self = self, let receive = self.receive else { return }
      do { try self.lock.drain(readyForSessions: self.readyForSessions, receive: receive) }
      catch { NSLog("[pupu] instance handoff read failed: %@", error.localizedDescription) }
    }
  }
}
