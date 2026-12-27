import CoreAudio
import Foundation

/// Optional, read-only. macOS owns the volume keys and its HUD. No event tap or input permission.
@available(macOS 12, *)
@MainActor
final class IslandVolume {
  struct Reading: Equatable {
    let percent: Int?
    let muted: Bool
    var label: String { muted ? "已静音" : percent.map { "音量 \($0)%" } ?? "已取消静音" }
  }
  private struct Registration {
    var device: AudioObjectID
    var address: AudioObjectPropertyAddress
    var listener: AudioObjectPropertyListenerBlock
  }
  private var registrations: [Registration] = []
  private var last: Reading?
  private var current = AudioDeviceID(0)
  private var enabled = false
  var onChange: ((Reading) -> Void)?

  func listen(_ active: Bool) {
    guard active != enabled else { return }
    enabled = active
    configure()
  }
  private func configure() {
    for var entry in registrations {
      AudioObjectRemovePropertyListenerBlock(entry.device, &entry.address, .main, entry.listener)
    }
    registrations.removeAll()
    last = nil
    guard enabled else { return }
    let system = AudioObjectID(kAudioObjectSystemObject)
    var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultOutputDevice,
      mScope: kAudioObjectPropertyScopeGlobal, mElement: 0)
    add(system, address)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    guard AudioObjectGetPropertyData(system, &address, 0, nil, &size, &current) == noErr, current != 0 else { return }
    for selector in [kAudioDevicePropertyVolumeScalar, kAudioDevicePropertyMute] {
      add(current, .init(mSelector: selector, mScope: kAudioDevicePropertyScopeOutput, mElement: 0))
    }
    last = read()
  }
  private func add(_ device: AudioObjectID, _ address: AudioObjectPropertyAddress) {
    var path = address
    guard AudioObjectHasProperty(device, &path) else { return }
    let callback: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
      Task { @MainActor [weak self] in
        guard let self, self.enabled else { return }
        if device == AudioObjectID(kAudioObjectSystemObject) { self.configure(); return }
        guard self.current == device, let next = self.read(), next != self.last else { return }
        self.last = next
        self.onChange?(next)
      }
    }
    if AudioObjectAddPropertyListenerBlock(device, &path, .main, callback) == noErr {
      registrations.append(.init(device: device, address: path, listener: callback))
    }
  }

  private func read() -> Reading? {
    var path = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyVolumeScalar, mScope: kAudioDevicePropertyScopeOutput, mElement: 0)
    var volume = Float32(0)
    var size = UInt32(MemoryLayout<Float32>.size)
    let hasVolume = AudioObjectGetPropertyData(current, &path, 0, nil, &size, &volume) == noErr && volume.isFinite
    var mute = UInt32(0)
    size = UInt32(MemoryLayout<UInt32>.size)
    path.mSelector = kAudioDevicePropertyMute
    let hasMute = AudioObjectGetPropertyData(current, &path, 0, nil, &size, &mute) == noErr
    guard hasVolume || hasMute else { return nil }
    return Reading(percent: hasVolume ? Int((min(1, max(0, volume)) * 100).rounded()) : nil, muted: hasMute && mute != 0)
  }
}

@available(macOS 12, *)
extension IslandVolume {
  static func adjust(_ delta: Float32) -> Bool {
    var device = AudioObjectID(0)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    var path = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultOutputDevice,
      mScope: kAudioObjectPropertyScopeGlobal, mElement: 0)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &path, 0, nil, &size, &device) == noErr else { return false }
    path = .init(mSelector: kAudioDevicePropertyVolumeScalar, mScope: kAudioDevicePropertyScopeOutput, mElement: 0)
    var level: Float32 = 0
    size = UInt32(MemoryLayout<Float32>.size)
    guard AudioObjectGetPropertyData(device, &path, 0, nil, &size, &level) == noErr else { return false }
    level = min(1, max(0, level + delta))
    return AudioObjectSetPropertyData(device, &path, 0, nil, size, &level) == noErr
  }
}
