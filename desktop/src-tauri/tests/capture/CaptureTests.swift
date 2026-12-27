import AppKit

@main
enum CaptureTests {
  @MainActor static func main() {
    // NSSavePanel ends an internal modal run loop on cancellation. With only
    // Swift's async CLI run loop that can terminate the harness before its callback.
    let panel = CommandLine.arguments.contains("--save-panel")
    Task { @MainActor in
      do {
        try await run()
        exit(EXIT_SUCCESS)
      } catch {
        FileHandle.standardError.write(Data(("Capture test failed: \(error)\n").utf8))
        exit(EXIT_FAILURE)
      }
    }
    if panel {
      NSApplication.shared.setActivationPolicy(.accessory)
      NSApp.run()
      exit(EXIT_FAILURE)
    } else { RunLoop.main.run() }
  }

  @MainActor static func run() async throws {
    if CommandLine.arguments.contains("--interrupt") {
      try await writeSample(url: URL(fileURLWithPath: CommandLine.arguments[2]), options: MovieOptions(system: true), interrupted: true)
      return
    }
    _ = NSApplication.shared
    if CommandLine.arguments.contains("--benchmark-ocr") { await compareRecognition() }
    let fixture = CommandLine.arguments.firstIndex(of: "--fixture").map { URL(fileURLWithPath: CommandLine.arguments[$0 + 1]) }
    if let i = CommandLine.arguments.firstIndex(of: "--probe") {
      let duration = CommandLine.arguments.firstIndex(of: "--duration").flatMap { Int(CommandLine.arguments[$0 + 1]) } ?? 0
      try await EncodingProbe.run(URL(fileURLWithPath: CommandLine.arguments[i + 1]), fixture: fixture, realtime: duration)
      return
    }
    if #available(macOS 12.3, *), let i = CommandLine.arguments.firstIndex(of: "--interface") {
      let directory = URL(fileURLWithPath: CommandLine.arguments[i + 1])
      try await checkInterface(directory: directory, fixture: fixture)
      try await checkCaptureLifecycle()
      try await checkEnhancedInterface(directory: directory)
      if CommandLine.arguments.contains("--own-window") {
        try await checkWindowScrolling(directory: directory, fixture: fixture)
      }
    }
    let exportFolder = CommandLine.arguments.firstIndex(of: "--interface").map { URL(fileURLWithPath: CommandLine.arguments[$0 + 1]) }
    if let exportFolder { try FileManager.default.createDirectory(at: exportFolder, withIntermediateDirectories: true) }
    try checkEnhancements(exportFolder)
    if #available(macOS 12.3, *) { try await checkCaptureConfirmation() }
    try await checkCaptureServices()
    checkCaptureSettings()
    checkEditor()
    checkScroll()
    try checkAudioConversion()
    if #available(macOS 12.3, *) { try await checkMicrophoneAccess() }
    if #available(macOS 12.3, *), CommandLine.arguments.contains("--own-window") { try await checkScreen() }
    await Task.detached { checkVision() }.value
    await checkRecognitionReuse()
    if let i = CommandLine.arguments.firstIndex(of: "--movies") {
      let directory = URL(fileURLWithPath: CommandLine.arguments[i + 1])
      try await checkMovies(directory)
      if #available(macOS 12.3, *), CommandLine.arguments.contains("--own-window") {
        try await checkWindowRecording(directory: directory)
      }
    }
    print("Capture regression completed")
  }
}
