import Cocoa
import Darwin

@main
struct SingleInstanceTests {
  static func spawn(_ arguments: [String]) throws -> Process {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
    process.arguments = arguments
    try process.run()
    return process
  }

  static func main() throws {
    let arguments = CommandLine.arguments
    let root = URL(fileURLWithPath: arguments[1], isDirectory: true)
    if arguments.count > 2 {
      let lock = try PupuInstanceLock(directory: root)
      if arguments[2] == "probe" { exit(lock.isPrimary ? 1 : 0) }
      precondition(lock.isPrimary)
      try Data().write(to: root.appendingPathComponent("ready"))
      withExtendedLifetime(lock) { while true { usleep(10_000) } }
    }

    let canonical = try PupuInstanceLock.defaultDirectory()
    setenv("TMPDIR", root.path, 1)
    setenv("HOME", root.path, 1)
    setenv("CFFIXED_USER_HOME", root.path, 1)
    let changedEnvironmentDirectory = try PupuInstanceLock.defaultDirectory()
    precondition(changedEnvironmentDirectory == canonical)

    let shared = root.appendingPathComponent("shared")
    let holder = try spawn([shared.path, "hold"])
    defer { if holder.isRunning { holder.terminate() } }
    let deadline = Date().addingTimeInterval(5)
    while !FileManager.default.fileExists(atPath: shared.appendingPathComponent("ready").path) {
      precondition(holder.isRunning && Date() < deadline)
      usleep(10_000)
    }
    let duplicate = try PupuInstanceLock(directory: shared)
    precondition(!duplicate.isPrimary && duplicate.ownerPID == holder.processIdentifier)
    let contenders = try (0..<12).map { _ in try spawn([shared.path, "probe"]) }
    for contender in contenders {
      contender.waitUntilExit()
      precondition(contender.terminationStatus == 0)
    }

    try duplicate.enqueue(sessionID: "session-first")
    usleep(1_000)
    try duplicate.enqueue(sessionID: nil)
    var received: [String] = []
    try duplicate.drain(readyForSessions: false) { received.append($0) }
    precondition(received == [""])
    try duplicate.drain(readyForSessions: true) { received.append($0) }
    precondition(received == ["", "session-first"])
    try duplicate.drain(readyForSessions: true) { _ in preconditionFailure("replayed request") }
    try Data("broken".utf8).write(to: shared.appendingPathComponent("bad.json"))
    try duplicate.enqueue(sessionID: "session-next")
    try duplicate.drain(readyForSessions: true) { received.append($0) }
    precondition(received.last == "session-next")

    kill(holder.processIdentifier, SIGKILL)
    holder.waitUntilExit()
    let replacement = try PupuInstanceLock(directory: shared)
    precondition(replacement.isPrimary && replacement.ownerPID == getpid())
    let stale = root.appendingPathComponent("stale")
    try FileManager.default.createDirectory(at: stale, withIntermediateDirectories: true)
    try Data("999999".utf8).write(to: stale.appendingPathComponent("instance.lock"))
    let staleLock = try PupuInstanceLock(directory: stale)
    precondition(staleLock.isPrimary)

    let linked = root.appendingPathComponent("linked")
    try FileManager.default.createDirectory(at: linked, withIntermediateDirectories: true)
    try FileManager.default.createSymbolicLink(at: linked.appendingPathComponent("instance.lock"),
                                              withDestinationURL: stale.appendingPathComponent("instance.lock"))
    do {
      _ = try PupuInstanceLock(directory: linked)
      preconditionFailure("symlink accepted")
    } catch {}
    let blocked = root.appendingPathComponent("blocked")
    try Data().write(to: blocked)
    do {
      _ = try PupuInstanceLock(directory: blocked)
      preconditionFailure("inaccessible lock path accepted")
    } catch {}
    print("PASS: fixed user path, 12 competing processes, owner PID, queued notification readiness, no replay, malformed request, crash release, stale lock, symlink and I/O fail-closed")
  }
}
