import AppKit
import ScreenCaptureKit

@available(macOS 12.3, *)
@MainActor
final class CaptureTestWindow {
  let window: NSWindow
  let image: CGImage
  init() {
    image = testImage(960, 640) { ctx in
      ctx.setFillColor(CaptureColor(0x395382).color.cgColor)
      ctx.fill(CGRect(x: 0, y: 0, width: 960, height: 640))
      ctx.setFillColor(CaptureColor(0x7ce0d0).color.cgColor)
      ctx.fill(CGRect(x: 40, y: 40, width: 340, height: 230))
      ctx.setFillColor(CaptureColor(0xf56147).color.cgColor)
      ctx.fill(CGRect(x: 560, y: 370, width: 360, height: 230))
    }
    window = NSWindow(contentRect: CGRect(x: 40, y: 60, width: 480, height: 320), styleMask: [.borderless],
                      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.title = "方舟采集自检 · 仅此窗口"
    window.hasShadow = false
    let source = NSImageView(frame: CGRect(x: 0, y: 0, width: 480, height: 320))
    source.image = NSImage(cgImage: image, size: source.frame.size)
    source.imageScaling = .scaleAxesIndependently
    window.contentView = source
  }

  func filter() async throws -> SCContentFilter {
    window.orderFrontRegardless()
    window.displayIfNeeded()
    try await Task.sleep(nanoseconds: 200_000_000)
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    guard let test = content.windows.first(where: {
      $0.windowID == CGWindowID(window.windowNumber) && $0.owningApplication?.processID == getpid()
    }) else { throw CaptureFailure("测试窗口未被系统识别") }
    // Never fall back to display capture: the test must not see the user's other windows.
    return SCContentFilter(desktopIndependentWindow: test)
  }
}

@available(macOS 12.3, *)
@MainActor
func checkScreen() async throws {
  guard CGPreflightScreenCaptureAccess() else {
    print("SKIP screen · no screen permission, test never requests access")
    return
  }
  let source = CaptureTestWindow()
  defer { source.window.close() }
  var attempts = 0
  let recovered = try await ScreenSource.readStill {
    attempts += 1
    if attempts == 1 { throw SCStreamError(.internalError) }
    return source.image
  }
  precondition(attempts == 2 && recovered === source.image)
  for code in [SCStreamError.Code.userDeclined, .userStopped, .invalidParameter, .failedToStart] {
    attempts = 0
    do {
      _ = try await ScreenSource.readStill {
        attempts += 1
        throw SCStreamError(code)
      }
      throw CaptureFailure("读取错误没有正确返回")
    } catch let error as SCStreamError {
      precondition(error.code == code && attempts == (code == .failedToStart ? 2 : 1))
    }
  }
  let cancelled = Task {
    try await ScreenSource.readStill {
      try Task.checkCancellation()
      withUnsafeCurrentTask { $0?.cancel() }
      throw SCStreamError(.internalError)
    }
  }
  do { _ = try await cancelled.value; throw CaptureFailure("取消后仍返回图片") }
  catch is CancellationError {}
  print("screen · transient still failure recovered once, permission denial, stop and cancellation never retried")
  let filter = try await source.filter()
  let start = Date()
  let frame = try await ScreenSource.capture(filter: filter, pixels: source.image.extent.size)
  let colors = [CGPoint(x: 150, y: 140), CGPoint(x: 650, y: 510), CGPoint(x: 400, y: 400)]
  let sample = colors.map { frame.pixel(at: $0)! }
  print("screen ·", frame.width, frame.height, sample.map { $0.formatted(.hex) }, Int(-start.timeIntervalSinceNow * 1000), "ms")
  for (p, pixel) in zip(colors, sample) {
    let expected = source.image.pixel(at: p)!
    guard max(abs(pixel.red - expected.red), abs(pixel.green - expected.green), abs(pixel.blue - expected.blue)) < 5 else {
      throw CaptureFailure("真实窗口颜色或坐标错误 \(pixel.formatted(.hex))")
    }
  }
  if CommandLine.arguments.contains("--burst") {
    var samples = [Double]()
    for _ in 0..<30 {
      let started = MovieClock.now
      let result = try await ScreenSource.capture(filter: filter, pixels: source.image.extent.size)
      precondition(result.width == 960 && result.height == 640)
      samples.append((MovieClock.now - started) * 1000)
    }
    samples.sort()
    print("screen · 30 consecutive frames, median", samples[15], "ms, p95", samples[28], "ms")
  }
  guard let display = source.window.screen.flatMap(CaptureDisplay.init),
        let current = ScreenSource.targets(on: display, excluding: []).first(where: { $0.id == source.window.windowNumber })
  else { throw CaptureFailure("测试窗口未被窗口选取器识别") }
  let before = MovieClock.now
  for _ in 0..<80 { precondition(current.unchanged) }
  let queryMS = (MovieClock.now - before) * 1000 / 80
  source.window.setFrameOrigin(source.window.frame.origin.adding(CGPoint(x: 16, y: 10)))
  try await Task.sleep(nanoseconds: 90_000_000)
  precondition(!current.unchanged)
  let moved = ScreenSource.targets(on: display, excluding: []).first { $0.id == current.id }!
  precondition(moved.unchanged)
  source.window.orderOut(nil)
  try await Task.sleep(nanoseconds: 90_000_000)
  precondition(!moved.unchanged)
  print("window selection · detected movement and hiding, single-window check", queryMS, "ms")
}

@available(macOS 12.3, *)
@MainActor
func checkWindowRecording(directory: URL) async throws {
  guard CGPreflightScreenCaptureAccess() else {
    print("SKIP window recording · no screen permission")
    return
  }
  let view = CaptureTestWindow()
  defer { view.window.close() }
  let filter = try await view.filter()
  var done = false
  var saved: URL?
  var problem: String?
  var progress = RecordingStatus()
  let archive = MovieArchive(account: "window-test", root: directory)
  let engine = RecordingEngine(archive: archive, options: MovieOptions(), report: { progress = $0 },
    ended: { url, reason in saved = url; problem = reason; done = true })
  engine.start(filter: filter, region: nil, size: view.image.extent.size, masks: [CGRect(x: 110, y: 100, width: 90, height: 75)])
  for _ in 0..<60 {
    if done || progress.frames > 0 { break }
    try await Task.sleep(nanoseconds: 120_000_000)
  }
  guard !done, progress.frames > 0 else { throw CaptureFailure("SCStream 无画面 \(problem ?? "")") }
  let started = MovieClock.now
  for i in 0..<72 {
    if i == 18 { engine.pause(true) }
    if i == 42 { engine.pause(false) }
    view.window.contentView?.alphaValue = 0.85 + 0.15 * sin(Double(i) / 6)
    view.window.displayIfNeeded()
    try await Task.sleep(nanoseconds: 45_000_000)
  }
  let elapsed = MovieClock.now - started
  engine.stop()
  for _ in 0..<80 {
    if done { break }
    try await Task.sleep(nanoseconds: 100_000_000)
  }
  guard let video = saved, problem == nil else { throw CaptureFailure("SCStream 录制失败 \(problem ?? "")") }
  let asset = AVURLAsset(url: video)
  let span = try await asset.load(.duration)
  let tracks = try await asset.loadTracks(withMediaType: .audio)
  print("SCStream · isolated test window", elapsed, "wall seconds,", span.seconds,
        "recorded seconds,", progress.frames, "frames,", progress.dropped, "drops")
  precondition(tracks.isEmpty && span.seconds > 1.85 && span.seconds < elapsed - 0.6)
  try CaptureSave.copyMovie(video, to: directory.appendingPathComponent("own-window.mp4"))
  try archive.discard(video)

  guard let display = view.window.screen.flatMap(CaptureDisplay.init),
        let target = ScreenSource.targets(on: display, excluding: []).first(where: { $0.id == view.window.windowNumber })
  else { throw CaptureFailure("测试屏幕坐标缺失") }
  done = false
  progress = RecordingStatus()
  let guarded = RecordingEngine(archive: archive, options: MovieOptions(), report: { progress = $0 },
    ended: { url, reason in saved = url; problem = reason; done = true })
  guarded.start(filter: filter, region: nil, size: view.image.extent.size,
    masks: [CGRect(x: 10, y: 8, width: 90, height: 75)], target: target)
  for _ in 0..<60 {
    if done || progress.frames > 0 { break }
    try await Task.sleep(nanoseconds: 120_000_000)
  }
  precondition(!done && progress.frames > 0 && archive.pending().isEmpty)
  let moveStart = MovieClock.now
  view.window.setFrameOrigin(view.window.frame.origin.adding(CGPoint(x: 30, y: 60)))
  for _ in 0..<100 {
    if done { break }
    try await Task.sleep(nanoseconds: 20_000_000)
  }
  guard done, problem?.contains("已移动") == true, let stopped = saved else {
    throw CaptureFailure("移动窗口时未能停止录屏 \(problem ?? "")")
  }
  print("SCStream · stopped and finalized after window moved in", MovieClock.now - moveStart, "s")
  precondition(archive.pending().map(\.url) == [stopped])
  try archive.discard(stopped)
}
