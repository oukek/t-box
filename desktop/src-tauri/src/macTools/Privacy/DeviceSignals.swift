import AVFoundation
import CoreAudio
import Foundation

enum MacPrivacyKind: String, CaseIterable, Identifiable {
  case camera, microphone, audio, screen, automation
  var id: String { rawValue }
  var title: String {
    switch self {
    case .camera: return "摄像头"
    case .microphone: return "音频输入"
    case .audio: return "系统音频捕获"
    case .screen: return "截图与录屏"
    case .automation: return "自动化权限请求"
    }
  }
  var symbol: String {
    switch self {
    case .camera: return "video"
    case .microphone: return "mic"
    case .audio: return "waveform"
    case .screen: return "rectangle.dashed"
    case .automation: return "command"
    }
  }
  var supported: Bool {
    switch self {
    case .screen: if #available(macOS 15, *) { return true }; return false
    case .audio: if #available(macOS 14.2, *) { return true }; return false
    default: return true
    }
  }
  var detail: String {
    switch self {
    case .camera: return "其他应用使用摄像头时提醒。系统可能不提供应用名称。"
    case .microphone: return "设备输入状态可能包含虚拟麦克风。"
    case .audio: return supported ? "检测系统公开的音频捕获通道，无法确认是否保存了录音。" : "需要 macOS 14.2 或更高版本"
    case .screen: return supported ? "根据系统可见的截屏和录屏信号提醒，可能遗漏短时操作。" : "需要 macOS 15 或更高版本"
    case .automation: return "仅提示系统报告的自动化权限请求，无法判断操作是否成功。"
    }
  }

  @MainActor var pane: MacSettings.Pane {
    switch self {
    case .camera: return .camera
    case .microphone: return .microphone
    case .screen, .audio: return .screen
    case .automation: return .automation
    }
  }
}

struct MacDeviceSignal: Hashable {
  enum Phase: String { case started = "开始", ended = "结束", still = "截屏", requested = "请求" }
  let kind: MacPrivacyKind
  var pid: pid_t?
  var bundle: String?
  var phase = Phase.started
}

struct MacDeviceSample {
  var active = Set<MacDeviceSignal>()
  var unavailable = Set<MacPrivacyKind>()
}

/// Query status properties only. No capture input, session, recording, or
/// audio tap is created, and no capture permission is requested.
enum MacDeviceSignals {
  private static let system = AudioObjectID(kAudioObjectSystemObject)

  private static func values(_ selector: AudioObjectPropertySelector, of object: AudioObjectID = system,
                             scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> [UInt32]? {
    var property = AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: 0)
    var bytes: UInt32 = 0
    guard AudioObjectHasProperty(object, &property),
      AudioObjectGetPropertyDataSize(object, &property, 0, nil, &bytes) == noErr,
      bytes % 4 == 0, bytes < 1 << 20 else { return nil }
    if bytes == 0 { return [] }
    let capacity = bytes
    var result = Array(repeating: UInt32(0), count: Int(bytes) / 4)
    let answer = result.withUnsafeMutableBytes { buffer in
      AudioObjectGetPropertyData(object, &property, 0, nil, &bytes, buffer.baseAddress!)
    }
    guard answer == noErr, bytes <= capacity else { return nil }
    return Array(result.prefix(Int(bytes) / 4))
  }

  private static func microphones() -> Set<MacDeviceSignal>? {
    var inputs = Set<MacDeviceSignal>()
    if #available(macOS 14.2, *), let processes = values(kAudioHardwarePropertyProcessObjectList) {
      for process in processes where values(kAudioProcessPropertyIsRunningInput, of: process)?.first == 1 {
        let pid = values(kAudioProcessPropertyPID, of: process)?.first.flatMap { pid_t(exactly: $0) }
        inputs.insert(.init(kind: .microphone, pid: pid))
      }
      return inputs
    }
    guard let devices = values(kAudioHardwarePropertyDevices) else { return nil }
    for device in devices {
      guard values(kAudioDevicePropertyStreams, of: device, scope: kAudioObjectPropertyScopeInput)?.isEmpty == false,
        values(kAudioDevicePropertyDeviceIsRunningSomewhere, of: device)?.first == 1 else { continue }
      // Older systems cannot reliably separate input from output on a
      // full-duplex device. Do not report playback as microphone use.
      guard values(kAudioDevicePropertyStreams, of: device, scope: kAudioObjectPropertyScopeOutput)?.isEmpty == true else {
        return nil
      }
      inputs.insert(.init(kind: .microphone))
    }
    return inputs
  }

  static func read(_ enabled: Set<MacPrivacyKind>) -> MacDeviceSample {
    var result = MacDeviceSample()
    if enabled.contains(.camera) {
      let types: [AVCaptureDevice.DeviceType]
      if #available(macOS 14, *) { types = [.builtInWideAngleCamera, .external, .continuityCamera] }
      else { types = [.builtInWideAngleCamera, .externalUnknown] }
      let devices = AVCaptureDevice.DiscoverySession(deviceTypes: types, mediaType: .video, position: .unspecified).devices
      if devices.isEmpty { result.unavailable.insert(.camera) }
      if devices.contains(where: \.isInUseByAnotherApplication) { result.active.insert(.init(kind: .camera)) }
    }
    if enabled.contains(.microphone) {
      if let inputs = microphones() { result.active.formUnion(inputs) }
      else { result.unavailable.insert(.microphone) }
    }
    if enabled.contains(.audio) {
      if #available(macOS 14.2, *), let taps = values(kAudioHardwarePropertyTapList) {
        if !taps.isEmpty { result.active.insert(.init(kind: .audio)) }
      } else { result.unavailable.insert(.audio) }
    }
    return result
  }
}

