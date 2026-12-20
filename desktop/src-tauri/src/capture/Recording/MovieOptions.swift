import AVFoundation
import VideoToolbox

struct MovieOptions {
  enum Codec: String, CaseIterable { case hevc = "HEVC", h264 = "H.264" }
  var system = false
  var microphone = false
  var device = ""
  var systemGain: Float = 1
  var micGain: Float = 1
  var fps = 30
  var delay = 3
  var codec: Codec = .h264

  static var supportsSystem: Bool {
    if #available(macOS 13, *) { return true }
    return false
  }
  static let hardwareHEVC: Bool = {
    var list: CFArray?
    guard VTCopyVideoEncoderList(nil, &list) == noErr,
          let entries = list as? [[CFString: Any]] else { return false }
    return entries.contains { encoder in
      (encoder[kVTVideoEncoderList_CodecType] as? NSNumber)?.uint32Value == kCMVideoCodecType_HEVC &&
      (encoder[kVTVideoEncoderList_IsHardwareAccelerated] as? Bool == true)
    }
  }()
  static func defaults() -> MovieOptions {
    MovieOptions(system: supportsSystem, codec: hardwareHEVC ? .hevc : .h264)
  }
  var audio: Bool { system || microphone }
  var type: AVVideoCodecType { codec == .hevc ? .hevc : .h264 }

  func targetRate(_ size: CGSize) -> Int {
    // Average target, variable per frame. A static UI needs far fewer bits than scrolling.
    let base = Double(size.width * size.height) * (codec == .hevc ? 2.6 : 3.8)
    let factor = fps == 60 ? 1.55 : 1.0
    return max(650_000, min(120_000_000, Int((base * factor).rounded())))
  }
  func megabytes(_ size: CGSize) -> Int { ((targetRate(size) + (audio ? 160_000 : 0)) * 60) / 8_000_000 }

  func videoSettings(width: Int, height: Int) -> [String: Any] {
    [
      AVVideoCodecKey: type, AVVideoWidthKey: width, AVVideoHeightKey: height,
      AVVideoEncoderSpecificationKey: [kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder as String: true],
      AVVideoCompressionPropertiesKey: [
        AVVideoAverageBitRateKey: targetRate(CGSize(width: width, height: height)),
        AVVideoExpectedSourceFrameRateKey: fps, AVVideoMaxKeyFrameIntervalKey: fps * 2,
        AVVideoMaxKeyFrameIntervalDurationKey: 2.0, AVVideoAllowFrameReorderingKey: false,
      ],
      AVVideoColorPropertiesKey: [
        AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
        AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
        AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
      ],
    ]
  }
}

struct MovieClock {
  private(set) var origin: Double?
  private(set) var pauseTime: Double?
  private(set) var skipped = 0.0
  private var lastResume = -Double.greatestFiniteMagnitude
  var paused: Bool { pauseTime != nil }

  mutating func start(_ time: Double) {
    guard time.isFinite, !paused, origin == nil else { return }
    origin = time
  }
  mutating func pause(_ time: Double) {
    if !paused { pauseTime = time }
  }
  mutating func resume(_ time: Double) {
    guard let pauseTime else { return }
    if origin != nil { skipped += max(0, time - pauseTime) }
    lastResume = time
    self.pauseTime = nil
  }
  func offset(_ time: Double) -> Double? {
    guard time.isFinite, let origin, time >= lastResume, !paused else { return nil }
    return time - origin - skipped
  }
  func elapsed(_ now: Double) -> Double {
    guard let origin else { return 0 }
    return max(0, (pauseTime ?? now) - origin - skipped)
  }
  static var now: Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds }
}
