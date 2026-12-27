import AppKit

extension MacToolChecks {
  @MainActor static func until(_ message: String, matches: () -> Bool) async throws {
    for _ in 0..<160 {
      if matches() { return }
      try await Task.sleep(nanoseconds: 35_000_000)
    }
    preconditionFailure(message)
  }

  @MainActor static func lifecycle() async throws {
    let suite = "ark.test.tools." + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let prefs = MacPreferences(owner: "A", defaults: defaults)
    let other = MacPreferences(owner: "B", defaults: defaults)
    prefs.record(.init(moved: ["a"], bytes: 20))
    prefs.record(.init(moved: ["b"], bytes: 40))
    precondition(prefs.recent().first?.count == 2 && prefs.recent().first?.bytes == 60)
    precondition(other.recent().isEmpty && prefs.recent(now: Date().addingTimeInterval(9 * 86400)).isEmpty)
    let review = MacReviewSession()
    review.configure(prefs)
    review.setScope([.downloads, .backup], remember: true)
    review.configure(other)
    precondition(review.history.isEmpty && !review.remember && review.areas == MacCleanupArea.defaults)
    review.configure(prefs)
    precondition(review.areas == [.downloads, .backup] && review.remember)
    let root = try fixture()
    let fm = FileManager.default
    defer { try? fm.removeItem(at: root) }
    let selected = root.appendingPathComponent("Review")
    for i in 0..<5 { try write("same", selected.appendingPathComponent("doc-\(i).txt")) }
    review.start(.files(.duplicates, [selected]))
    try await until("Duplicate review did not finish") { review.progress == nil }
    precondition(review.report?.items.count == 5)
    review.chooseSuggested(true)
    precondition(review.selection.count == 4 && review.selectedBytes == 16)
    let keeper = review.report!.items.first { !review.selection.contains($0.id) }!
    review.toggle(keeper)
    precondition(review.selection.count == 4 && review.sheet != nil)
    review.start(.files(.duplicates, [selected]))
    review.configure(other)
    try await Task.sleep(nanoseconds: 160_000_000)
    precondition(review.selection.isEmpty && review.report == nil && review.sheet == nil && review.request == nil)
    let trash = root.appendingPathComponent(".Trash")
    try write("before", trash.appendingPathComponent("old"))
    let watcher = MacTrashWatch(home: root)
    var received = 0
    watcher.alert = { _ in received += 1 }
    watcher.configure(prefs)
    precondition(!watcher.running)
    watcher.save(.always, residual: true)
    try await until("Trash watch did not establish its initial baseline") { !watcher.preparing }
    precondition(watcher.running && watcher.issue.isEmpty && received == 0)
    let sample = try mockApp(root, id: "org.demo.Synthetic")
    try fm.moveItem(at: sample, to: trash.appendingPathComponent(sample.lastPathComponent))
    try await until("Newly discarded application did not trigger the watcher") { !watcher.pending.isEmpty }
    precondition(received == 1)
    watcher.snooze()
    let another = try mockApp(root, id: "org.demo.Another")
    try fm.moveItem(at: another, to: trash.appendingPathComponent("Another.app"))
    try await until("A snoozed watch should still update pending entries") { watcher.pending.count == 2 }
    precondition(received == 1)
    watcher.configure(other)
    precondition(!watcher.running && watcher.pending.isEmpty && watcher.limit == .off && !watcher.residual)
    watcher.configure(prefs)
    precondition(watcher.running)
    watcher.configure(nil)
    precondition(!watcher.running)
    // A missing Trash directory is not evidence of a missing permission.
    let emptyHome = root.appendingPathComponent("new-home", isDirectory: true)
    let fresh = MacTrashWatch(home: emptyHome)
    fresh.configure(prefs)
    precondition(!fresh.running && !fresh.needsAccess && !fresh.issue.isEmpty)
    precondition(!fresh.issue.contains("权限"))
    try fm.createDirectory(at: emptyHome.appendingPathComponent(".Trash"), withIntermediateDirectories: true)
    fresh.recheck()
    try await until("Trash did not recover after the folder was created") { fresh.running && !fresh.preparing }
    precondition(!fresh.needsAccess && fresh.issue.isEmpty && fresh.pending.isEmpty)
    fresh.configure(nil)
    let hub = MacToolsHub()
    hub.select(owner: suite)
    precondition(hub.navigate(.large))
    hub.review.start(.files(.large, [selected]))
    hub.select(owner: suite + ".next")
    precondition(hub.review.request == nil && hub.page == .monitor && !hub.protection.listening)
    hub.reset()
    precondition(!hub.navigate(.clean))
    print("Lifecycle · 7-day summaries, owner preferences, stale scans, selection safety and live test-directory watches passed")
  }

  static func signals() throws {
    let enabled: Set<MacPrivacyKind> = [.screen, .automation]
    precondition(MacPrivacyLog.predicate([.camera, .microphone]) == nil)
    precondition(MacPrivacyLog.predicate([.automation])?.contains("ScreenCaptureKit") == false)
    let sample = try JSONSerialization.data(withJSONObject: [
      "eventMessage": "[SCStreamManager registerStream:]",
      "processID": 3344, "senderImagePath": "/Some/Frameworks/ScreenCaptureKit",
    ] as [String: Any])
    let automation = try JSONSerialization.data(withJSONObject: [
      "eventMessage": "TCCAccessRequestIndirect: TCCAccessRequestIndirect with pid 21 kTCCCodeIdentityIdentifier = \"org.mock.app\"",
      "subsystem": "com.apple.TCC",
    ])
    let noisy = Data(#"{"eventMessage":"Capturing image","senderImagePath":"/Other"}"#.utf8)
    precondition(MacPrivacyLog.parse(sample, enabled: [.automation]) == nil)
    precondition(MacPrivacyLog.parse(noisy, enabled: enabled) == nil)
    var parser = MacPrivacyLog.Buffer(), events = [MacDeviceSignal]()
    let bytes = sample + Data([10]) + Data(repeating: 32, count: 66000) + sample + Data([10]) + automation + Data([10])
    for start in stride(from: 0, to: bytes.count, by: 99) {
      parser.append(bytes.subdata(in: start..<min(start + 99, bytes.count)), enabled: enabled) { events.append($0) }
    }
    precondition(events == [.init(kind: .screen, pid: 3344), .init(kind: .automation, bundle: "org.mock.app", phase: .requested)])
    print("Privacy · fixed scope, unrelated events, bounded records, split messages and attribution passed")
  }

  @MainActor static func reclaim() async throws {
    let live = MacPerformance(reclaim: .init(maximum: 8 << 20))
    var local = 0
    live.trimLocal = { local += 1 }
    live.releaseMemory()
    live.releaseMemory()
    precondition(local == 1 && live.releasing)
    try await until("Guarded release timed out") { !live.releasing }
    precondition(!live.message.isEmpty && live.readyAt > Date())
    live.releaseMemory()
    precondition(local == 1 && !live.releasing)
    print("Manual reclaim · 8 MiB limit,", live.message)
    let limited = MacPerformance(reclaim: .init(maximum: 0, read: { memory(pressure: 2) }))
    limited.releaseMemory()
    try await until("Local-only reclaim timed out") { !limited.releasing }
    precondition(limited.message.contains("内存压力较高") && limited.message.contains("仅回收方舟缓存") && limited.message.contains("未下降"))
    let unreadable = MacPerformance(reclaim: .init(read: { nil }))
    unreadable.trimLocal = { local += 1 }
    unreadable.releaseMemory()
    try await until("Missing system readings should still permit a local trim") { !unreadable.releasing }
    precondition(local == 2 && unreadable.message.contains("无法读取整机内存变化"))
    let stale = MacPerformance(reclaim: .init(maximum: 0))
    stale.releaseMemory()
    stale.reset()
    try await Task.sleep(nanoseconds: 110_000_000)
    precondition(!stale.releasing && stale.message.isEmpty)
    print("Manual reclaim · repeat clicks, cooldown, pressure fallback, unchanged usage and stale updates passed")
  }
}

