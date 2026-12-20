import AppKit
import AVFoundation
import CoreImage

/// Optional production-writer probes. Only caller-supplied test pictures or generated
/// color bars are used, never a user's microphone, desktop or shared pasteboard.
@available(macOS 12, *)
enum EncodingProbe {
  static func run(_ destination: URL, fixture: URL?, realtime: Int) async throws {
    try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
    if CommandLine.arguments.contains("--4k") {
      let image = fixture.flatMap { try? Data(contentsOf: $0) }.flatMap(CaptureImage.decode) ?? drawMovieSource()
      let width = 3840, height = 2160
      let input = CIImage(cgImage: image).transformed(by: .init(scaleX: CGFloat(width) / CGFloat(image.width),
        y: max(CGFloat(height) / CGFloat(image.height), CGFloat(width) / CGFloat(image.width))))
      for fps in [30, 60] {
        let url = destination.appendingPathComponent("hevc-4k-\(fps)-\(UUID().uuidString).mp4")
        try await encode(input, to: url, options: MovieOptions(fps: fps, codec: .hevc), width: width, height: height,
                         seconds: 12, pace: true)
      }
    } else if realtime > 0 {
      let input = CIImage(cgImage: drawMovieSource()).transformed(by: .init(scaleX: 1280 / 641.0, y: 720 / 359.0))
      let url = destination.appendingPathComponent("endurance-\(UUID().uuidString).mp4")
      try await encode(input, to: url, options: MovieOptions(system: true, microphone: true, codec: .hevc),
                       width: 1280, height: 720, seconds: realtime, pace: true)
    } else if let fixture, let image = CaptureImage.decode(try Data(contentsOf: fixture)) {
      let input = CIImage(cgImage: image)
      guard image.width == 1920, image.height >= 1080 else { throw CaptureFailure("画质测试需要宽 1920、高至少 1080 的测试图") }
      for codec in MovieOptions.Codec.allCases {
        for fps in [30, 60] {
          let name = (codec == .hevc ? "hevc" : "h264") + "-\(fps).mp4"
          let url = destination.appendingPathComponent(name)
          try? FileManager.default.removeItem(at: url)
          try await encode(input, to: url, options: MovieOptions(fps: fps, codec: codec),
                           width: 1920, height: 1080, seconds: 12, pace: false)
        }
      }
    } else { throw CaptureFailure("请提供测试图片或长时测试秒数") }
  }

  private static func encode(_ input: CIImage, to url: URL, options: MovieOptions, width: Int, height: Int,
                             seconds: Int, pace: Bool) async throws {
    let writer = try MovieWriter(url: url, options: options, size: CGSize(width: width, height: height),
                                 masks: pace ? [CGRect(x: 50, y: 50, width: 200, height: 100)] : [])
    let fps = options.fps, samples = 48_000 / fps
    let start = MovieClock.now
    let high = tone(880, at: 0, count: 48_000)
    let low = tone(440, at: 0, count: 48_000)
    var pause = 0.0
    for i in 0..<(seconds * fps) {
      let elapsed = Double(i) / Double(fps)
      if pace, seconds >= 60, i == seconds / 2 * fps {
        writer.pause(at: start + elapsed)
        try await Task.sleep(nanoseconds: 2_000_000_000)
        pause = 2
        writer.resume(at: start + elapsed + pause)
      }
      let time = start + elapsed + pause
      if pace {
        let wait = time - MovieClock.now
        if wait > 0 { try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) }
      } else {
        var tries = 0
        while !writer.ready && !writer.failed && tries < 500 {
          try await Task.sleep(nanoseconds: 2_000_000)
          tries += 1
        }
      }
      try autoreleasepool {
        let ratio = max(0, min(1, (elapsed - 1.0) / 9))
        let top = floor(ratio * (input.extent.height - CGFloat(height)))
        var frame = input.cropped(to: CGRect(x: 0, y: input.extent.height - CGFloat(height) - top,
          width: CGFloat(width), height: CGFloat(height)))
        if pace {
          // Cropping a tall CIImage retains the source origin. Normalize it before
          // adding the frame-relative motion marker and flash used for timing.
          frame = frame.transformed(by: .init(translationX: -frame.extent.minX, y: -frame.extent.minY))
          let bar = CIImage(color: .init(red: 0.06, green: 0.68, blue: 0.58))
            .cropped(to: CGRect(x: i * 6 % (width - 65), y: 20, width: 65, height: 36))
          frame = bar.composited(over: frame)
          if i % fps < fps / 5 {
            let signal = CIImage(color: .white).cropped(to: CGRect(x: 960, y: 200, width: 120, height: 120))
            frame = signal.composited(over: frame)
          } else {
            let signal = CIImage(color: .black).cropped(to: CGRect(x: 960, y: 200, width: 120, height: 120))
            frame = signal.composited(over: frame)
          }
        }
        try writer.videoFrame(frame, at: time)
        if options.audio {
          let from = (i % fps) * samples * 2
          let range = from..<(from + samples * 2)
          if i % fps < fps / 5 {
            try writer.sound(Array(low[range]), at: time, source: .system)
            try writer.sound(Array(high[range]), at: time, source: .microphone)
          }
        }
      }
      if pace && i % (fps * 60) == 0 {
        let line = "\(i / fps)s · \(writer.videoCount) frames · \(writer.dropped) skipped · \(try CaptureSave.size(of: url)) bytes\n"
        FileHandle.standardOutput.write(Data(line.utf8))
      }
    }
    let _: URL = try await withCheckedThrowingContinuation { continuation in
      writer.finish(at: start + Double(seconds) + pause) { continuation.resume(with: $0) }
    }
    let asset = AVURLAsset(url: url)
    let duration = try await asset.load(.duration)
    print(url.lastPathComponent, "frames", writer.videoCount, "dropped", writer.dropped, "time", duration.seconds,
          "bytes", try CaptureSave.size(of: url), "elapsed", MovieClock.now - start)
    precondition(abs(duration.seconds - Double(seconds)) < 0.05)
  }
}
