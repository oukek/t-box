@preconcurrency import AVFoundation

/// A dedicated AVFoundation input gives 12.3+ the same device selection and clock
/// conversion. No input session is constructed until a user selects the microphone.
@available(macOS 12.3, *)
final class MicrophoneInput: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
  struct Source: Identifiable, Hashable {
    let id: String
    let name: String
  }
  static func sources() -> [Source] {
    let types: [AVCaptureDevice.DeviceType]
    if #available(macOS 14, *) { types = [.microphone, .external] }
    else { types = [.builtInMicrophone, .externalUnknown] }
    let available = AVCaptureDevice.DiscoverySession(deviceTypes: types, mediaType: .audio, position: .unspecified)
    return available.devices.filter(\.isConnected).map { Source(id: $0.uniqueID, name: $0.localizedName) }
  }

  private let session = AVCaptureSession()
  private let output = AVCaptureAudioDataOutput()
  private let deviceID: String
  private var device: AVCaptureDevice?
  private let queue: DispatchQueue
  private let received: (CMSampleBuffer, Double) -> Void
  private let failure: (String) -> Void

  init(id: String, queue: DispatchQueue, received: @escaping (CMSampleBuffer, Double) -> Void,
       failure: @escaping (String) -> Void) {
    self.deviceID = id
    self.queue = queue
    self.received = received
    self.failure = failure
  }

  func start() throws {
    dispatchPrecondition(condition: .onQueue(queue))
    guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
      throw CaptureFailure("未允许使用麦克风，请在系统设置中授权或关闭麦克风。")
    }
    guard let chosen = deviceID.isEmpty ? AVCaptureDevice.default(for: .audio) : AVCaptureDevice(uniqueID: deviceID),
          chosen.hasMediaType(.audio), chosen.isConnected else {
      throw CaptureFailure("选中的麦克风不可用，请重新选择。")
    }
    device = chosen
    let input = try AVCaptureDeviceInput(device: chosen)
    guard session.canAddInput(input) else { throw CaptureFailure("麦克风无法启用，请检查设备是否被占用。") }
    session.addInput(input)
    guard session.canAddOutput(output) else { throw CaptureFailure("无法读取麦克风声音") }
    output.setSampleBufferDelegate(self, queue: queue)
    session.addOutput(output)
    NotificationCenter.default.addObserver(self, selector: #selector(deviceFailed),
      name: AVCaptureDevice.wasDisconnectedNotification, object: chosen)
    NotificationCenter.default.addObserver(self, selector: #selector(deviceFailed),
      name: AVCaptureSession.runtimeErrorNotification, object: session)
    session.startRunning()
    guard session.isRunning else { throw CaptureFailure("麦克风启动失败，请检查权限或更换输入设备。") }
  }

  var connected: Bool {
    device?.isConnected == true && session.isRunning && AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
  }

  func stop() {
    dispatchPrecondition(condition: .onQueue(queue))
    NotificationCenter.default.removeObserver(self)
    output.setSampleBufferDelegate(nil, queue: nil)
    if session.isRunning { session.stopRunning() }
    device = nil
  }

  @objc private func deviceFailed() {
    queue.async { [weak self] in
      guard let self, self.device != nil else { return }
      self.failure("麦克风已断开或不可用，录屏已停止。请检查设备后重新选择。")
    }
  }

  func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
    guard let clock = session.synchronizationClock, sample.isValid else { return }
    let time = CMSyncConvertTime(sample.presentationTimeStamp, from: clock, to: CMClockGetHostTimeClock())
    if time.isNumeric { received(sample, time.seconds) }
  }
}

@available(macOS 12.3, *)
final class MicrophoneMeter: @unchecked Sendable {
  private let queue = DispatchQueue(label: "cn.tboxos.capture.mic-test")
  private var device: MicrophoneInput?
  private let converter = MovieAudioConverter()
  private var last = 0.0

  func start(id: String, update: @escaping @MainActor (Float, String?) -> Void) {
    queue.async { [self] in
      let input = MicrophoneInput(id: id, queue: queue, received: { [weak self] sample, time in
        guard let self, time - self.last > 0.075 else { return }
        self.last = time
        let peak = (try? self.converter.samples(sample).reduce(Float.zero) { max($0, abs($1)) }) ?? 0
        DispatchQueue.main.async { update(min(1, peak), nil) }
      }, failure: { reason in DispatchQueue.main.async { update(0, reason) } })
      do {
        try input.start()
        device = input
      } catch {
        input.stop()
        let message = (error as? CaptureFailure)?.message ?? "无法使用麦克风，请检查设备或更换输入。"
        DispatchQueue.main.async { update(0, message) }
      }
    }
  }

  func stop() {
    queue.async { [self] in device?.stop(); device = nil }
  }
}
