import AVFoundation

// Exercise the buffer formats handed to the recorder, including the paths which
// a pre-mixed Float array cannot cover. Never opens a real audio input.
private func captureAudioPacket(_ format: AVAudioFormat, packet: Int) throws -> CMSampleBuffer {
  let rate = Int(format.sampleRate)
  let frames = rate / 50
  let input = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames))!
  input.frameLength = AVAudioFrameCount(frames)
  let channels = Int(format.channelCount)
  for channel in 0..<channels {
    let hz = channel == 0 ? 440.0 : 880.0
    for index in 0..<frames {
      let sample = 0.4 * sin(2 * .pi * hz * Double(packet * frames + index) / Double(rate))
      let plane = format.isInterleaved ? 0 : channel
      let position = format.isInterleaved ? index * channels + channel : index
      if let dest = input.int16ChannelData { dest[plane][position] = Int16(sample * 32_767) }
      else { input.floatChannelData![plane][position] = Float(sample) }
    }
  }
  let timeScale = CMTimeScale(rate)
  var time = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: timeScale),
    presentationTimeStamp: CMTime(value: Int64(packet * frames), timescale: timeScale), decodeTimeStamp: .invalid)
  var buffer: CMSampleBuffer?
  let create = CMSampleBufferCreate(allocator: kCFAllocatorDefault, dataBuffer: nil, dataReady: false,
    makeDataReadyCallback: nil, refcon: nil, formatDescription: format.formatDescription,
    sampleCount: frames, sampleTimingEntryCount: 1, sampleTimingArray: &time, sampleSizeEntryCount: 0,
    sampleSizeArray: nil, sampleBufferOut: &buffer)
  guard create == noErr, let buffer else { throw CaptureFailure("无法创建测试音频 \(create)") }
  let copy = CMSampleBufferSetDataBufferFromAudioBufferList(buffer, blockBufferAllocator: kCFAllocatorDefault,
    blockBufferMemoryAllocator: kCFAllocatorDefault, flags: 0, bufferList: input.audioBufferList)
  guard copy == noErr, CMSampleBufferSetDataReady(buffer) == noErr else { throw CaptureFailure("测试音频格式错误 \(copy)") }
  return buffer
}

func checkAudioConversion() throws {
  let converter = MovieAudioConverter()
  for (rate, channels, type, interleaved) in [
    (44_100, 1, AVAudioCommonFormat.pcmFormatInt16, true),
    (48_000, 2, .pcmFormatInt16, true),
    (48_000, 2, .pcmFormatFloat32, false),
    (44_100, 2, .pcmFormatFloat32, false),
    (16_000, 1, .pcmFormatFloat32, false),
  ] {
    let input = AVAudioFormat(commonFormat: type, sampleRate: Double(rate),
                              channels: AVAudioChannelCount(channels), interleaved: interleaved)!
    var audio = [Float]()
    for index in 0..<50 {
      let packet = try captureAudioPacket(input, packet: index)
      audio += try converter.samples(packet)
    }
    let frames = audio.count / 2
    guard abs(frames - 48_000) <= 150 else { throw CaptureFailure("采样转换长度异常 \(frames)") }
    for channel in 0..<2 {
      let hz = channels == 1 || channel == 0 ? 440.0 : 880.0
      var sinSum = 0.0, cosSum = 0.0
      for i in 0..<frames {
        let x = Double(audio[i * 2 + channel])
        let phase = Double(i) * 2 * .pi * hz / 48_000.0
        sinSum += x * sin(phase)
        cosSum += x * cos(phase)
      }
      let amplitude = hypot(sinSum, cosSum) * 2 / Double(frames)
      guard amplitude > 0.25 && amplitude < 0.48 else { throw CaptureFailure("声道 \(channel) 频率或振幅错误 \(amplitude)") }
    }
    print("audio ·", rate, "Hz", channels, "ch", interleaved ? "S16" : "planar float", "→", frames, "stereo frames")
  }
}

@available(macOS 12.3, *)
@MainActor
func checkMicrophoneAccess() async throws {
  var status = AVAuthorizationStatus.notDetermined
  var answer: (() -> Void)?
  var requests = 0
  var shown = [Bool]()
  var devices = [MicrophoneInput.Source(id: "one", name: "测试设备")]
  let access = MicrophoneAccess(status: { status }, request: { callback in
    requests += 1
    answer = callback
  }, sources: { devices })
  let setup = RecordingSetup(access: access)
  var confirmed = [MovieOptions]()
  setup.permissionPrompt = { shown.append($0) }
  setup.start = { confirmed.append($0) }
  precondition(!setup.options.microphone && requests == 0)
  setup.toggleMicrophone()
  setup.confirm()
  precondition(setup.requesting && confirmed.isEmpty && requests == 1 && shown == [true])
  status = .denied
  answer?()
  try await Task.sleep(nanoseconds: 40_000_000)
  precondition(shown == [true, false] && setup.needsPermission && !setup.requesting)
  setup.confirm()
  setup.checkPermission()
  precondition(requests == 1 && !setup.warning.isEmpty && confirmed.isEmpty)
  status = .authorized
  setup.checkPermission()
  precondition(!setup.needsPermission && setup.warning.isEmpty && setup.sources == devices)
  setup.chooseMic("one")
  devices = [.init(id: "two", name: "另一设备")]
  setup.confirm()
  precondition(!setup.warning.isEmpty && setup.options.device == "one" && confirmed.isEmpty)
  setup.chooseMic("two")
  status = .restricted
  setup.confirm()
  precondition(setup.needsPermission && setup.sources.isEmpty && confirmed.isEmpty)
  setup.toggleMicrophone()
  setup.confirm()
  setup.confirm()
  precondition(confirmed.count == 1 && !confirmed[0].microphone)
  setup.invalidate()
  status = .notDetermined
  let stale = RecordingSetup(access: access)
  stale.toggleMicrophone()
  stale.invalidate()
  status = .authorized
  answer?()
  try await Task.sleep(nanoseconds: 40_000_000)
  precondition(stale.sources.isEmpty)
  print("microphone · simulated prompt, denial, recheck, disconnection, revocation, explicit fallback and stale callback passed")
}
