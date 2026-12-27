import AppKit
import Darwin
import QuartzCore

private final class CountingSampler: MacSampling, @unchecked Sendable {
  private let inner = MacSampler()
  private let lock = NSLock()
  private var counts = (reads: 0, processes: 0)
  func reset() { inner.reset() }
  func read(_ metrics: Set<MacGauge>, processOwners: [pid_t: MacAppUsage.App]?, includeApps: Bool) -> MacSnapshot {
    lock.lock()
    counts.reads += 1
    if processOwners != nil { counts.processes += 1 }
    lock.unlock()
    return inner.read(metrics, processOwners: processOwners, includeApps: includeApps)
  }
  func value() -> (reads: Int, processes: Int) {
    lock.lock()
    defer { lock.unlock() }
    return counts
  }
}

private struct IslandSample {
  let uptime: Double
  let cpu: Double
  let memory: Double
  let wakeups: UInt64
  init() {
    uptime = ProcessInfo.processInfo.systemUptime
    var usage = rusage()
    precondition(getrusage(RUSAGE_SELF, &usage) == 0)
    cpu = Double(usage.ru_utime.tv_sec + usage.ru_stime.tv_sec) +
      Double(usage.ru_utime.tv_usec + usage.ru_stime.tv_usec) / 1_000_000
    var info = rusage_info_v2()
    let status = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(getpid(), RUSAGE_INFO_V2, $0) }
    }
    precondition(status == 0)
    memory = Double(info.ri_phys_footprint) / 1_048_576
    wakeups = info.ri_interrupt_wkups
  }
}

@available(macOS 14, *)
@MainActor
private final class FrameProbe: NSObject {
  private var stamps: [CFTimeInterval] = []
  @objc func record(_ link: CADisplayLink) { stamps.append(link.timestamp) }
  func report(_ mode: String, target: Int) {
    let intervals = zip(stamps, stamps.dropFirst()).map { ($1 - $0) * 1000 }.filter { $0 > 0 }.sorted()
    guard !intervals.isEmpty else { print("No display-link deliveries"); return }
    let median = intervals[intervals.count / 2]
    let p95 = intervals[intervals.count * 95 / 100]
    let gaps = intervals.filter { $0 > median * 1.6 }.count
    print(String(format: "%@ requested %dHz, main-thread intervals %d, median %.2f ms, p95 %.2f ms, >1.6x median %d",
                 mode, target, intervals.count, median, p95, gaps))
  }
}

extension IslandChecks {
  /// A standalone, optimized AppKit process. Account providers are omitted to isolate the costs
  /// of the display, the animation and the real shared hardware sampler. No triggering GC.
  @MainActor static func performance() async throws {
    guard let geometry = IslandGeometry.connected() else { throw NSError(domain: "No physical cutout for measurement", code: 1) }
    let sampler = CountingSampler()
    let monitor = MacPerformance(sampler: sampler)
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    let controller = IslandController(monitor: monitor, clipboard: ClipboardHistory(board: board),
      geometry: { geometry }, spaceCheck: { _ in false })
    let model = controller.model
    let owner = "perf:" + UUID().uuidString
    var preferences = IslandPreferences()
    preferences.enabled = false
    preferences.store(owner)
    controller.select(owner)
    defer { controller.reset() }
    func phase(_ name: String, ms: UInt64 = 4500, body: (() async throws -> Void)? = nil) async throws {
      let start = IslandSample()
      let counts = sampler.value()
      if let body { try await body() } else { try await wait(ms) }
      let end = IslandSample()
      let elapsed = end.uptime - start.uptime
      let after = sampler.value()
      print(String(format: "%@  %.2fs  CPU %.3f%%  end %.2f MiB  interrupts %.2f/s  readings %d  processes %d",
        name, elapsed, (end.cpu - start.cpu) * 100 / elapsed, end.memory, Double(end.wakeups - start.wakeups) / elapsed,
        after.reads - counts.reads, after.processes - counts.processes))
      if name != "monitor" { precondition(after.processes == counts.processes) }
      if name == "rest" || name == "disabled" || name == "returned" { precondition(after.reads == counts.reads) }
    }
    try await wait(600)
    try await phase("disabled")
    preferences.enabled = true
    model.save(preferences)
    try await wait(600)
    try await phase("rest")
    for (page, name): (IslandPage, String) in [(.glance, "glance"), (.home, "home"), (.detail("monitor"), "monitor")] {
      model.move(page)
      try await wait(430)
      try await phase(name)
    }
    model.move(.rest)
    try await wait(500)
    try await phase("returned")
    preferences.stacks = [["native.text","native.workspace"],["native.meeting","native.context"],["native.developer","native.translate"]]
    model.save(preferences)
    model.move(.home)
    try await wait(500)
    try await phase("extensions")
    model.move(.rest)
    try await wait(500)
    try await phase("rest")
    preferences.stacks = nil
    model.save(preferences)
    guard let screen = NSScreen.screens.first(where: { $0.frame == geometry.screen }) else { return }
    print("Display max: \(screen.maximumFramesPerSecond), system reduce motion: \(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)")
    for reduce in [false, true] {
      preferences.reduceMotion = reduce
      model.save(preferences)
      let mode = reduce ? "reduced" : "motion"
      let rates = reduce || screen.maximumFramesPerSecond <= 60 ? [60] : [60, min(120, screen.maximumFramesPerSecond)]
      for rate in rates {
        var report: (() -> Void)?
        if #available(macOS 14, *) {
          let listener = FrameProbe()
          let link = screen.displayLink(target: listener, selector: #selector(FrameProbe.record(_:)))
          let hz = Float(rate)
          link.preferredFrameRateRange = .init(minimum: hz, maximum: hz, preferred: hz)
          link.add(to: .main, forMode: .common)
          report = { link.invalidate(); listener.report(mode, target: rate) }
        }
        try await phase(mode) {
          for _ in 0..<8 {
            model.move(.glance)
            try await wait(reduce ? 110 : 235)
            model.move(.home)
            try await wait(reduce ? 110 : 300)
            model.move(.rest)
            try await wait(reduce ? 115 : 205)
          }
        }
        report?()
        precondition(!monitor.active)
      }
    }
    try await phase("returned")
    precondition(!monitor.active && !monitor.needsProcesses)
  }
}
