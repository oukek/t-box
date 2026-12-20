import Foundation

/// A small, closed set of native operations. Never interprets shell text or
/// accepts a program name, path, environment or argument list from the bridge.
enum MacSystemQuery {
  case traffic, quality, disabledAgents
  case login(label: String, enabled: Bool)

  enum Failure: LocalizedError {
    case unavailable, failed, invalid
    var errorDescription: String? {
      switch self {
      case .unavailable: return "此系统未提供该工具"
      case .failed: return "系统未能完成操作，请检查权限或稍后重试"
      case .invalid: return "系统返回的信息无法识别"
      }
    }
  }

  static func validLabel(_ label: String) -> Bool {
    label.range(of: #"^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$"#, options: .regularExpression) != nil &&
      label.unicodeScalars.allSatisfy { CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-_").contains($0) } &&
      !label.lowercased().hasPrefix("com.apple.") && !label.contains("..")
  }

  var config: (path: String, arguments: [String], timeout: TimeInterval)? {
    let domain = "gui/" + String(getuid())
    switch self {
    case .traffic: return ("/usr/bin/nettop", ["-n", "-P", "-t", "external", "-L", "2", "-s", "1", "-x", "-J", "bytes_in,bytes_out"], 8)
    case .quality: return ("/usr/bin/networkQuality", ["-c"], 80)
    case .disabledAgents: return ("/bin/launchctl", ["print-disabled", domain], 5)
    case let .login(label, enabled):
      guard Self.validLabel(label) else { return nil }
      return ("/bin/launchctl", [enabled ? "enable" : "disable", domain + "/" + label], 6)
    }
  }

  private final class Job: @unchecked Sendable {
    let process = Process()
    private let lock = NSLock()
    private var stopped = false
    func start() throws {
      lock.lock()
      defer { lock.unlock() }
      guard !stopped else { throw CancellationError() }
      try process.run()
    }
    func stop() {
      lock.lock()
      defer { lock.unlock() }
      stopped = true
      if process.isRunning { process.terminate() }
    }
  }

  func run() async throws -> Data {
    guard let config, FileManager.default.isExecutableFile(atPath: config.path) else { throw Failure.unavailable }
    let job = Job()
    let result: Data = try await withTaskCancellationHandler(operation: {
      try await withCheckedThrowingContinuation { continuation in
        DispatchQueue.global(qos: .utility).async { [job] in
          let pipe = Pipe()
          let process = job.process
          process.executableURL = URL(fileURLWithPath: config.path)
          process.arguments = config.arguments
          process.environment = ["LANG": "C", "LC_ALL": "C", "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]
          process.currentDirectoryURL = URL(fileURLWithPath: "/")
          process.standardOutput = pipe
          process.standardError = FileHandle.nullDevice
          process.standardInput = FileHandle.nullDevice
          do {
            try job.start()
            DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + config.timeout) { [weak job] in job?.stop() }
            var data = Data()
            while let part = try pipe.fileHandleForReading.read(upToCount: 32768), !part.isEmpty {
              data.append(part)
              guard data.count < 4 * 1024 * 1024 else { throw Failure.invalid }
            }
            process.waitUntilExit()
            guard process.terminationStatus == 0 else { throw Failure.failed }
            continuation.resume(returning: data)
          } catch {
            job.stop()
            continuation.resume(throwing: error)
          }
        }
      }
    }, onCancel: { job.stop() })
    try Task.checkCancellation()
    return result
  }
}

