import AVFoundation
import CoreImage

/// Methods are invoked exclusively on the recorder's serial media queue. The last
/// encoded frame and four seconds of audio bound memory independently of duration.
final class MovieWriter {
  let url: URL
  let options: MovieOptions
  let frames: MovieFrames
  private let writer: AVAssetWriter
  private let video: AVAssetWriterInput
  private let adaptor: AVAssetWriterInputPixelBufferAdaptor
  private let audio: AVAssetWriterInput?
  private let mixer: MovieMixer?
  private var lastPixel: CVPixelBuffer?
  private(set) var lastPTS = -1.0
  private(set) var videoCount = 0
  private(set) var dropped = 0
  private(set) var clock = MovieClock()
  private var ending = false
  private var firstBackpressure: Double?
  private var converters: [MovieSound: MovieAudioConverter] = [:]
  var ready: Bool { video.isReadyForMoreMediaData && (audio?.isReadyForMoreMediaData ?? true) }
  var failed: Bool { writer.status == .failed || writer.status == .cancelled }
  private var failure: CaptureFailure {
    CaptureFailure("编码器无法继续写入。请检查磁盘空间，或改用 H.264、30 帧和较小选区。")
  }

  init(url: URL, options: MovieOptions, size: CGSize, masks: [CGRect]) throws {
    self.url = url
    self.options = options
    frames = try MovieFrames(size: size, masks: masks)
    writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
    writer.movieFragmentInterval = CMTime(value: 4, timescale: 1)
    if #available(macOS 14, *) { writer.initialMovieFragmentInterval = CMTime(value: 1, timescale: 1) }
    let settings = options.videoSettings(width: frames.codedWidth, height: frames.codedHeight)
    guard writer.canApply(outputSettings: settings, forMediaType: .video) else {
      throw CaptureFailure("当前设备不支持这个编码和分辨率，请改变编码或缩小选区。")
    }
    let video = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
    video.expectsMediaDataInRealTime = true
    video.mediaTimeScale = 60_000
    adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: frames.attributes)
    self.video = video
    guard writer.canAdd(video) else { throw CaptureFailure("当前设备无法创建视频轨道") }
    writer.add(video)
    if options.audio {
      mixer = try MovieMixer(options)
      let audio = AVAssetWriterInput(mediaType: .audio, outputSettings: [
        AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48_000, AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 160_000,
      ])
      audio.expectsMediaDataInRealTime = true
      guard writer.canAdd(audio) else { throw CaptureFailure("无法创建录屏音轨，请检查音频设置。") }
      writer.add(audio)
      self.audio = audio
    } else { audio = nil; mixer = nil }
    guard writer.startWriting() else { throw failure }
    writer.startSession(atSourceTime: .zero)
  }

  func videoFrame(_ source: CIImage, at time: Double) throws {
    guard !ending, !clock.paused, time.isFinite else { return }
    if failed { throw failure }
    clock.start(time)
    guard let position = clock.offset(time), position >= 0, position > lastPTS + 0.00001 else { return }
    try flushAudio(through: position - 0.25)
    guard video.isReadyForMoreMediaData else {
      dropped += 1
      if let since = firstBackpressure, time - since > 3 { throw failure }
      if firstBackpressure == nil { firstBackpressure = time }
      return
    }
    firstBackpressure = nil
    guard let pool = adaptor.pixelBufferPool else { throw failure }
    let frame = try frames.render(source, pool: pool)
    try append(frame, at: position)
  }

  private func append(_ frame: CVPixelBuffer, at seconds: Double) throws {
    let timestamp = CMTime(value: Int64((seconds * 60_000).rounded()), timescale: 60_000)
    guard seconds > lastPTS, adaptor.append(frame, withPresentationTime: timestamp) else { throw failure }
    lastPixel = frame
    lastPTS = seconds
    videoCount += 1
  }

  func sound(_ sample: CMSampleBuffer, at time: Double, source: MovieSound) throws -> Float {
    guard !ending, mixer != nil, clock.offset(time) != nil else { return 0 }
    let converter = converters[source] ?? MovieAudioConverter()
    converters[source] = converter
    return try sound(converter.samples(sample), at: time, source: source)
  }

  @discardableResult
  func sound(_ samples: [Float], at time: Double, source: MovieSound) throws -> Float {
    guard !ending, let mixer, let offset = clock.offset(time) else { return 0 }
    return try mixer.mix(samples, at: offset, source: source)
  }

  func pause(at time: Double) {
    clock.pause(time)
    converters.removeAll()
  }
  func resume(at time: Double) { clock.resume(time) }

  func tick(_ time: Double) throws {
    guard !ending, !clock.paused, let lastPixel else { return }
    let position = clock.elapsed(time)
    if position - lastPTS >= 0.85, video.isReadyForMoreMediaData {
      // Static screens can go completely idle. Keep fragments independently playable.
      try append(lastPixel, at: position)
    }
    try flushAudio(through: position - 0.25)
    if failed { throw failure }
  }

  private func flushAudio(through seconds: Double, final: Bool = false) throws {
    guard let audio, let mixer, seconds > 0 else { return }
    let end = Int((seconds * Double(MovieMixer.rate)).rounded())
    let deadline = ProcessInfo.processInfo.systemUptime + 2
    while mixer.position < end {
      let remaining = end - mixer.position
      if !final && remaining < 1024 { break }
      if !audio.isReadyForMoreMediaData {
        if failed { throw failure }
        if !final { break }
        guard ProcessInfo.processInfo.systemUptime < deadline else { throw failure }
        Thread.sleep(forTimeInterval: 0.002)
        continue
      }
      guard audio.append(try mixer.packet(frames: min(1024, remaining))) else { throw failure }
    }
  }

  func finish(at time: Double, completion: @escaping (Result<URL, Error>) -> Void) {
    guard !ending else { return }
    ending = true
    guard let lastPixel else {
      writer.cancelWriting()
      completion(.failure(CaptureFailure("没有收到完整画面，请检查录屏权限后重试。")))
      return
    }
    do {
      let frameDuration = 1 / Double(options.fps)
      let duration = max(lastPTS + frameDuration, clock.elapsed(time))
      if duration - lastPTS > frameDuration * 1.8 && video.isReadyForMoreMediaData {
        try append(lastPixel, at: duration - frameDuration)
      }
      try flushAudio(through: duration, final: true)
      writer.endSession(atSourceTime: CMTime(value: Int64((duration * 60_000).rounded()), timescale: 60_000))
      video.markAsFinished()
      audio?.markAsFinished()
      writer.finishWriting { [self] in
        if writer.status == .completed { completion(.success(url)) }
        else { completion(.failure(failure)) }
      }
    } catch {
      // Finalize any already accepted samples, even after an encoder/device interruption.
      if writer.status == .writing {
        video.markAsFinished()
        audio?.markAsFinished()
        writer.finishWriting { completion(.failure(error)) }
      } else { completion(.failure(error)) }
    }
  }
}
