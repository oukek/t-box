import Foundation

/// Each invocation is disposable. Only the guest source and the current input
/// cross the pipes. No application path, token, webview, or environment is passed.
@MainActor
final class PluginRunner {
  private struct Request: Encodable {
    let runtime: PluginRuntime
    let code: Data
    let input: PluginInput
    let debug: Bool?
  }
  private struct Response: Decodable {
    let result: PluginOutput?
    let error: String?
  }

  private var running: Process?
  private let executable: URL?
  init(executable: URL? = Bundle.main.executableURL) { self.executable = executable }

  func independent() -> PluginRunner { PluginRunner(executable: executable) }

  func cancel() {
    if let running, running.isRunning { running.terminate() }
    running = nil
  }

  func invoke(runtime: PluginRuntime, code: Data, input: PluginInput,
              diagnostic: ((PluginWorkerTrace) -> Void)? = nil,
              completion: @escaping (Result<PluginOutput, Error>) -> Void) {
    cancel()
    let debug = diagnostic != nil
    let process = Process()
    let source = Pipe(), sink = Pipe()
    let encoder = JSONEncoder()
    encoder.outputFormatting = .withoutEscapingSlashes
    guard let executable, let data = try? encoder.encode(Request(runtime: runtime, code: code, input: input, debug: debug ? true : nil)),
      data.count <= 6 * 1024 * 1024 else {
      completion(.failure(LauncherPluginError.message("插件输入过大或执行器不可用")))
      return
    }
    process.executableURL = executable
    process.arguments = ["--ark-launcher-plugin-worker"]
    process.environment = [:]
    process.currentDirectoryURL = URL(fileURLWithPath: "/")
    process.standardInput = source
    process.standardOutput = sink
    process.standardError = FileHandle.nullDevice
    _ = fcntl(source.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
    do { try process.run() } catch {
      completion(.failure(LauncherPluginError.message("无法启动插件执行器")))
      return
    }
    running = process
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self, weak process] in
      guard let self, let process, self.running === process else { return }
      self.cancel()
      completion(.failure(LauncherPluginError.message("插件执行超时，请缩短输入或检查脚本")))
    }
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let output: Result<PluginOutput, Error>
      var trace: PluginWorkerTrace?
      do {
        try source.fileHandleForWriting.write(contentsOf: data)
        try source.fileHandleForWriting.close()
        var bytes = Data()
        while let part = try sink.fileHandleForReading.read(upToCount: 32 * 1024), !part.isEmpty {
          bytes.append(part)
          if bytes.count > (debug ? 640 : 160) * 1024 { throw LauncherPluginError.message("插件返回的数据过大") }
        }
        process.waitUntilExit()
        if debug { trace = PluginWorkerTrace(bytes) }
        let response = try JSONDecoder().decode(Response.self, from: bytes)
        guard let result = response.result else {
          let messages = ["timeout": "插件执行超时", "size": "插件输入或输出超过限制",
                          "javascript": "JavaScript 执行失败，请检查导出的函数和返回值",
                          "imports": "Wasm 插件不能导入系统能力", "abi": "Wasm 缺少约定的导出或返回值无效",
                          "wasm": "Wasm 插件执行失败或超过资源限制"]
          throw LauncherPluginError.message(messages[response.error ?? ""] ?? "插件没有返回有效结果")
        }
        output = .success(result)
      } catch {
        if process.isRunning { process.terminate() }
        if debug, let decoding = error as? DecodingError {
          trace?.detail = String(String(describing: decoding).prefix(4096))
        }
        output = .failure((error as? LauncherPluginError) ?? .message("插件未正常完成，请检查代码和返回格式"))
      }
      let captured = trace
      DispatchQueue.main.async { [weak self] in
        guard let self, self.running === process else { return }
        self.running = nil
        if let captured { diagnostic?(captured) }
        completion(output)
      }
    }
  }
}
