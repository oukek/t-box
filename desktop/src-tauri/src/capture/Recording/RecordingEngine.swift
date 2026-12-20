import AVFoundation
@preconcurrency import ScreenCaptureKit

struct RecordingStatus {
  var duration = 0.0
  var paused = false
  var systemLevel: Float = 0
  var microphoneLevel: Float = 0
  var bytes = 0
  var remaining: Double?
  var frames = 0
  var dropped = 0
  var hasSystem = false
  var hasMic = false
}

@available(macOS 12.3, *)
final class RecordingEngine: NSObject, SCStreamDelegate, SCStreamOutput, @unchecked Sendable {
  // All mutable media state lives on this single serial queue, including timer ticks
  // and device loss. NSWindows and the pasteboard are never accessed here.
  private let queue = DispatchQueue(label: "cn.tboxos.capture.media", qos: .userInitiated)
  private let archive: MovieArchive
  private let options: MovieOptions
  private let report: @MainActor (RecordingStatus) -> Void
  private let ended: @MainActor (URL?, String?) -> Void
  private var stream: SCStream?
  private var microphone: MicrophoneInput?
  private var writer: MovieWriter?
  private var target: WindowTarget?
  private var lease: FileHandle?
  private var ticker: DispatchSourceTimer?
  private var status = RecordingStatus()
  private var starting = 0.0
  private var lastDiskCheck = 0.0
  private var endedOnce = false
  private var stopping = false

  init(archive: MovieArchive, options: MovieOptions, report: @escaping @MainActor (RecordingStatus) -> Void,
       ended: @escaping @MainActor (URL?, String?) -> Void) {
    self.archive = archive
    self.options = options
    self.report = report
    self.ended = ended
  }

  func start(filter: SCContentFilter, region: CGRect?, size: CGSize, masks: [CGRect], target: WindowTarget? = nil) {
    queue.async { [self] in
      guard !stopping, stream == nil else { return }
      self.target = target
      do {
        if options.system && !MovieOptions.supportsSystem { throw CaptureFailure("系统声音需要 macOS 13 或更高版本") }
        let allocated = try archive.allocate()
        do {
          lease = try archive.beginWriting(allocated)
          writer = try MovieWriter(url: allocated, options: options, size: size, masks: masks)
        } catch {
          try? lease?.close()
          lease = nil
          try? archive.discard(allocated)
          throw error
        }
        let config = SCStreamConfiguration()
        config.width = Int(size.width)
        config.height = Int(size.height)
        if let region { config.sourceRect = region }
        config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(options.fps))
        config.queueDepth = 4
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.showsCursor = true
        config.colorSpaceName = CGColorSpace.sRGB
        if #available(macOS 14, *) { config.captureResolution = .best }
        if #available(macOS 13, *), options.system {
          config.capturesAudio = true
          config.sampleRate = 48_000
          config.channelCount = 2
        }
        let stream = SCStream(filter: filter, configuration: config, delegate: self)
        self.stream = stream
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        if #available(macOS 13, *), options.system {
          try stream.addStreamOutput(self, type: .audio, sampleHandlerQueue: queue)
        }
        if options.microphone {
          let mic = MicrophoneInput(id: options.device, queue: queue, received: { [weak self] buffer, time in
            self?.audio(buffer, time: time, source: .microphone)
          }, failure: { [weak self] reason in self?.stopOnQueue(reason) })
          microphone = mic
          try mic.start()
        }
        starting = MovieClock.now
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 0.2, repeating: .milliseconds(200), leeway: .milliseconds(20))
        timer.setEventHandler { [weak self] in self?.tick() }
        timer.resume()
        ticker = timer
        stream.startCapture { [weak self] error in
          guard let self else { return }
          self.queue.async {
            if self.stopping { stream.stopCapture(completionHandler: nil) }
            else if error != nil { self.stopOnQueue("无法开始录屏，请检查系统的屏幕与音频录制权限。") }
          }
        }
      } catch {
        stopOnQueue((error as? CaptureFailure)?.message ?? "无法开始录制，请检查权限、设备和磁盘空间。")
      }
    }
  }

  func pause(_ value: Bool) {
    let now = MovieClock.now
    queue.async { [self] in
      guard !stopping, let writer, writer.clock.paused != value else { return }
      if value { writer.pause(at: now) } else { writer.resume(at: now) }
      status.systemLevel = 0
      status.microphoneLevel = 0
      tick()
    }
  }

  func stop(_ reason: String? = nil) { queue.async { [self] in stopOnQueue(reason) } }

  private func tick() {
    guard !stopping, let writer else { return }
    guard checkTarget() else { return }
    let now = MovieClock.now
    if writer.videoCount == 0 && now - starting > 8 {
      stopOnQueue("未能取得录屏画面，请检查权限或换个区域重试。")
      return
    }
    do { try writer.tick(now) } catch { fail(error); return }
    status.paused = writer.clock.paused
    status.duration = writer.clock.elapsed(now)
    status.frames = writer.videoCount
    status.dropped = writer.dropped
    if now - lastDiskCheck >= 1 {
      lastDiskCheck = now
      if !CGPreflightScreenCaptureAccess() { stopOnQueue("屏幕录制权限已关闭，采集已停止。"); return }
      if let microphone, !microphone.connected { stopOnQueue("麦克风已断开或权限被关闭，采集已停止。"); return }
      status.bytes = (try? CaptureSave.size(of: writer.url)) ?? status.bytes
      if let free = archive.remaining() {
        if free < MovieArchive.reserve { stopOnQueue("可用磁盘空间即将耗尽，已停止录制。"); return }
        let initial = Double(options.targetRate(CGSize(width: writer.frames.width, height: writer.frames.height))) / 8
        let rate = status.duration > 8 ? max(16_000, Double(status.bytes) / status.duration) : initial
        status.remaining = Double(free - MovieArchive.reserve) / rate
      }
    }
    let snapshot = status
    DispatchQueue.main.async { [report] in report(snapshot) }
    status.systemLevel *= 0.35
    status.microphoneLevel *= 0.35
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    stop("屏幕采集已中断，请检查权限和显示器。已保留可播放的部分。")
  }

  private func checkTarget() -> Bool {
    guard target?.unchanged != false else {
      stopOnQueue("选中的窗口已移动、缩放或关闭，录屏已停止。")
      return false
    }
    return true
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard !stopping, let writer, !writer.clock.paused, sample.isValid, sample.presentationTimeStamp.isNumeric else { return }
    let time = sample.presentationTimeStamp.seconds
    if type == .screen, ScreenSource.completeFrame(sample), let buffer = sample.imageBuffer {
      guard checkTarget() else { return }
      do { try writer.videoFrame(writer.frames.image(buffer), at: time) }
      catch { fail(error) }
    } else if #available(macOS 13, *), type == .audio, options.system {
      audio(sample, time: time, source: .system)
    }
  }

  private func audio(_ buffer: CMSampleBuffer, time: Double, source: MovieSound) {
    guard !stopping, let writer, !writer.clock.paused else { return }
    do {
      let level = try writer.sound(buffer, at: time, source: source)
      switch source {
      case .system: status.systemLevel = max(status.systemLevel, level); status.hasSystem = true
      case .microphone: status.microphoneLevel = max(status.microphoneLevel, level); status.hasMic = true
      }
    } catch { fail(error) }
  }

  private func fail(_ error: Error) {
    stopOnQueue((error as? CaptureFailure)?.message ?? "录屏已中断，将保留已写入的内容。")
  }

  private func stopOnQueue(_ reason: String?) {
    guard !stopping else { return }
    let now = MovieClock.now
    stopping = true
    ticker?.cancel()
    ticker = nil
    microphone?.stop()
    microphone = nil
    stream?.stopCapture(completionHandler: nil)
    stream = nil
    guard let writer else { complete(nil, reason); return }
    self.writer = nil
    writer.finish(at: now) { [self, writer] result in
      queue.async { [self] in
        try? lease?.close()
        lease = nil
        switch result {
        case .success(let url):
          archive.finish(url)
          complete(url, reason)
        case .failure(let error):
          if writer.videoCount == 0 { try? archive.discard(writer.url) }
          let candidate = archive.pending().first { $0.url == writer.url }
          complete(candidate?.url, reason ?? (error as? CaptureFailure)?.message ?? "录屏封装中断")
        }
      }
    }
  }

  private func complete(_ url: URL?, _ reason: String?) {
    guard !endedOnce else { return }
    endedOnce = true
    DispatchQueue.main.async { [ended] in ended(url, reason) }
  }
}
