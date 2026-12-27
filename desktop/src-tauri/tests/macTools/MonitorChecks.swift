import AppKit

extension MacToolChecks {
  static func memory(pressure: Int? = 1, free: Int64 = 6 << 30, swap: UInt64 = 0, compressed: Int64 = 100) -> MacMemory {
    MacMemory(ram: .init(total: 16 << 30, free: free), wired: 0, compressed: compressed, cached: 300, swap: 0,
      pressure: pressure, freePages: 1 << 30, inactive: 5 << 30, purgeable: 2 << 30, swapOuts: swap)
  }

  @MainActor static func readings() async throws {
    let first = MacCapacity(total: 2_000_000_000_000, free: 526_070_000_000)
    let next = MacCapacity(total: first.total, free: first.free + 160_000_000)
    precondition(first.freeLabel == "526.07 GB" && next.freeLabel == "526.23 GB")
    precondition(MenuBarReadout(.available, .init(disk: first)) != MenuBarReadout(.available, .init(disk: next)))
    precondition(MacUnits.diskPercent(nil) == "—" && MacUnits.diskPercent(102) == "100.0%")
    let diskOnly = MacSampler()
    precondition(diskOnly.read([.available], processOwners: nil, includeApps: false).disk != nil)
    precondition(diskOnly.read([], processOwners: nil, includeApps: false).disk == nil)
    let m = memory()
    precondition(MacReclaim.limit(m) <= 2048 << 20 && MacReclaim.limit(m) > 0)
    precondition(MacReclaim.limit(memory(pressure: 2)) == 0 && MacReclaim.limit(memory(free: 30000)) == 0)
    precondition(MacReclaim.limit(memory(pressure: nil)) == 0 && MacReclaim.limit(memory(pressure: 4)) == 0)
    precondition(MacReclaim.run(before: m, maximum: 1 << 20, read: { nil }).stopped)
    precondition(MacReclaim.run(before: m, maximum: 1 << 20, read: { memory(compressed: 33 << 20) }).touched == 0)
    precondition(MacReclaim.run(before: m, maximum: 1024 * 1024, read: { memory(swap: 1) }).touched == 0)
    precondition(MacReclaim.run(before: m, maximum: 1024 * 1024, read: { m }, cancelled: { true }).touched == 0)
    // Measure our own resident cost separately from the concurrent system-wide
    // estimate. On the second read one complete 16 MiB batch is still mapped.
    let baseline = MacProcessInfo.footprint(getpid())!
    var reads = 0, peak: Int64 = 0
    let result = MacReclaim.run(before: m, maximum: 32 << 20, read: {
      reads += 1
      if reads == 1 { return m }
      peak = MacProcessInfo.footprint(getpid())!
      return memory(pressure: 2)
    })
    let end = MacProcessInfo.footprint(getpid())!
    precondition(result.touched == 16 << 20 && result.stopped)
    precondition(peak - baseline >= 12 << 20 && peak - end >= 12 << 20)
    print(String(format: "Process footprint · peak %+.2f MiB, after unmap %+.2f MiB vs baseline",
      Double(peak - baseline) / 1048576, Double(end - baseline) / 1048576))
    var cancelled = false
    let partial = MacReclaim.run(before: m, maximum: 32 << 20, read: { cancelled = true; return m },
      cancelled: { cancelled })
    precondition(partial.touched == 16 << 20 && partial.stopped)
    let decrease = MacReclaim.Result(before: m, after: memory(free: m.ram.free + 800), interrupted: false, requested: 1)
    precondition(decrease.decrease == 800)
    precondition(MacReclaim.Result(before: m, after: memory(free: 5 << 30), interrupted: false, requested: 1).decrease == 0)
    let start = MacNetworkCounters(time: 1, interfaces: [1: (0, 50), 2: (4000, 3000)])
    precondition(MacNetworkCounters(time: 3, interfaces: [1: (4000, 550), 2: (0, 1), 3: (90, 0)]).rate(since: start) == .init(incoming: 2000, outgoing: 250))
    precondition(MacNetworkCounters(time: 22, interfaces: [:]).rate(since: start) == nil)
    let cpu = MacCPUTicks(user: 0, system: 5, idle: 10, nice: 0)
    precondition(MacCPUTicks(user: 2, system: 8, idle: 25, nice: 0).usage(since: cpu) == 25)
    precondition(MacSensors.decode(MacSensors.code("fpe2"), bytes: [0x1f,0x40]) == 2000)
    precondition(MacSensors.decode(MacSensors.code("sp78"), bytes: [56,128]) == 56.5)
    precondition(MacSensors.decode(MacSensors.code("flt "), bytes: [0,0,128,127]) == nil)
    let p = MacProcessInfo(pid: 44, parent: 1, start: 3, name: "app", bytes: 400)
    let child = MacProcessInfo(pid: 45, parent: 44, start: 5, name: "helper", bytes: 900)
    let other = MacProcessInfo(pid: 46, parent: 44, start: 2, name: "orphan", bytes: 1200)
    let group = MacAppUsage.group([p, child, other], apps: [44: .init(name: "app", bundle: "", path: nil, canQuit: false)])
    precondition(group.count == 2 && group[0].bytes == 1300 && group[0].children == [child] && !group[0].requestQuit())
    let test = try MacQuality.decode(Data(#"{"dl_throughput":80000000,"ul_throughput":2500000,"base_rtt":21,"responsiveness":220}"#.utf8))
    precondition(test.down == 80 && test.up == 2.5 && test.latency == 21 && test.responsiveness == 220)
    let sample = ",bytes_in,bytes_out,\nA.23,4,1,\n,bytes_in,bytes_out,\nA.23,14,3,\nB.24,9000,364,\n"
    let traffic = try MacNetworkApp.decode(Data(sample.utf8))
    precondition(traffic.count == 1 && traffic[0].traffic == MacTraffic(incoming: 10, outgoing: 2))
    if CommandLine.arguments.contains("--windows") {
      let rows = try MacNetworkApp.decode(await MacSystemQuery.traffic.run())
      print("Local network counters · 2 nettop samples,", rows.count, "active rows")
    }
    let performance = MacPerformance()
    let id = UUID(), id2 = UUID()
    performance.listen(id, .init(gauges: [.network]))
    performance.listen(id2, .panel)
    try await Task.sleep(nanoseconds: 1_500_000_000)
    let snapshot = performance.snapshot
    precondition(snapshot.memory?.ram.total ?? 0 > 0 && snapshot.disk?.total ?? 0 > 0 && snapshot.processesRead)
    precondition(snapshot.traffic != nil && snapshot.cpu != nil)
    print("Live ·", MacGauge.allCases.map { MenuBarReadout($0, snapshot).label }.joined(separator: " | "), "· processes", snapshot.apps.count)
    performance.listen(id2, nil)
    precondition(performance.active && !performance.needsProcesses && performance.snapshot.apps.isEmpty)
    performance.listen(id, nil)
    precondition(!performance.active)
    performance.reset()
    print("Monitoring · sensor decoding, deltas, PID grouping, guarded reclaim, cancellation and subscriptions passed")
  }
}

