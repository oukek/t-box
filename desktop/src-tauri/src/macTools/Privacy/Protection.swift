import AppKit

struct MacPrivacyEvent: Identifiable {
  let id = UUID()
  let date: Date
  let kind: MacPrivacyKind
  let phase: MacDeviceSignal.Phase
  let name: String
  let bundle: String?
  let source: MacAppUsage?
  var decision = ""
  var rule: String? { bundle.map { kind.rawValue + ":" + $0 } }
  var title: String {
    if phase == .requested { return kind.title }
    if phase == .still { return "检测到截屏" }
    return (kind == .screen ? "录屏" : kind.title) + phase.rawValue
  }
}

@MainActor
final class MacProtection: ObservableObject {
  @Published private(set) var enabled = Set<MacPrivacyKind>()
  @Published private(set) var muted = Set<String>()
  @Published private(set) var events = [MacPrivacyEvent]()
  @Published private(set) var missing = Set<MacPrivacyKind>()
  var alert: ((MacPrivacyEvent) -> Void)?
  private var preferences: MacPreferences?
  private var active = Set<MacDeviceSignal>()
  private var remembered = [MacDeviceSignal: MacPrivacyEvent]()
  private var timer: Timer?
  private var sampler: Task<Void, Never>?
  private let stream: MacPrivacyFeed
  private let status: @Sendable (Set<MacPrivacyKind>) -> MacDeviceSample
  private var revision = UUID()
  private let devices: Set<MacPrivacyKind> = [.camera, .microphone, .audio]
  private let logs: Set<MacPrivacyKind> = [.screen, .automation]

  init(stream: MacPrivacyFeed? = nil,
       status: @escaping @Sendable (Set<MacPrivacyKind>) -> MacDeviceSample = { MacDeviceSignals.read($0) }) {
    self.stream = stream ?? MacPrivacyStream()
    self.status = status
  }

  deinit { timer?.invalidate(); sampler?.cancel() }
  var listening: Bool { timer != nil }

  func configure(_ preferences: MacPreferences?) {
    stop()
    self.preferences = preferences
    enabled = Set((preferences?.strings("privacy.enabled") ?? []).compactMap(MacPrivacyKind.init(rawValue:)).filter(\.supported))
    muted = Set(preferences?.strings("privacy.muted") ?? [])
    events = []
    resume()
  }

  func save(_ selection: Set<MacPrivacyKind>) {
    guard let preferences else { return }
    let new = selection.filter(\.supported)
    guard enabled != new else { return }
    stop()
    enabled = new
    preferences.set("privacy.enabled", enabled.map(\.rawValue))
    resume()
  }

  func recheck() { stop(); resume() }

  func stop() {
    timer?.invalidate()
    timer = nil
    revision = UUID()
    sampler?.cancel()
    sampler = nil
    stream.stop()
    missing = []
    active = []
    remembered = [:]
  }

  private func resume() {
    guard preferences != nil, !enabled.isEmpty else { return }
    if !enabled.isDisjoint(with: devices) {
      let timer = Timer(timeInterval: 2, repeats: true) { [weak self] _ in
        MainActor.assumeIsolated { self?.sample() }
      }
      timer.tolerance = 0.3
      RunLoop.main.add(timer, forMode: .common)
      self.timer = timer
      sample()
    }
    let check = revision
    stream.listen(enabled, event: { [weak self] signal in
      guard let self, self.revision == check else { return }
      self.receive(signal)
    }, unavailable: { [weak self] in
      guard let self, self.revision == check else { return }
      self.missing.formUnion(self.enabled.intersection(self.logs))
    })
  }

  private func sample() {
    guard sampler == nil else { return }
    let check = revision
    let requested = enabled.intersection(devices)
    // A device session may last only a few seconds. Background QoS can be
    // deferred indefinitely during a build. Keep just one utility read in flight.
    sampler = Task.detached(priority: .utility) { [weak self, status] in
      let reading = status(requested)
      if !Task.isCancelled { await self?.receive(reading, session: check) }
    }
  }

  private func receive(_ reading: MacDeviceSample, session: UUID) {
    guard session == revision else { return }
    sampler = nil
    let failures = missing.subtracting(devices).union(reading.unavailable)
    if missing != failures { missing = failures }
    // A missing reading is not evidence that a session ended.
    let next = reading.active.union(active.filter { failures.contains($0.kind) })
    for signal in active.subtracting(next) {
      var ended = signal
      ended.phase = .ended
      receive(ended, original: remembered.removeValue(forKey: signal))
    }
    for signal in next.subtracting(active) { remembered[signal] = receive(signal) }
    active = next
  }

  @discardableResult
  func receive(_ signal: MacDeviceSignal, original: MacPrivacyEvent? = nil, now: Date = Date()) -> MacPrivacyEvent? {
    guard enabled.contains(signal.kind) else { return nil }
    let source: MacAppUsage? = signal.pid.flatMap { pid in
      guard pid > 1, let record = MacProcessInfo.bsd(pid), let app = MacAppUsage.applications()[pid] else { return nil }
      return .init(process: .init(pid: pid, parent: pid_t(record.pbi_ppid), start: record.pbi_start_tvsec,
        name: app.name, bytes: 0), app: app, children: [], bytes: 0)
    }
    let bundle = original?.bundle ?? signal.bundle ?? source?.app?.bundle
    let name = original?.name ?? source?.name ?? bundle ?? "系统未提供来源"
    var entry = MacPrivacyEvent(date: now, kind: signal.kind, phase: signal.phase, name: name,
      bundle: bundle, source: signal.phase == .ended ? nil : source)
    if logs.contains(signal.kind), events.prefix(12).contains(where: {
      $0.kind == entry.kind && $0.phase == entry.phase && $0.name == name && abs(now.timeIntervalSince($0.date)) < 2
    }) { return nil }
    let silent = entry.rule.map(muted.contains) == true
    if silent { entry.decision = "已静音" }
    events.insert(entry, at: 0)
    if events.count > 100 { events.removeLast(events.count - 100) }
    if !silent && signal.phase != .ended { alert?(entry) }
    return entry
  }

  func mark(_ id: UUID, _ decision: String) {
    if let i = events.firstIndex(where: { $0.id == id }) { events[i].decision = decision }
  }

  func silence(_ entry: MacPrivacyEvent) {
    guard let rule = entry.rule, events.contains(where: { $0.id == entry.id }) else { return }
    muted.insert(rule)
    preferences?.set("privacy.muted", Array(muted))
    mark(entry.id, "已静音")
  }

  func restore(_ rule: String) {
    muted.remove(rule)
    preferences?.set("privacy.muted", Array(muted))
  }

  func clear() { events = [] }
}

