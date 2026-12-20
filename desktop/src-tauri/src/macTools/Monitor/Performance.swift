import AppKit
import Combine

struct MacSnapshot {
  var cpu: Double?
  var gpu: Double?
  var memory: MacMemory?
  var disk: MacCapacity?
  var sensors = MacSensors.Reading()
  var traffic: MacTraffic?
  var history: [MacTraffic] = []
  var apps: [MacAppUsage] = []
  var processesRead = false
}

enum MacGauge: String, CaseIterable, Codable {
  case network, download, upload, memory, cpu, gpu, disk, available, temperature, fan
  var display: (String, String) {
    switch self {
    case .network: return ("实时网速", "↓1.2M ↑32K")
    case .download: return ("下载速度", "↓1.2M")
    case .upload: return ("上传速度", "↑32K")
    case .memory: return ("内存占用", "内存 58%")
    case .cpu: return ("CPU 占用", "CPU 14%")
    case .gpu: return ("GPU 占用", "GPU 8%")
    case .disk: return ("磁盘占用", "磁盘 43%")
    case .available: return ("可用空间", "余 126G")
    case .temperature: return ("CPU 温度", "51°C")
    case .fan: return ("风扇转速", "1620rpm")
    }
  }

  func text(_ snapshot: MacSnapshot) -> String {
    switch self {
    case .network: return MacGauge.download.text(snapshot) + " " + MacGauge.upload.text(snapshot)
    case .download: return "↓" + (snapshot.traffic?.rate(true, compact: true) ?? "—")
    case .upload: return "↑" + (snapshot.traffic?.rate(false, compact: true) ?? "—")
    case .memory: return "内存 " + MacUnits.percent(snapshot.memory?.ram.percent)
    case .cpu: return "CPU " + MacUnits.percent(snapshot.cpu)
    case .gpu: return "GPU " + MacUnits.percent(snapshot.gpu)
    case .disk: return "磁盘 " + MacUnits.percent(snapshot.disk?.percent)
    case .available: return "余 " + (snapshot.disk.map { MacUnits.size($0.free, compact: true) } ?? "—")
    case .temperature: return (snapshot.sensors.cpu.map { "\(Int($0.rounded()))" } ?? "—") + "°C"
    case .fan: return snapshot.sensors.fanless ? "无风扇" : (snapshot.sensors.fans.max().map(String.init) ?? "—") + "rpm"
    }
  }
}

protocol MacSampling: AnyObject, Sendable {
  func reset()
  func read(_ metrics: Set<MacGauge>, processOwners: [pid_t: MacAppUsage.App]?, includeApps: Bool) -> MacSnapshot
}

/// State is confined to the sampling queue, including the SMC connection.
private final class MacSampler: MacSampling, @unchecked Sendable {
  private var previousCPU: MacCPUTicks?
  private var previousTraffic: MacNetworkCounters?
  private let sensors = MacSensors()
  private var lastSensors: TimeInterval = -.infinity
  private var lastDisk: TimeInterval = -.infinity
  private var value = MacSnapshot()

  func reset() {
    previousCPU = nil
    previousTraffic = nil
    lastSensors = -.infinity
    lastDisk = -.infinity
    sensors.close()
    value = MacSnapshot()
  }

  func read(_ metrics: Set<MacGauge>, processOwners: [pid_t: MacAppUsage.App]?, includeApps: Bool) -> MacSnapshot {
    let now = ProcessInfo.processInfo.systemUptime
    if metrics.contains(.cpu) {
      let next = MacCPUTicks.read()
      value.cpu = previousCPU.flatMap { old in next?.usage(since: old) }
      previousCPU = next
    } else { previousCPU = nil; value.cpu = nil }
    if metrics.contains(.memory) { value.memory = MacMemory.read() }
    if metrics.contains(.gpu) { value.gpu = MacHardware.gpuLoad() }
    if metrics.contains(.disk) || metrics.contains(.available) {
      if now - lastDisk > 4 { value.disk = MacCapacity.disk(); lastDisk = now }
    }
    if !metrics.isDisjoint(with: [.network, .upload, .download]) {
      let next = MacNetworkCounters.read()
      value.traffic = previousTraffic.flatMap { old in next?.rate(since: old) }
      previousTraffic = next
      if let traffic = value.traffic {
        value.history.append(traffic)
        if value.history.count > 60 { value.history.removeFirst(value.history.count - 60) }
      }
    } else {
      previousTraffic = nil
      value.history = []
      value.traffic = nil
    }
    if metrics.contains(.temperature) || metrics.contains(.fan) {
      if now - lastSensors > 3 { value.sensors = sensors.sample(); lastSensors = now }
    } else if lastSensors.isFinite {
      sensors.close()
      lastSensors = -.infinity
    }
    if let processOwners {
      value.apps = MacAppUsage.group(MacProcessInfo.sample(), apps: processOwners)
      value.processesRead = true
    } else if !includeApps {
      value.apps = []
      value.processesRead = false
    }
    return value
  }
}

@MainActor
final class MacPerformance: ObservableObject {
  struct Demand: Equatable {
    var gauges: Set<MacGauge>
    var apps = false
    static let panel = Self(gauges: Set(MacGauge.allCases), apps: true)

    static func forTool(_ tool: MacTool?) -> Self? {
      switch tool {
      case .monitor: return .panel
      case .network: return .init(gauges: [.network])
      case .hardware: return .init(gauges: [.temperature, .fan])
      case .space: return .init(gauges: [.disk])
      default: return nil
      }
    }
  }

  @Published private(set) var snapshot = MacSnapshot()
  @Published private(set) var releasing = false
  @Published private(set) var message = ""
  @Published private(set) var readyAt = Date.distantPast
  var trimLocal: (() -> Void)?
  private let queue = DispatchQueue(label: "cn.tboxos.mac.performance", qos: .utility)
  private let sampler: MacSampling
  private let reclaim: MacReclaim.Operation
  private var subscribers = [UUID: Demand]()
  private var timer: Timer?
  private var revision: UInt = 0
  private var collecting = false
  private var suspended = false
  private var lastApps: TimeInterval = -.infinity
  private var releaseJob: Task<Void, Never>?
  private var clearMessage: Task<Void, Never>?
  private var session = UUID()
  var active: Bool { timer != nil }
  var needsProcesses: Bool { subscribers.values.contains(where: \.apps) }

  init(sampler: MacSampling? = nil, reclaim: MacReclaim.Operation = .init()) {
    self.sampler = sampler ?? MacSampler()
    self.reclaim = reclaim
    let nc = NSWorkspace.shared.notificationCenter
    nc.addObserver(self, selector: #selector(sleep), name: NSWorkspace.willSleepNotification, object: nil)
    nc.addObserver(self, selector: #selector(wake), name: NSWorkspace.didWakeNotification, object: nil)
  }

  deinit {
    timer?.invalidate()
    releaseJob?.cancel()
    clearMessage?.cancel()
  }

  func reset() {
    session = UUID()
    releaseJob?.cancel()
    releaseJob = nil
    clearMessage?.cancel()
    subscribers = [:]
    updateTimer()
    releasing = false
    message = ""
  }

  @objc private func sleep() {
    suspended = true
    releaseJob?.cancel()
    updateTimer()
  }

  @objc private func wake() {
    suspended = false
    updateTimer()
  }

  func listen(_ id: UUID, _ demand: Demand?) {
    guard subscribers[id] != demand else { return }
    subscribers[id] = demand
    updateTimer()
  }

  private func updateTimer() {
    revision &+= 1
    lastApps = -.infinity
    if suspended || subscribers.isEmpty {
      timer?.invalidate()
      timer = nil
      snapshot = MacSnapshot()
      queue.async { [sampler] in sampler.reset() }
      return
    }
    if !needsProcesses, snapshot.processesRead {
      snapshot.apps = []
      snapshot.processesRead = false
    }
    if timer == nil {
      let next = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
        MainActor.assumeIsolated { self?.sample() }
      }
      next.tolerance = 0.12
      RunLoop.main.add(next, forMode: .common)
      timer = next
    }
    sample()
  }

  func sample(force: Bool = false) {
    guard active, !collecting else { return }
    let ticket = revision
    let metrics = Set(subscribers.values.flatMap(\.gauges))
    let include = needsProcesses
    let now = ProcessInfo.processInfo.systemUptime
    let owners = include && (force || now - lastApps >= 2.5) ? MacAppUsage.applications() : nil
    if owners != nil { lastApps = now }
    collecting = true
    queue.async { [weak self, sampler] in
      let data = sampler.read(metrics, processOwners: owners, includeApps: include)
      DispatchQueue.main.async {
        guard let self else { return }
        self.collecting = false
        if self.revision == ticket { self.snapshot = data }
        else { self.sample() }
      }
    }
  }

  func notify(_ text: String) {
    message = text
    clearMessage?.cancel()
    clearMessage = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 6_000_000_000)
      if !Task.isCancelled { self?.message = "" }
    }
  }

  func releaseMemory() {
    guard !releasing, readyAt <= Date() else { return }
    let before = reclaim.read()
    let owner = session
    readyAt = Date().addingTimeInterval(MacReclaim.cooldown)
    releasing = true
    message = ""
    trimLocal?()
    releaseJob = Task.detached(priority: .utility) { [weak self, reclaim] in
      guard let before else {
        MacReclaim.trimAllocator()
        await self?.finish(owner, result: nil)
        return
      }
      let reply = MacReclaim.run(before: before, maximum: reclaim.maximum, read: reclaim.read)
      try? await Task.sleep(nanoseconds: 1_000_000_000)
      let result = reclaim.read().map {
        MacReclaim.Result(before: before, after: $0, interrupted: reply.stopped, requested: reply.touched)
      }
      await self?.finish(owner, result: result)
    }
  }

  private func finish(_ owner: UUID, result: MacReclaim.Result?) {
    guard owner == session else { return }
    releaseJob = nil
    releasing = false
    notify(result?.label ?? "已请求回收方舟缓存，暂时无法读取整机内存变化")
    sample(force: true)
  }
}

