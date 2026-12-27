import Foundation
import Combine

/// Slow sources never block CPU, traffic counters or the startup volume.
/// The launcher and the tools window share these jobs. Closing the last
/// consumer also cancels nettop when AppKit keeps a hosting view alive.
@MainActor
final class MacLiveDetails: ObservableObject {
  struct Hardware {
    let battery: MacHardware.Battery?
    let volumes: [(String, MacCapacity)]

    static func read() -> Self {
      let keys: Set<URLResourceKey> = [.volumeNameKey, .volumeIsLocalKey]
      let links = FileManager.default.mountedVolumeURLs(includingResourceValuesForKeys: Array(keys),
                                                      options: [.skipHiddenVolumes]) ?? []
      return .init(battery: MacHardware.battery(), volumes: links.compactMap { url in
        guard let props = try? url.resourceValues(forKeys: keys), props.volumeIsLocal == true,
              let space = MacCapacity.disk(at: url) else { return nil }
        return (props.volumeName ?? url.lastPathComponent, space)
      })
    }
  }

  enum Network {
    case waiting, rows([MacNetworkApp]), unavailable
  }

  @Published private(set) var hardware: Hardware?
  @Published private(set) var traffic = Network.waiting
  private var needsHardware = false
  private var hardwareJob: Task<Void, Never>?
  private var trafficJob: Task<Void, Never>?

  deinit {
    hardwareJob?.cancel()
    trafficJob?.cancel()
  }

  func observe(hardware: Bool, network: Bool) {
    if needsHardware != hardware {
      needsHardware = hardware
      if !hardware {
        hardwareJob?.cancel()
        hardwareJob = nil
        self.hardware = nil
      }
    }
    guard network != (trafficJob != nil) else { return }
    if !network {
      trafficJob?.cancel()
      trafficJob = nil
      traffic = .waiting
      return
    }
    trafficJob = Task { [weak self] in
      while !Task.isCancelled {
        do {
          let rows = try await MacNetworkApp.sample()
          guard !Task.isCancelled else { return }
          self?.traffic = .rows(rows)
          // Each invocation already spans a one-second counter interval.
          try await Task.sleep(nanoseconds: 100_000_000)
        } catch {
          guard !Task.isCancelled else { return }
          self?.traffic = .unavailable
          try? await Task.sleep(nanoseconds: 5_000_000_000)
        }
      }
    }
  }

  func sampleHardware() {
    guard needsHardware, hardwareJob == nil else { return }
    hardwareJob = Task { [weak self] in
      let result = await Task.detached(priority: .utility) { Hardware.read() }.value
      guard !Task.isCancelled else { return }
      self?.hardware = result
      self?.hardwareJob = nil
    }
  }
}
