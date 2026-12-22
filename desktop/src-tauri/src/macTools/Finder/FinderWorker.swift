import Foundation

/// A line-oriented progress stream keeps the extension and main thread free.
/// Only ZIP and image jobs are accepted. The worker has no WebView bridge.
@MainActor
final class FinderWorker {
  struct Output: Decodable {
    let paths: [String]
    let saved: Int64
    let unchanged: Int
    let skipped: Int
    let accessDenied: Int
    let cancelled: Bool
    var urls: [URL] { paths.map { URL(fileURLWithPath: $0, isDirectory: false) } }
  }

  private struct Event: Decodable {
    let done: Int64?
    let total: Int64?
    let result: Output?
    let error: String?
    let accessDenied: Bool?
  }

  private let executable: URL?
  private var active: Process?
  private var stopping = false
  init(executable: URL? = Bundle.main.executableURL) { self.executable = executable }

  func cancel() {
    guard let active, active.isRunning else { return }
    stopping = true
    active.terminate()
  }

  func run(_ request: FinderRequest, progress: @escaping (Int64, Int64) -> Void,
           completion: @escaping (Result<Output, Error>) -> Void) {
    let unavailable = FinderIssue("文件工具未能启动，请检查方舟安装")
    guard active == nil, let executable, request.valid(), [.archive, .extract, .image].contains(request.action),
          let data = try? JSONSerialization.data(withJSONObject: ["action": request.action.rawValue, "paths": request.paths],
            options: [.withoutEscapingSlashes]) else { completion(.failure(unavailable)); return }
    let process = Process()
    let input = Pipe(), output = Pipe()
    process.executableURL = executable
    process.arguments = ["--ark-finder-worker"]
    process.currentDirectoryURL = URL(fileURLWithPath: "/")
    process.environment = [:]
    process.standardInput = input
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
    do { try process.run() } catch { completion(.failure(unavailable)); return }
    active = process
    stopping = false
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      var result: Result<Output, Error> = .failure(FinderIssue("文件任务中断，请检查文件后重试"))
      do {
        try input.fileHandleForWriting.write(contentsOf: data)
        try input.fileHandleForWriting.close()
        var buffer = Data()
        let decoder = JSONDecoder()
        // FileHandle.read(upToCount:) can wait for a full pipe buffer on macOS.
        // Read available chunks so small progress messages arrive before EOF.
        while true {
          let chunk = output.fileHandleForReading.availableData
          guard !chunk.isEmpty else { break }
          buffer.append(chunk)
          guard buffer.count <= 1024 * 1024 else { throw unavailable }
          while let end = buffer.firstIndex(of: 10) {
            let event = try decoder.decode(Event.self, from: buffer[..<end])
            buffer.removeSubrange(...end)
            if let output = event.result, output.paths.count <= request.paths.count,
              output.paths.allSatisfy({ $0.hasPrefix("/") }) {
              result = .success(output)
            } else if let message = event.error {
              result = .failure(FinderIssue(message, denied: event.accessDenied == true))
            } else if let done = event.done, let total = event.total {
              DispatchQueue.main.async { [weak self] in
                guard self?.active === process else { return }
                progress(done, total)
              }
            }
          }
        }
      } catch {
        try? input.fileHandleForWriting.close()
        if process.isRunning { process.terminate() }
      }
      process.waitUntilExit()
      let final = result
      DispatchQueue.main.async { [weak self] in
        guard let self, self.active === process else { return }
        self.active = nil
        if self.stopping, case .failure = final { completion(.failure(CancellationError())) }
        else { completion(final) }
      }
    }
  }
}
