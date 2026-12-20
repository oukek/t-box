import AppKit
import AVFoundation
import CoreImage

func tone(_ hz: Double, at start: Int, count: Int) -> [Float] {
  var channels = [Float](repeating: 0, count: count * 2)
  for i in 0..<count {
    let sample = Float(0.3 * sin(2 * Double.pi * hz * Double(start + i) / 48_000))
    channels[2 * i] = sample
    channels[2 * i + 1] = sample
  }
  return channels
}

func drawMovieSource() -> CGImage {
  testImage(641, 359) { ctx in
    ctx.setFillColor(CaptureColor(0xeff5fd).color.cgColor)
    ctx.fill(CGRect(x: 0, y: 0, width: 641, height: 359))
    ctx.setFillColor(CaptureColor(0xf85741).color.cgColor)
    ctx.fill(CGRect(x: 64, y: 35, width: 160, height: 95))
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
    ("Screen test 2026" as NSString).draw(at: CGPoint(x: 65, y: 178),
      withAttributes: [.font: NSFont.systemFont(ofSize: 44, weight: .semibold), .foregroundColor: NSColor.black])
    NSGraphicsContext.restoreGraphicsState()
  }
}

func writeSample(url: URL, options: MovieOptions, interrupted: Bool = false) async throws {
  let writer = try MovieWriter(url: url, options: options, size: CGSize(width: 641, height: 359),
                               masks: [CGRect(x: 80, y: 50, width: 96, height: 60)])
  let source = CIImage(cgImage: drawMovieSource())
  let seconds = interrupted ? 10 : 2
  let frames = seconds * options.fps
  let start = 52_000.0
  let samples = 48000 / options.fps
  for frame in 0..<frames {
    var tries = 0
    while !writer.ready && !writer.failed && tries < 500 {
      try await Task.sleep(nanoseconds: 2_000_000)
      tries += 1
    }
    if frame == options.fps {
      writer.pause(at: start + 1)
      try writer.videoFrame(CIImage(color: .red).cropped(to: source.extent), at: start + 3)
      try writer.sound(tone(2250, at: 0, count: samples), at: start + 3, source: .system)
      writer.resume(at: start + 5)
    }
    let time = start + Double(frame) / Double(options.fps) + (frame >= options.fps ? 4 : 0)
    let cursor = CIImage(color: CIColor(red: 0, green: 0.63, blue: 0.51))
      .cropped(to: CGRect(x: (frame * 4) % 600, y: 32, width: 30, height: 24))
    try writer.videoFrame(cursor.composited(over: source), at: time)
    try writer.sound(tone(440, at: frame * samples, count: samples), at: time, source: .system)
    try writer.sound(tone(880, at: frame * samples, count: samples), at: time, source: .microphone)
  }
  if interrupted {
    // Simulate a process death without calling finishWriting.
    try await Task.sleep(nanoseconds: 400_000_000)
    _exit(77)
  }
  let _: URL = try await withCheckedThrowingContinuation { continuation in
    writer.finish(at: start + Double(seconds) + 4) { continuation.resume(with: $0) }
  }
  precondition(writer.dropped == 0 && writer.videoCount == frames)
}

@available(macOS 12, *)
func checkMovies(_ directory: URL) async throws {
  let fm = FileManager.default
  try fm.createDirectory(at: directory, withIntermediateDirectories: true)
  print("hardware HEVC", MovieOptions.hardwareHEVC)
  let matrix = CommandLine.arguments.contains("--matrix")
  for codec in matrix ? MovieOptions.Codec.allCases : [.h264] {
    for fps in matrix ? [30, 60] : [30] {
      for mode in matrix ? ["none", "system", "mic", "both"] : ["both"] {
        let url = directory.appendingPathComponent("\(codec == .hevc ? "hevc" : "h264")-\(fps)-\(mode).mp4")
        let options = MovieOptions(system: mode == "system" || mode == "both", microphone: mode == "mic" || mode == "both", fps: fps, codec: codec)
        try? fm.removeItem(at: url)
        try await writeSample(url: url, options: options)
        let playable = await MovieArchive.playable(url)
        precondition(playable)
        let asset = AVURLAsset(url: url)
        let tracks = try await asset.loadTracks(withMediaType: .audio)
        let duration = try await asset.load(.duration)
        precondition(tracks.count == (options.audio ? 1 : 0))
        precondition(abs(duration.seconds - 2) < 0.05)
        print("movie ·", url.lastPathComponent, duration.seconds, "s", tracks.count, "audio")
      }
    }
  }
  let first = MovieArchive(account: "account-a", root: directory)
  let second = MovieArchive(account: "account-b", root: directory)
  let busy = try first.allocate()
  let lease = try first.beginWriting(busy)
  try Data([1, 2, 3]).write(to: busy)
  precondition(first.pending().isEmpty)
  do {
    try first.discard(busy)
    fatalError("An active video was discarded")
  } catch is CaptureFailure {}
  try lease.close()
  precondition(first.pending().map(\.url) == [busy])
  try first.discard(busy)
  let interrupted = try first.allocate()
  let process = Process()
  process.executableURL = Bundle.main.executableURL
  process.arguments = ["--interrupt", interrupted.path]
  try process.run()
  process.waitUntilExit()
  precondition(process.terminationStatus == 77)
  let usable = await MovieArchive.playable(interrupted)
  let recovery = first.pending().first { $0.url == interrupted }
  precondition(recovery?.interrupted == true && second.pending().isEmpty)
  guard usable else { throw CaptureFailure("Abnormal exit lost all fragments") }
  if CommandLine.arguments.contains("--save-panel"), let recovery {
    try await checkSaveCancellation(archive: first, movie: recovery)
  }
  let duration = try await AVURLAsset(url: interrupted).load(.duration)
  print("recovery ·", duration.seconds, "s out of 10 s after forced exit")
  precondition(duration.seconds >= 3 && duration.seconds <= 10.1)
  let target = directory.appendingPathComponent("recovered.mp4")
  try Data([1, 2, 3]).write(to: target)
  do {
    try CaptureSave.copyMovie(interrupted, to: target, cancelled: { true })
    fatalError("cancelled copy was committed")
  } catch is CancellationError {}
  let original = try Data(contentsOf: target)
  precondition(original == Data([1, 2, 3]))
  try CaptureSave.copyMovie(interrupted, to: target)
  let copied = try Data(contentsOf: target)
  let input = try Data(contentsOf: interrupted)
  precondition(copied == input)
  try first.discard(interrupted)
  precondition(!fm.fileExists(atPath: interrupted.path))
  print("save · account isolation, cancellation, atomic replacement and discard passed")
}

@available(macOS 12, *)
@MainActor
private func checkSaveCancellation(archive: MovieArchive, movie: MovieArchive.Item) async throws {
  let owner = CaptureController()
  defer { owner.reset() }
  owner.select(owner: "test-" + UUID().uuidString)
  owner.archive = archive
  owner.write = { _, _ in fatalError("Video action modified the clipboard") }
  print("save panel · opening system dialog for generated sample")
  owner.saveMovie(movie)
  guard let dialog = owner.savePanel else { throw CaptureFailure("未打开录屏另存面板") }
  precondition(dialog.nameFieldStringValue.hasSuffix(".mp4"))
  try await Task.sleep(nanoseconds: 430_000_000)
  dialog.cancel(nil)
  print("save panel · cancellation requested")
  for _ in 0..<25 {
    if owner.savePanel == nil { break }
    try await Task.sleep(nanoseconds: 40_000_000)
  }
  precondition(owner.savePanel == nil && owner.message != nil && archive.pending().count == 1)
  owner.dismissMessage()
  owner.showRecovery()
  precondition(owner.message != nil)
  owner.dismissMessage()
  owner.saveMovie(movie)
  try await Task.sleep(nanoseconds: 330_000_000)
  owner.reset()
  precondition(owner.savePanel == nil && owner.message == nil && archive.pending().count == 1)
  print("save panel · cancelled macOS MP4 picker, reopened recovery, switched out during save and kept original")
}
