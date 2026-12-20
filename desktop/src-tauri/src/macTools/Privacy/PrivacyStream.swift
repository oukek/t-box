import Foundation

/// Only opt-in, pre-filtered privacy events. Raw messages never leave the
/// reader, are not logged, and cannot be requested by a WebView or plugin.
enum MacPrivacyLog {
  private static let senders = ["replayd", "screencapture", "ScreenCaptureKit", "AVFCapture", "ReplayKit"]
  private static let captures: [(String, MacDeviceSignal.Phase)] = [
    ("Capturing image", .still), ("SLSHWCaptureDesktopProxying_block_invoke", .still),
    ("RPDaemonProxy proxyCoreGraphicsWithMethodType:", .still),
    ("SCStreamManager registerStream:", .started), ("SCStreamManager deregisterStream:", .ended),
    ("AVCaptureScreenInput", .started), ("Recording stop requested at", .ended),
  ]
  private static let automation = "TCCAccessRequestIndirect: TCCAccessRequestIndirect with pid"

  static func predicate(_ types: Set<MacPrivacyKind>) -> String? {
    var clauses = [String]()
    if types.contains(.screen) {
      let from = senders.map { "sender == '" + $0 + "'" }.joined(separator: " OR ")
      let messages = captures.map { "composedMessage CONTAINS '" + $0.0 + "'" }.joined(separator: " OR ")
      clauses.append("((\(from)) AND (\(messages)))")
    }
    if types.contains(.automation) {
      clauses.append("(subsystem == 'com.apple.TCC' AND composedMessage CONTAINS '\(automation)')")
    }
    return clauses.isEmpty ? nil : clauses.joined(separator: " OR ")
  }

  static func parse(_ data: Data, enabled: Set<MacPrivacyKind>) -> MacDeviceSignal? {
    guard data.count <= 65_536,
      let record = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let message = record["eventMessage"] as? String else { return nil }
    if enabled.contains(.automation), (record["subsystem"] as? String) == "com.apple.TCC",
       message.contains(automation) {
      let prefix = "kTCCCodeIdentityIdentifier = \""
      let id = message.range(of: prefix).flatMap { range -> String? in
        let tail = message[range.upperBound...]
        guard let end = tail.firstIndex(of: "\"") else { return nil }
        let value = String(tail[..<end])
        return MacSystemQuery.validLabel(value) && value.contains(".") ? value : nil
      }
      return .init(kind: .automation, bundle: id, phase: .requested)
    }
    guard enabled.contains(.screen), let sender = record["senderImagePath"] as? String,
      senders.contains((sender as NSString).lastPathComponent),
      let hit = captures.first(where: { message.contains($0.0) }) else { return nil }
    var phase = hit.1
    if hit.0 == "AVCaptureScreenInput" {
      if message.contains("removeInput:") { phase = .ended }
      else if !message.contains("addInput:") { return nil }
    }
    let pid = (record["processID"] as? Int).flatMap { pid_t(exactly: $0) }
    return .init(kind: .screen, pid: pid, phase: phase)
  }

  struct Buffer {
    private var line = Data()
    private var discard = false
    mutating func append(_ bytes: Data, enabled: Set<MacPrivacyKind>, emit: (MacDeviceSignal) -> Void) {
      for byte in bytes {
        if byte == 10 {
          if !discard, !line.isEmpty, let signal = MacPrivacyLog.parse(line, enabled: enabled) { emit(signal) }
          line.removeAll(keepingCapacity: true)
          discard = false
        } else if !discard {
          if line.count < 65_536 { line.append(byte) }
          else { discard = true }
        }
      }
    }
  }
}

@MainActor
protocol MacPrivacyFeed: AnyObject {
  func stop()
  func listen(_ enabled: Set<MacPrivacyKind>, event: @escaping (MacDeviceSignal) -> Void,
              unavailable: @escaping () -> Void)
}

@MainActor
final class MacPrivacyStream: MacPrivacyFeed {
  private var worker: Process?
  deinit { if worker?.isRunning == true { worker?.terminate() } }

  func stop() {
    if let worker, worker.isRunning { worker.terminate() }
    worker = nil
  }

  func listen(_ enabled: Set<MacPrivacyKind>, event: @escaping (MacDeviceSignal) -> Void,
              unavailable: @escaping () -> Void) {
    stop()
    guard let filter = MacPrivacyLog.predicate(enabled) else { return }
    let process = Process(), pipe = Pipe()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/log")
    process.arguments = ["stream", "--style", "ndjson", "--level", "default", "--type", "log",
      "--user", String(getuid()), "--predicate", filter, "--timeout", "15m"]
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = pipe
    process.standardError = FileHandle.nullDevice
    process.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "C"]
    let start = ProcessInfo.processInfo.systemUptime
    do { try process.run() }
    catch { unavailable(); return }
    worker = process
    DispatchQueue.global(qos: .background).async { [weak self] in
      var buffer = MacPrivacyLog.Buffer()
      let file = pipe.fileHandleForReading
      while let bytes = try? file.read(upToCount: 8192), !bytes.isEmpty {
        buffer.append(bytes, enabled: enabled) { signal in
          DispatchQueue.main.async { [weak self] in
            guard self?.worker === process else { return }
            event(signal)
          }
        }
      }
      if process.isRunning { process.terminate() }
      process.waitUntilExit()
      DispatchQueue.main.async { [weak self] in
        guard let self, self.worker === process else { return }
        self.worker = nil
        if ProcessInfo.processInfo.systemUptime - start > 895 {
          self.listen(enabled, event: event, unavailable: unavailable)
        } else { unavailable() }
      }
    }
  }
}

